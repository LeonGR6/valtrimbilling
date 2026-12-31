-- Personal Customer Service access (decided 30 Nov 2026). Each user has one role, and a
-- Scheduling user may also work Customer Service when an ADMIN turns it on for that person in
-- Users; the rest of Scheduling stays out. It counts only while the role is SCHEDULING, so it
-- stops by itself when the role changes. ADMIN and CUSTOMER_SERVICE always have access.
-- Follows 20270108131700: same functions and policies, now through one shared rule.
begin;

set local search_path = '';

-- Written only by the users-admin Edge Function (service role): signed-in users can read it
-- but have no update privilege on this table, so nobody can give it to themselves.
alter table valtrim.app_users
  add column customer_service_access boolean not null default false;

comment on column valtrim.app_users.customer_service_access is
  'Personal Customer Service access given by an ADMIN. Counts only while the role is SCHEDULING.';

grant select (customer_service_access) on valtrim.app_users to authenticated;

create function private.user_has_customer_service_access(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from valtrim.app_users app_user
    where app_user.id = p_user_id
      and app_user.is_active
      and (
        app_user.role::text in ('ADMIN', 'CUSTOMER_SERVICE')
        or (app_user.role::text = 'SCHEDULING' and app_user.customer_service_access)
      )
  );
$$;

revoke all on function private.user_has_customer_service_access(uuid)
  from public, anon, authenticated;

create function private.has_customer_service_access()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.user_has_customer_service_access((select auth.uid()));
$$;

revoke all on function private.has_customer_service_access() from public, anon;
grant execute on function private.has_customer_service_access() to authenticated, service_role;

do $access$
declare
  v_old_call constant text := 'private.has_app_role(VARIADIC ARRAY[''ADMIN''::text, ''CUSTOMER_SERVICE''::text])';
  v_new_call constant text := 'private.has_customer_service_access()';
  v_name text;
  v_definition text;
  v_patched text;
  v_item record;
  v_policy record;
  v_sql text;
begin
  foreach v_name in array array[
    'private.finalize_customer_service_source_pdf_upload(bigint,uuid,text,bigint,text)',
    'private.require_customer_service_actor()',
    'private.require_customer_service_coordinator_id(uuid)',
    'valtrim.accept_customer_service_proposal(uuid,bigint,bigint)',
    'valtrim.decline_customer_service_proposal(uuid,bigint,date[],text,text)',
    'valtrim.fail_customer_service_source_pdf_upload(bigint,uuid,text)',
    'valtrim.get_customer_service_source_pdf_object(bigint,uuid)',
    'valtrim.read_customer_service_import_property(bigint)',
    'valtrim.register_customer_service_appointment(uuid,bigint,timestamp with time zone,bigint[],jsonb,jsonb,bigint[])',
    'valtrim.send_customer_service_proposal(uuid,bigint,timestamp with time zone,bigint[],bigint[],text,jsonb,jsonb)',
    'valtrim.update_customer_service_customer_email(uuid,bigint,timestamp with time zone,text)'
  ] loop
    v_definition := pg_catalog.pg_get_functiondef(v_name::pg_catalog.regprocedure);
    v_patched := pg_catalog.replace(v_definition,
      'app_user.role::text in (''ADMIN'', ''CUSTOMER_SERVICE'')',
      'private.user_has_customer_service_access(app_user.id)');
    v_patched := pg_catalog.replace(v_patched,
      'app_user.role in (''ADMIN'', ''CUSTOMER_SERVICE'')',
      'private.user_has_customer_service_access(app_user.id)');
    v_patched := pg_catalog.replace(v_patched,
      'private.has_app_role(''ADMIN'', ''CUSTOMER_SERVICE'')', v_new_call);
    if v_patched = v_definition
       or pg_catalog.strpos(v_patched, '(''ADMIN'', ''CUSTOMER_SERVICE'')') > 0 then
      raise exception 'The role check of % is not the expected one', v_name;
    end if;
    execute v_patched;
  end loop;

  for v_item in
    select * from (values
      ('storage', 'objects', 'customer_service_photos_read'),
      ('valtrim', 'communities', 'customer_service_communities_select'),
      ('valtrim', 'people', 'service_technician_people_select'),
      ('valtrim', 'people', 'service_technician_people_update'),
      ('valtrim', 'person_roles', 'service_technician_roles_select'),
      ('valtrim', 'service_appointments', 'service_appointments_select'),
      ('valtrim', 'service_communications', 'service_communications_select'),
      ('valtrim', 'service_holidays', 'service_holidays_select'),
      ('valtrim', 'service_properties', 'service_properties_insert'),
      ('valtrim', 'service_properties', 'service_properties_select'),
      ('valtrim', 'service_properties', 'service_properties_update'),
      ('valtrim', 'service_proposal_options', 'service_proposal_options_select'),
      ('valtrim', 'service_proposals', 'service_proposals_select'),
      ('valtrim', 'service_request_attachments', 'service_request_attachments_select'),
      ('valtrim', 'service_request_availability', 'service_request_availability_delete'),
      ('valtrim', 'service_request_availability', 'service_request_availability_insert'),
      ('valtrim', 'service_request_availability', 'service_request_availability_select'),
      ('valtrim', 'service_request_availability', 'service_request_availability_update'),
      ('valtrim', 'service_request_contacts', 'service_request_contacts_select'),
      ('valtrim', 'service_request_import_files', 'service_request_import_files_select'),
      ('valtrim', 'service_request_imports', 'service_request_imports_select'),
      ('valtrim', 'service_request_items', 'service_request_items_select'),
      ('valtrim', 'service_request_notes', 'service_request_notes_insert'),
      ('valtrim', 'service_request_notes', 'service_request_notes_select'),
      ('valtrim', 'service_request_parts', 'service_request_parts_select'),
      ('valtrim', 'service_request_photos', 'service_request_photos_select'),
      ('valtrim', 'service_request_sources', 'service_request_sources_select'),
      ('valtrim', 'service_request_status_history', 'service_request_status_history_select'),
      ('valtrim', 'service_request_workflow_history', 'service_request_workflow_history_select'),
      ('valtrim', 'service_requests', 'service_requests_insert'),
      ('valtrim', 'service_requests', 'service_requests_select'),
      ('valtrim', 'service_requests', 'service_requests_update'),
      ('valtrim', 'service_scheduling_settings', 'service_scheduling_settings_select'),
      ('valtrim', 'service_technician_profiles', 'service_technician_profiles_select'),
      ('valtrim', 'service_travel_check_runs', 'service_travel_check_runs_select'),
      ('valtrim', 'service_travel_estimates', 'service_travel_estimates_select')
    ) item(schema_name, table_name, policy_name)
  loop
    select policy.qual, policy.with_check into v_policy
    from pg_catalog.pg_policies policy
    where policy.schemaname = v_item.schema_name
      and policy.tablename = v_item.table_name
      and policy.policyname = v_item.policy_name;

    if not found or (v_policy.qual is not null and pg_catalog.strpos(v_policy.qual, v_old_call) = 0)
       or (v_policy.with_check is not null and pg_catalog.strpos(v_policy.with_check, v_old_call) = 0) then
      raise exception 'Policy % on %.% is missing or is not the expected one',
        v_item.policy_name, v_item.schema_name, v_item.table_name;
    end if;

    v_sql := pg_catalog.format('alter policy %I on %I.%I',
      v_item.policy_name, v_item.schema_name, v_item.table_name);
    if v_policy.qual is not null then
      v_sql := v_sql || ' using (' || pg_catalog.replace(v_policy.qual, v_old_call, v_new_call) || ')';
    end if;
    if v_policy.with_check is not null then
      v_sql := v_sql || ' with check ('
        || pg_catalog.replace(v_policy.with_check, v_old_call, v_new_call) || ')';
    end if;
    execute v_sql;
  end loop;
end;
$access$;

-- Community names are also kept by Project Management.
alter policy job_community_aliases_insert on valtrim.job_community_aliases
  with check (
    (select private.has_customer_service_access())
    or (select private.has_app_role('PROJECT_MANAGEMENT'))
  );

alter policy job_community_aliases_delete on valtrim.job_community_aliases
  using (
    (select private.has_customer_service_access())
    or (select private.has_app_role('PROJECT_MANAGEMENT'))
  );

do $verify$
begin
  if exists (
    select 1 from pg_catalog.pg_policies policy
    where pg_catalog.concat(policy.qual, policy.with_check) like '%''CUSTOMER\_SERVICE''%'
  ) then
    raise exception 'A policy still checks the CUSTOMER_SERVICE role instead of the shared rule';
  end if;
end;
$verify$;

notify pgrst, 'reload schema';

commit;
