-- One Activity History (29 Dec 2026).
--
-- 20270108137510 and the migrations 20270109104000 to 20270109108000 were written at the same time and recorded
-- the same things twice: Jobs, Plans, prices, Packages, invoices and Extras / COs. The first one stays, because it
-- also covers the Phases, the Lots and the Calendar. This removes the repeated part of the others and adds to the
-- first one what only they told. From them stay the Builder Setup, the QuickBooks setup, and the Purchase Order
-- PDFs and emails of the Extras / COs.
begin;

-- 1. The repeated part. Dropping a trigger function drops its triggers.
drop table private.audit_pending_changes;
drop function private.note_audit_change() cascade;
drop function private.write_pending_audit_events();
drop function private.audit_job_value(text, jsonb);
drop function private.audit_count(bigint, text);
drop function private.add_job_audit_event(uuid, uuid, text, text, bigint, text, jsonb, jsonb, jsonb, jsonb);

drop function private.note_package_change() cascade;
drop function private.audit_package_submission() cascade;
drop function private.note_package_audit(private.audit_pending_packages);
drop function private.record_package_audit(private.audit_pending_packages);
drop table private.audit_pending_packages;
drop function private.write_package_audit_event();
drop function private.add_package_audit_event(bigint, uuid, text, text, jsonb, jsonb, text);
drop function private.package_status_label(text, text);
drop function private.invoice_payment_label(text);

drop table private.audit_pending_change_orders, private.audit_pending_change_order_rows;
drop function private.note_change_order_change() cascade;
drop function private.write_change_order_audit_event();
drop function private.record_change_order_audit(bigint, uuid);
drop function private.audit_date_label(text);

-- 2. Extras / COs: the title, the Package that made it, and the note of a change of status.
create or replace function private.audit_change_order_value(p_order valtrim.change_orders)
returns jsonb language sql stable set search_path = ''
as $$
  select case when p_order.id is null then null else jsonb_build_object(
    'Status', case p_order.status
      when 'DRAFT' then 'Draft' when 'PENDING' then 'Pending' when 'APPROVED' then 'Approved' else 'Cancelled'
    end,
    'Title', p_order.title,
    'From Package', (
      select package.package_number from valtrim.draw_packages package where package.id = p_order.source_package_id
    ),
    'PO / CO #', p_order.po_co_number,
    'Internal number', p_order.internal_number,
    'Requested by', p_order.requested_by,
    'Request date', private.audit_date(p_order.request_date),
    'Needed by', private.audit_date(p_order.needed_by_date),
    'Reason', p_order.cancel_reason,
    '_status', p_order.status,
    '_number', p_order.change_order_number
  ) end
$$;

create function private.stage_change_order_status_note_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  -- Of the kind "rule" because that kind is only listed: it never decides what the event says.
  perform private.stage_audit('CHANGE_ORDER', jsonb_build_array(jsonb_build_object(
    'entity', new.change_order_id,
    'job', (select change_order.job_id from valtrim.change_orders change_order where change_order.id = new.change_order_id),
    'kind', 'rule', 'key', 'status-note', 'label', 'Change of status',
    'new', jsonb_build_object('Note', new.note)
  )), new.changed_by);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

-- The reason for cancelling is already a value of the Extra / CO.
create trigger change_order_status_history_activity_history
after insert on valtrim.change_order_status_history
for each row when (new.note is not null and new.new_status <> 'CANCELLED')
execute function private.stage_change_order_status_note_audit();

-- 3. Packages: their documents, an invoice taken off, and a change QuickBooks did not take.
create function private.stage_package_document_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_row valtrim.package_documents := case when tg_op = 'DELETE' then old else new end;
begin
  perform private.stage_audit('PACKAGE', jsonb_build_array(jsonb_build_object(
    'entity', v_row.package_id,
    'job', (select package.job_id from valtrim.draw_packages package where package.id = v_row.package_id),
    'kind', 'document', 'key', v_row.id, 'label', v_row.label,
    'old', case when tg_op <> 'INSERT' and old.file_id is not null then jsonb_build_object('_file', old.file_id, 'File', (
      select file.original_filename from valtrim.stored_files file where file.id = old.file_id)) end,
    'new', case when tg_op <> 'DELETE' and new.file_id is not null then jsonb_build_object('_file', new.file_id, 'File', (
      select file.original_filename from valtrim.stored_files file where file.id = new.file_id)) end
  )), case when tg_op <> 'DELETE' then new.completed_by end);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger package_documents_activity_history
after insert or update or delete on valtrim.package_documents
for each row execute function private.stage_package_document_audit();

create function private.stage_quickbooks_invoice_problem_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_row jsonb := to_jsonb(new);
  v_cleared boolean := tg_table_name = 'quickbooks_invoice_sync_archive';
begin
  perform private.stage_audit('PACKAGE', jsonb_build_array(jsonb_build_object(
    'entity', new.package_id,
    'job', (select package.job_id from valtrim.draw_packages package where package.id = new.package_id),
    'kind', case when v_cleared then 'invoice_cleared' else 'invoice_problem' end, 'key', new.package_id,
    'new', case when v_cleared then jsonb_build_object('Reason', v_row -> 'archive_reason', '_cleared', true)
      else jsonb_build_object('Error', v_row -> 'update_error') end
  )), (v_row ->> 'archived_by')::uuid);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger quickbooks_invoice_sync_archive_activity_history
after insert on valtrim.quickbooks_invoice_sync_archive
for each row execute function private.stage_quickbooks_invoice_problem_audit();

create trigger quickbooks_invoice_syncs_problem_activity_history
after update on valtrim.quickbooks_invoice_syncs
for each row when (new.update_error is not null and new.update_error is distinct from old.update_error)
execute function private.stage_quickbooks_invoice_problem_audit();

-- What the Package says when nothing else happened to it; otherwise these are more lines of that event.
alter function private.describe_package_audit(private.audit_batches, text) rename to describe_package_main_audit;

create function private.describe_package_audit(p_batch private.audit_batches, p_job_text text)
returns private.audit_description
language plpgsql stable security definer set search_path = ''
as $$
declare
  c_more_kinds constant text[] := array['document', 'invoice_cleared', 'invoice_problem'];
  v_event private.audit_description := private.describe_package_main_audit(p_batch, p_job_text);
  v_number text;
begin
  if v_event.action is not null then
    -- A Package that was deleted lists only the Package.
    if 'invoice' = any(v_event.kinds) then
      v_event.kinds := v_event.kinds || c_more_kinds;
    end if;
    return v_event;
  end if;

  select package.package_number into v_number from valtrim.draw_packages package where package.id = p_batch.entity_id;
  v_event.module := 'BILLING';
  v_event.result := 'SUCCESS';
  v_event.entity_type := 'DRAW_PACKAGE';
  v_event.label := coalesce(v_number, 'Package');
  v_event.kinds := array['invoice', 'total'] || c_more_kinds;

  if private.audit_item_count(p_batch, 'invoice_cleared', 'added') > 0 then
    v_event.action := 'INVOICE_CLEARED';
    v_event.summary := format('The QuickBooks invoice of package %s of %s was taken off, so it can get a new one.',
      v_event.label, p_job_text);
  elsif private.audit_item_count(p_batch, 'invoice_problem', 'added') > 0 then
    v_event.action := 'INVOICE_UPDATED';
    v_event.result := 'FAILED';
    v_event.summary := format('The QuickBooks invoice of package %s of %s could not be updated.',
      v_event.label, p_job_text);
  elsif private.audit_item_count(p_batch, 'document', 'removed') > 0 then
    v_event.action := 'PACKAGE_DOCUMENT_REMOVED';
    v_event.summary := format('A document of package %s of %s was removed.', v_event.label, p_job_text);
  elsif private.audit_item_count(p_batch, 'document', 'added') + private.audit_item_count(p_batch, 'document', 'changed') > 0 then
    v_event.action := 'PACKAGE_DOCUMENT_SAVED';
    v_event.summary := format('A document of package %s of %s was saved.', v_event.label, p_job_text);
  else
    return null;
  end if;
  return v_event;
end;
$$;

-- 4. Calendar: what the Superintendent answered. From the link of the email there is no user, so the event names the
-- person the link was sent to. The setting lasts only this transaction.
create function private.name_calendar_link_person()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_person text := nullif(btrim(current_setting('valtrim.audit_link_person', true)), '');
begin
  if v_person is not null then
    new.actor_name := left(v_person, 150);
    new.metadata := new.metadata || '{"fromEmailLink": true}';
  end if;
  return new;
end;
$$;

create trigger audit_events_name_calendar_link_person
before insert on valtrim.audit_events
for each row when (new.module = 'CALENDAR' and new.actor_type = 'SYSTEM')
execute function private.name_calendar_link_person();

create function private.note_calendar_link_person()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform set_config('valtrim.audit_link_person', new.recipient_name, true);
  return null;
end;
$$;

create trigger production_date_notices_activity_history
after update on valtrim.production_date_notices
for each row when (old.responded_at is null and new.responded_at is not null)
execute function private.note_calendar_link_person();

create function private.audit_builder_follow_up_answer()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_answer text := case new.action when 'CONFIRMED' then 'Confirmed' when 'NOT_READY' then 'Not ready'
    when 'NO_RESPONSE' then 'No response' when 'ON_HOLD' then 'On hold' else 'Completed' end;
begin
  if new.response_token_id is not null then
    perform set_config('valtrim.audit_link_person', coalesce(new.contact_name, ''), true);
    -- "Not ready" from the link always moves the date, and that is already an event.
    if new.action = 'NOT_READY' then
      return null;
    end if;
  end if;

  insert into valtrim.audit_events (
    module, action, actor_type, actor_user_id, actor_name, actor_email, actor_role,
    entity_type, entity_id, entity_label, summary, metadata
  )
  select 'CALENDAR', 'CALENDAR_FOLLOW_UP_ANSWERED', case when actor.id is null then 'SYSTEM' else 'USER' end,
    actor.id, coalesce(actor.name, 'System'), actor.email, actor.role::text,
    'PRODUCTION_ACTIVITY', activity.id::text, left(format('Phase %s · Job %s', phase.code, job.code), 200),
    format('%s of Phase %s of Job %s for %s: %s.',
      case stage.stage_type when 'SHUTTER' then 'Shutter' else stage.stage_type::text end,
      phase.code, job.code, private.audit_date(new.target_work_date), lower(v_answer)),
    jsonb_strip_nulls(jsonb_build_object('jobId', job.id, 'jobCode', job.code, 'community', job.community,
      'builderName', builder.name))
      || jsonb_build_object('changes', jsonb_build_array(
        jsonb_build_object('label', 'Answer', 'before', null, 'after', v_answer),
        jsonb_build_object('label', 'Superintendent', 'before', null, 'after', coalesce(new.contact_name, 'Not set'))))
  from valtrim.production_schedules schedule
  join valtrim.production_stages stage on stage.id = schedule.stage_id
  join valtrim.production_activities activity on activity.id = stage.activity_id
  join valtrim.phases phase on phase.id = activity.phase_id
  join valtrim.jobs job on job.id = activity.job_id
  join valtrim.builders builder on builder.id = job.builder_id
  left join valtrim.app_users actor on actor.id = coalesce((select auth.uid()), new.created_by)
  where schedule.id = new.schedule_id;
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger builder_follow_up_events_activity_history
after insert on valtrim.builder_follow_up_events
for each row when (new.action in ('CONFIRMED', 'NOT_READY', 'NO_RESPONSE', 'ON_HOLD', 'COMPLETED'))
execute function private.audit_builder_follow_up_answer();

revoke all on function
  private.stage_change_order_status_note_audit(), private.stage_package_document_audit(),
  private.stage_quickbooks_invoice_problem_audit(), private.describe_package_audit(private.audit_batches, text),
  private.name_calendar_link_person(), private.note_calendar_link_person(), private.audit_builder_follow_up_answer()
  from public, anon, authenticated;

commit;
