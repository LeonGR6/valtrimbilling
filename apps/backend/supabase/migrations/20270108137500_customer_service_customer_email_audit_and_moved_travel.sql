-- Block 5 of the correction plan (23 Dec 2026).
--
-- 1. Finding 5: changing the customer's email left no trace. The audit log of a request now keeps
--    the previous email, the new one and who changed it, wherever it is changed (Send to customer,
--    Resend or Edit request). Only ADMIN reads the audit log. The email a request is created
--    with is not logged: it is in the request.
-- 2. Finding 21: correcting where a request is left its Google travel times, measured from the
--    old place. They are deleted, so the next plan asks Google again. The minutes a person typed
--    stay; only what Google had said about them is cleared.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 1. Unchanged from 20270108122400 except for homeowner_email.
CREATE OR REPLACE FUNCTION private.audit_customer_service_request_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor_candidate uuid := case when coalesce(current_setting('valtrim.system_actor', true), '') = 'on' then null else coalesce((select auth.uid()), new.updated_by, new.created_by) end;
  v_actor_id uuid;
  v_actor_name text;
  v_actor_email valtrim.email_address;
  v_actor_role text;
  v_property_label text;
  v_old_snapshot jsonb;
  v_new_snapshot jsonb;
  v_previous_values jsonb := '{}'::jsonb;
  v_new_values jsonb;
  v_changed_fields text[] := array[]::text[];
  v_action text;
  v_summary text;
begin
  select app_user.id, app_user.name, app_user.email, app_user.role::text
  into v_actor_id, v_actor_name, v_actor_email, v_actor_role
  from valtrim.app_users app_user
  where app_user.id = v_actor_candidate;

  select property.address
  into v_property_label
  from valtrim.service_properties property
  where property.id = new.property_id;

  v_new_snapshot := jsonb_build_object(
    'property_id', new.property_id,
    'reported_on', new.reported_on,
    'due_on', new.due_on,
    'homeowner_name', new.homeowner_name,
    'work_category', new.work_category::text,
    'closed_at', new.closed_at,
    'priority', new.priority::text,
    'workflow_stage', new.workflow_stage::text,
    'estimated_duration_minutes', new.estimated_duration_minutes,
    'description', new.description,
    'resolution_status', new.resolution_status::text
  );

  if tg_op = 'INSERT' then
    v_action := 'SERVICE_REQUEST_CREATED';
    v_new_values := v_new_snapshot;
    select array_agg(field.key order by field.key)
    into v_changed_fields
    from jsonb_each(v_new_snapshot) field;
    v_summary := format('Customer Service request %s was created.', new.folio);
  else
    v_old_snapshot := jsonb_build_object(
      'property_id', old.property_id,
      'reported_on', old.reported_on,
      'due_on', old.due_on,
      'homeowner_name', old.homeowner_name,
      'work_category', old.work_category::text,
      'closed_at', old.closed_at,
      'priority', old.priority::text,
      'workflow_stage', old.workflow_stage::text,
      'estimated_duration_minutes', old.estimated_duration_minutes,
      'description', old.description,
      'resolution_status', old.resolution_status::text,
      'homeowner_email', old.homeowner_email::text
    );
    v_new_snapshot := v_new_snapshot || jsonb_build_object('homeowner_email', new.homeowner_email::text);

    select
      coalesce(
        jsonb_object_agg(change.key, v_old_snapshot -> change.key),
        '{}'::jsonb
      ),
      coalesce(
        jsonb_object_agg(change.key, change.value),
        '{}'::jsonb
      ),
      coalesce(array_agg(change.key order by change.key), array[]::text[])
    into v_previous_values, v_new_values, v_changed_fields
    from jsonb_each(v_new_snapshot) change
    where v_old_snapshot -> change.key is distinct from change.value;

    if cardinality(v_changed_fields) = 0 then
      return new;
    end if;

    if old.closed_at is null and new.closed_at is not null then
      v_action := 'SERVICE_REQUEST_CLOSED';
      v_summary := format('Customer Service request %s was closed.', new.folio);
    elsif old.closed_at is not null and new.closed_at is null then
      v_action := 'SERVICE_REQUEST_REOPENED';
      v_summary := format('Customer Service request %s was reopened.', new.folio);
    elsif old.workflow_stage is distinct from new.workflow_stage and new.workflow_stage = 'COMPLETED' then
      v_action := 'SERVICE_REQUEST_COMPLETED';
      v_summary := format('Customer Service request %s was completed.', new.folio);
    else
      v_action := 'SERVICE_REQUEST_UPDATED';
      v_summary := case when v_changed_fields = array['homeowner_email']
        then format('The customer email of %s was changed.', new.folio)
        else format('Customer Service request %s was updated.', new.folio) end;
    end if;
  end if;

  insert into valtrim.audit_events (
    module,
    action,
    result,
    actor_type,
    actor_user_id,
    actor_name,
    actor_email,
    actor_role,
    target_name,
    entity_type,
    entity_id,
    entity_label,
    summary,
    previous_values,
    new_values,
    metadata
  )
  values (
    'CUSTOMER_SERVICE',
    v_action,
    'SUCCESS',
    case when v_actor_id is null then 'SYSTEM' else 'USER' end,
    v_actor_id,
    coalesce(v_actor_name, 'System'),
    v_actor_email,
    v_actor_role,
    new.homeowner_name,
    'SERVICE_REQUEST',
    new.id::text,
    new.folio,
    v_summary,
    v_previous_values,
    v_new_values,
    jsonb_build_object(
      'propertyId', new.property_id,
      'propertyLabel', v_property_label,
      'changedFields', to_jsonb(v_changed_fields)
    )
  );

  return new;
end;
$function$;

-- 2. A guard on the stored distances, not a rule: they are only valid between two places.
create function private.forget_moved_customer_service_travel()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_request_ids bigint[];
begin
  if tg_table_name = 'service_properties' then
    v_request_ids := array(select request.id from valtrim.service_requests request where request.property_id = new.id);
  else
    -- The request points to another property, which may be in the same place.
    if exists (
      select 1 from valtrim.service_properties before_move, valtrim.service_properties after_move
      where before_move.id = old.property_id and after_move.id = new.property_id
        and before_move.latitude is not distinct from after_move.latitude
        and before_move.longitude is not distinct from after_move.longitude
    ) then
      return null;
    end if;
    v_request_ids := array[new.id];
  end if;

  delete from valtrim.service_travel_estimates estimate
  where estimate.source = 'ROUTES_API'
    and (estimate.from_request_id = any(v_request_ids) or estimate.to_request_id = any(v_request_ids));
  update valtrim.service_travel_estimates estimate
  set google_minutes = null, google_checked_at = null, distance_miles = null, route_polyline = null
  where estimate.source = 'MANUAL'
    and (estimate.from_request_id = any(v_request_ids) or estimate.to_request_id = any(v_request_ids));
  return null;
end;
$function$;
revoke all on function private.forget_moved_customer_service_travel() from public, anon, authenticated;

create trigger service_properties_forget_moved_travel
after update of latitude, longitude on valtrim.service_properties
for each row when (old.latitude is distinct from new.latitude or old.longitude is distinct from new.longitude)
execute function private.forget_moved_customer_service_travel();
create trigger service_requests_forget_moved_travel
after update of property_id on valtrim.service_requests
for each row when (old.property_id is distinct from new.property_id)
execute function private.forget_moved_customer_service_travel();

notify pgrst, 'reload schema';
commit;
