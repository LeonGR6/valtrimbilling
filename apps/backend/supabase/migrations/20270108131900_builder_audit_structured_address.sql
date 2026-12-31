-- The Builder history of 20270108120200 (dev/leon) read builders.address, which dev/andres had
-- split into address_line1, address_line2, city, state, zip_code and country. Since its trigger
-- runs on every insert and update, no Builder could be created, edited or deactivated. Same
-- function, with the address fields that exist. Triggers and grants stay as they are.
begin;

CREATE OR REPLACE FUNCTION private.audit_builder_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor_candidate uuid := coalesce(
    (select auth.uid()),
    new.updated_by,
    new.created_by
  );
  v_actor_id uuid;
  v_actor_name text;
  v_actor_email valtrim.email_address;
  v_actor_role text;
  v_previous_values jsonb := '{}'::jsonb;
  v_new_values jsonb;
  v_old_snapshot jsonb;
  v_new_snapshot jsonb;
  v_changed_fields text[] := array[]::text[];
  v_action text;
  v_summary text;
begin
  select app_user.id, app_user.name, app_user.email, app_user.role::text
  into v_actor_id, v_actor_name, v_actor_email, v_actor_role
  from valtrim.app_users app_user
  where app_user.id = v_actor_candidate;

  v_new_snapshot := jsonb_build_object(
    'code', new.code,
    'name', new.name,
    'description', new.description,
    'address_line1', new.address_line1,
    'address_line2', new.address_line2,
    'city', new.city,
    'state', new.state,
    'zip_code', new.zip_code,
    'country', new.country,
    'contact_name', new.contact_name,
    'contact_email', new.contact_email::text,
    'contact_phone', new.contact_phone::text,
    'is_active', new.is_active,
    'ext_to_dm_weeks', new.ext_to_dm_weeks,
    'shutter_before_dm_weeks', new.shutter_before_dm_weeks,
    'dm_to_hw_weeks', new.dm_to_hw_weeks
  );

  if tg_op = 'INSERT' then
    v_action := 'BUILDER_CREATED';
    v_new_values := v_new_snapshot;
    v_changed_fields := array[
      'code',
      'name',
      'description',
      'address_line1',
      'address_line2',
      'city',
      'state',
      'zip_code',
      'country',
      'contact_name',
      'contact_email',
      'contact_phone',
      'is_active',
      'ext_to_dm_weeks',
      'shutter_before_dm_weeks',
      'dm_to_hw_weeks'
    ];
    v_summary := format('Builder %s (%s) was created.', new.name, new.code);
  else
    v_old_snapshot := jsonb_build_object(
      'code', old.code,
      'name', old.name,
      'description', old.description,
      'address_line1', old.address_line1,
      'address_line2', old.address_line2,
      'city', old.city,
      'state', old.state,
      'zip_code', old.zip_code,
      'country', old.country,
      'contact_name', old.contact_name,
      'contact_email', old.contact_email::text,
      'contact_phone', old.contact_phone::text,
      'is_active', old.is_active,
      'ext_to_dm_weeks', old.ext_to_dm_weeks,
      'shutter_before_dm_weeks', old.shutter_before_dm_weeks,
      'dm_to_hw_weeks', old.dm_to_hw_weeks
    );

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

    if old.is_active and not new.is_active then
      v_action := 'BUILDER_DEACTIVATED';
      v_summary := format('Builder %s (%s) was deactivated.', new.name, new.code);
    elsif not old.is_active and new.is_active then
      v_action := 'BUILDER_REACTIVATED';
      v_summary := format('Builder %s (%s) was reactivated.', new.name, new.code);
    else
      v_action := 'BUILDER_UPDATED';
      v_summary := format('Builder %s (%s) was updated.', new.name, new.code);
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
    entity_type,
    entity_id,
    entity_label,
    summary,
    previous_values,
    new_values,
    metadata
  )
  values (
    'BUILDERS',
    v_action,
    'SUCCESS',
    case when v_actor_id is null then 'SYSTEM' else 'USER' end,
    v_actor_id,
    coalesce(v_actor_name, 'System'),
    v_actor_email,
    v_actor_role,
    'BUILDER',
    new.id::text,
    new.name,
    v_summary,
    v_previous_values,
    v_new_values,
    jsonb_build_object(
      'builderCode', new.code,
      'isActive', new.is_active,
      'changedFields', to_jsonb(v_changed_fields)
    )
  );

  return new;
end;
$function$;

notify pgrst, 'reload schema';

commit;
