-- Customer Service is worked by ADMIN and CUSTOMER_SERVICE only (decided 30 Nov 2026).
-- The module was built for ADMIN and SCHEDULING. Scheduling keeps its own areas (Calendar,
-- Sequence Sheets, Change Orders), so only the functions and policies named here change:
-- in each one SCHEDULING becomes CUSTOMER_SERVICE. Names of communities learned from emails
-- (job_community_aliases) also stay with PROJECT_MANAGEMENT. Anything unexpected stops it.
begin;

set local search_path = '';

do $roles$
declare
  v_name text;
  v_definition text;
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
    if (pg_catalog.length(v_definition)
        - pg_catalog.length(pg_catalog.replace(v_definition, '''SCHEDULING''', '')))
       <> pg_catalog.length('''SCHEDULING''') then
      raise exception 'Expected exactly one SCHEDULING check in %', v_name;
    end if;
    execute pg_catalog.replace(v_definition, '''SCHEDULING''', '''CUSTOMER_SERVICE''');
  end loop;

  for v_item in
    select * from (values
      ('storage', 'objects', 'customer_service_photos_read'),
      ('valtrim', 'communities', 'customer_service_communities_select'),
      ('valtrim', 'job_community_aliases', 'job_community_aliases_delete'),
      ('valtrim', 'job_community_aliases', 'job_community_aliases_insert'),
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

    if not found or pg_catalog.strpos(
      pg_catalog.concat(v_policy.qual, v_policy.with_check), '''SCHEDULING''') = 0 then
      raise exception 'Policy % on %.% is missing or does not name SCHEDULING',
        v_item.policy_name, v_item.schema_name, v_item.table_name;
    end if;

    v_sql := pg_catalog.format('alter policy %I on %I.%I',
      v_item.policy_name, v_item.schema_name, v_item.table_name);
    if v_policy.qual is not null then
      v_sql := v_sql || ' using ('
        || pg_catalog.replace(v_policy.qual, '''SCHEDULING''', '''CUSTOMER_SERVICE''') || ')';
    end if;
    if v_policy.with_check is not null then
      v_sql := v_sql || ' with check ('
        || pg_catalog.replace(v_policy.with_check, '''SCHEDULING''', '''CUSTOMER_SERVICE''') || ')';
    end if;
    execute v_sql;
  end loop;

  -- Nothing of the module may be left open to Scheduling.
  if exists (
    select 1 from pg_catalog.pg_policies policy
    where pg_catalog.concat(policy.qual, policy.with_check) like '%''SCHEDULING''%'
      and policy.policyname not like 'change\_order\_pos\_objects\_%'
      and (policy.schemaname = 'storage' or policy.tablename like 'service\_%'
        or policy.tablename in ('communities', 'job_community_aliases')
        or policy.policyname like 'service\_technician\_%')
  ) or exists (
    select 1 from pg_catalog.pg_proc proc
    join pg_catalog.pg_namespace namespace on namespace.oid = proc.pronamespace
    where namespace.nspname in ('valtrim', 'private')
      and proc.proname like '%customer\_service%'
      and proc.prosrc like '%''SCHEDULING''%'
  ) then
    raise exception 'A Customer Service permission still names SCHEDULING';
  end if;
end;
$roles$;

notify pgrst, 'reload schema';

commit;
