-- Activity History, block 4, first part (29 Dec 2026): every Company Contact and not only the Supervisors, the
-- sign-ins, the documents of a Job, and the PO Check.
--
-- As in 20270108137510, a history that fails is a warning in the log and never blocks what the person was saving.
begin;

-- 1. An event with nothing to put together: one row changed, one event.
create function private.add_activity(
  p_actor_id uuid,
  p_module text,
  p_action text,
  p_entity_type text,
  p_entity_id text,
  p_entity_label text,
  p_summary text,
  p_changes jsonb,
  p_job_id bigint default null,
  p_result text default 'SUCCESS'
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into valtrim.audit_events (
    module, action, result, actor_type, actor_user_id, actor_name, actor_email, actor_role,
    entity_type, entity_id, entity_label, summary, metadata
  )
  select p_module, p_action, p_result, case when actor.id is null then 'SYSTEM' else 'USER' end,
    actor.id, coalesce(actor.name, 'System'), actor.email, actor.role::text,
    p_entity_type, p_entity_id, left(p_entity_label, 200), p_summary,
    jsonb_strip_nulls(jsonb_build_object('jobId', job.id, 'jobCode', job.code, 'community', job.community,
      'builderName', builder.name)) || jsonb_build_object('changes', coalesce(p_changes, '[]'::jsonb))
  from (select coalesce((select auth.uid()), p_actor_id) as id) person
  left join valtrim.app_users actor on actor.id = person.id
  left join valtrim.jobs job on job.id = p_job_id
  left join valtrim.builders builder on builder.id = job.builder_id
$$;

-- 2. Company Contacts. A new contact is a person and its roles, and new roles are rows deleted and added, so they are put
-- together in one event. It replaces the two triggers that only knew the Supervisors.
drop function private.audit_supervisor_change() cascade;
drop function private.audit_supervisor_created() cascade;

create function private.stage_contact_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform private.stage_audit('CONTACT', jsonb_build_array(jsonb_build_object(
    'entity', new.id, 'kind', 'contact', 'key', new.id,
    'old', case when tg_op = 'UPDATE' then jsonb_build_object('Name', old.name, 'Email', old.email, 'Phone', old.phone,
      'Office phone', old.office_phone, 'Territory', old.territory, '_active', old.is_active) end,
    'new', jsonb_build_object('Name', new.name, 'Email', new.email, 'Phone', new.phone,
      'Office phone', new.office_phone, 'Territory', new.territory, '_active', new.is_active)
  )), case when tg_op = 'INSERT' then new.created_by else new.updated_by end);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger people_activity_history
after insert or update on valtrim.people
for each row execute function private.stage_contact_audit();

create function private.contact_roles_text(p_roles valtrim.person_role[])
returns text language sql immutable set search_path = ''
as $$
  select string_agg(initcap(replace(role.name::text, '_', ' ')), ', ' order by role.name)
  from unnest(p_roles) role(name)
$$;

create function private.stage_contact_roles_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_rows jsonb;
begin
  with changed as (
    select row.person_id, array_agg(row.role) as roles from changed_rows row group by row.person_id
  ), present as (
    select changed.person_id, changed.roles,
      array(select own.role from valtrim.person_roles own where own.person_id = changed.person_id) as roles_now
    from changed
  )
  select jsonb_agg(jsonb_build_object(
    'entity', present.person_id, 'kind', 'roles', 'key', present.person_id,
    'old', jsonb_build_object('Roles', private.contact_roles_text(case when tg_op = 'INSERT'
      then array(select role from unnest(present.roles_now) role where role <> all (present.roles))
      else present.roles_now || present.roles end)),
    'new', jsonb_build_object('Roles', private.contact_roles_text(present.roles_now))
  )) into v_rows from present;
  perform private.stage_audit('CONTACT', v_rows);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger person_roles_activity_history_insert
after insert on valtrim.person_roles referencing new table as changed_rows
for each statement execute function private.stage_contact_roles_audit();
create trigger person_roles_activity_history_delete
after delete on valtrim.person_roles referencing old table as changed_rows
for each statement execute function private.stage_contact_roles_audit();

create function private.describe_contact_audit(p_batch private.audit_batches)
returns private.audit_description
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_event private.audit_description;
  v_contact record;
  v_name text;
begin
  select person.name into v_name from valtrim.people person where person.id = p_batch.entity_id;
  if v_name is null then
    return null;
  end if;
  select * into v_contact from private.audit_item(p_batch, 'contact');
  v_event.module := 'PEOPLE';
  v_event.result := 'SUCCESS';
  v_event.entity_type := 'COMPANY_CONTACT';
  v_event.kinds := array['contact', 'roles'];
  v_event.label := v_name;
  v_event.action := case
    when v_contact.old_value is null and v_contact.new_value is not null then 'CONTACT_CREATED'
    when v_contact.old_value ->> '_active' = 'true' and v_contact.new_value ->> '_active' = 'false' then 'CONTACT_DEACTIVATED'
    when v_contact.old_value ->> '_active' = 'false' and v_contact.new_value ->> '_active' = 'true' then 'CONTACT_REACTIVATED'
    else 'CONTACT_UPDATED'
  end;
  v_event.summary := format('Company Contact %s was %s.', v_name, lower(split_part(v_event.action, '_', 2)));
  v_event.extra := (select jsonb_build_object('contactRoles', private.contact_roles_text(array_agg(own.role)))
    from valtrim.person_roles own where own.person_id = p_batch.entity_id);
  return v_event;
end;
$$;

-- The function that writes the events learns this one more kind; the rest of it stays as it is.
do $$
declare
  c_after constant text := 'when ''JOB'' then private.describe_job_audit(p_batch, v_job_text)';
  v_definition text := pg_get_functiondef('private.write_audit_batch(private.audit_batches)'::regprocedure);
begin
  if array_length(string_to_array(v_definition, c_after), 1) is distinct from 2 then
    raise exception 'write_audit_batch does not choose its event as expected';
  end if;
  execute replace(v_definition, c_after,
    c_after || E'\n    when ''CONTACT'' then private.describe_contact_audit(p_batch)');
end;
$$;

-- 3. Sign-ins, only the ones with the password: opening the page again is not one.
create function private.audit_password_login()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform private.add_activity(new.id, 'SIGN_INS', 'USER_SIGNED_IN', 'USER', new.id::text, new.name,
    new.name || ' signed in.', null);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger app_users_sign_in_activity_history
after update of last_password_login_at on valtrim.app_users
for each row when (new.last_password_login_at is not null
  and new.last_password_login_at is distinct from old.last_password_login_at)
execute function private.audit_password_login();

-- 4. The documents of a Job.
create function private.audit_job_document()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_row valtrim.job_documents := case when tg_op = 'DELETE' then old else new end;
  v_type text := initcap(replace(v_row.document_type::text, '_', ' '));
  v_job_code text := (select job.code from valtrim.jobs job where job.id = v_row.job_id);
begin
  perform private.add_activity(case when tg_op = 'INSERT' then new.uploaded_by end, 'JOBS',
    case when tg_op = 'INSERT' then 'JOB_DOCUMENT_ADDED' else 'JOB_DOCUMENT_REMOVED' end,
    'JOB_DOCUMENT', v_row.id::text, v_row.original_name,
    format('A %s was %s Job %s.', v_type, case when tg_op = 'INSERT' then 'added to' else 'removed from' end, v_job_code),
    jsonb_build_array(jsonb_build_object('label', v_type,
      'before', case when tg_op = 'DELETE' then v_row.original_name end,
      'after', case when tg_op = 'INSERT' then v_row.original_name end)),
    v_row.job_id);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger job_documents_activity_history
after insert or delete on valtrim.job_documents
for each row execute function private.audit_job_document();

-- 5. The PO Check: its corrections, its settings and the reports it emails. Its runs only read.
create function private.audit_purchasing_alias()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_added boolean := tg_op = 'INSERT';
  v_name text;
begin
  select 'Job ' || job.code || case when new.alias_type = 'PHASE' then ' · Phase ' || phase.code
      else ' · ' || job.community end
  into v_name
  from valtrim.jobs job left join valtrim.phases phase on phase.id = new.phase_id
  where job.id = new.job_id;
  perform private.add_activity(case when v_added then new.created_by else new.deactivated_by end, 'PURCHASING',
    case when v_added then 'PURCHASING_CORRECTION_APPROVED' else 'PURCHASING_CORRECTION_REMOVED' end,
    'PURCHASING_CORRECTION', new.id::text, v_name,
    format('"%s" in the Purchasing Log %s %s.', new.sheet_value,
      case when v_added then 'now counts as' else 'no longer counts as' end, v_name),
    jsonb_build_array(jsonb_build_object('label', 'Name in the Purchasing Log',
        'before', case when not v_added then new.sheet_value end, 'after', case when v_added then new.sheet_value end))
      || case when v_added and new.note is not null
        then jsonb_build_array(jsonb_build_object('label', 'Note', 'before', null, 'after', new.note)) else '[]'::jsonb end,
    new.job_id);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger purchasing_aliases_activity_history_insert
after insert on valtrim.purchasing_aliases
for each row execute function private.audit_purchasing_alias();
create trigger purchasing_aliases_activity_history_update
after update on valtrim.purchasing_aliases
for each row when (old.is_active and not new.is_active)
execute function private.audit_purchasing_alias();

create function private.audit_purchasing_settings()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_changes jsonb;
begin
  select jsonb_agg(jsonb_build_object('label', field.name, 'before', field.before, 'after', field.after) order by field.position)
  into v_changes
  from (
    values
      (1, 'Scheduled runs', case when old.scheduled_runs_enabled then 'On' else 'Off' end,
        case when new.scheduled_runs_enabled then 'On' else 'Off' end),
      (2, 'Time of the run', to_char(old.scheduled_run_time, 'FMHH12:MI AM'), to_char(new.scheduled_run_time, 'FMHH12:MI AM')),
      (3, 'Calendar writes', case when old.calendar_writes_enabled then 'On' else 'Off' end,
        case when new.calendar_writes_enabled then 'On' else 'Off' end),
      (4, 'Report emails', case when old.report_emails_enabled then 'On' else 'Off' end,
        case when new.report_emails_enabled then 'On' else 'Off' end),
      (5, 'Report recipients', nullif(array_to_string(old.report_recipients, ', '), ''),
        nullif(array_to_string(new.report_recipients, ', '), ''))
  ) field(position, name, before, after)
  where field.before is distinct from field.after;
  if v_changes is not null then
    perform private.add_activity(new.updated_by, 'PURCHASING', 'PURCHASING_SETTINGS_CHANGED', 'PURCHASING_SETTINGS', null,
      'PO Check', 'The settings of the PO Check were changed.', v_changes);
  end if;
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger purchasing_settings_activity_history
after update on valtrim.purchasing_settings
for each row execute function private.audit_purchasing_settings();

create function private.audit_purchasing_report_email()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform private.add_activity(new.requested_by, 'PURCHASING', 'PURCHASING_REPORT_EMAILED', 'PURCHASING_REPORT', new.id::text,
    coalesce(nullif(btrim(new.subject), ''), 'PO Check report'),
    case when new.kind = 'TEST' then 'A test of a PO Check report ' else 'A PO Check report ' end
      || case new.status when 'SENT' then 'was emailed.' when 'FAILED' then 'could not be emailed.'
        else 'may not have been emailed.' end,
    jsonb_build_array(
      jsonb_build_object('label', 'Sent to', 'before', null, 'after', array_to_string(new.recipients, ', ')),
      jsonb_build_object('label', 'Rows', 'before', null, 'after', new.row_count::text)
    ) || case when new.error is not null
      then jsonb_build_array(jsonb_build_object('label', 'Error', 'before', null, 'after', new.error)) else '[]'::jsonb end,
    null, case when new.status = 'SENT' then 'SUCCESS' else 'FAILED' end);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger purchasing_report_emails_activity_history
after update on valtrim.purchasing_report_emails
for each row when (old.status = 'SENDING' and new.status in ('SENT', 'FAILED', 'UNCERTAIN'))
execute function private.audit_purchasing_report_email();

revoke all on function
  private.add_activity(uuid, text, text, text, text, text, text, jsonb, bigint, text), private.stage_contact_audit(),
  private.contact_roles_text(valtrim.person_role[]), private.stage_contact_roles_audit(),
  private.describe_contact_audit(private.audit_batches), private.audit_password_login(), private.audit_job_document(),
  private.audit_purchasing_alias(), private.audit_purchasing_settings(), private.audit_purchasing_report_email()
  from public, anon, authenticated;

commit;
