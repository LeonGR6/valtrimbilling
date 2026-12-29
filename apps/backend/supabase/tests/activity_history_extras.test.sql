-- What 20270109109000 adds to the Activity History, and that nothing is told twice. It calls the same database
-- functions as the Edge Functions and never QuickBooks. Everything rolls back. It needs one active ADMIN.
begin;

create extension if not exists pgtap with schema extensions;

select plan(38);

create temporary table context as
select (select app_user.id from valtrim.app_users app_user
  where app_user.is_active and app_user.role = 'ADMIN' order by app_user.id limit 1) as admin_id;

create function pg_temp.sign_in(p_yes boolean) returns void language sql as $$
  select set_config('request.jwt.claims', case when p_yes
    then jsonb_build_object('sub', admin_id, 'role', 'authenticated')::text else '{}' end, true) from context
$$;
select pg_temp.sign_in(true);

-- A Builder with two Draws of 60% and 40%, 10% of Retention, and three Lots of $1,000.
insert into valtrim.builders (code, name, is_active) values ('ZZHIS', 'ZZ History Builder', true);
select valtrim.save_builder_billing_setup((select id from valtrim.builders where code = 'ZZHIS'),
  '{"frequency": "MONTHLY", "cutoffDay": 20, "paymentTermsDays": 30, "invoiceLineFormat": "LOT_SCOPE",
    "submissionMethod": "PORTAL", "submissionDestination": "Their portal", "retentionEnabled": true, "retentionPercentage": 10}'::jsonb,
  '[{"drawNumber": 1, "percentage": 60, "eventType": "EXT"}, {"drawNumber": 2, "percentage": 40, "eventType": "DM"}]'::jsonb,
  '[]'::jsonb);
insert into valtrim.people (name, email, territory) values ('ZZ History Supervisor', 'zzhistory@example.test', 'North');
insert into valtrim.person_roles (person_id, role) select id, 'SUPERVISOR' from valtrim.people where name = 'ZZ History Supervisor';
insert into valtrim.builder_contacts (builder_id, type, name, email)
select id, 'JOBSITE_SUPERINTENDENT', 'ZZ Superintendent', 'zzhistory@builder.test' from valtrim.builders where code = 'ZZHIS';
insert into valtrim.jobs (builder_id, code, community, supervisor_id, superintendent_id, billing_setup_version_id)
select builder.id, 'ZZHIS-1', 'ZZ Community', person.id, contact.id, version.id
from valtrim.builders builder
join valtrim.billing_setup_versions version on version.builder_id = builder.id and version.status = 'ACTIVE'
join valtrim.builder_contacts contact on contact.builder_id = builder.id
join valtrim.people person on person.name = 'ZZ History Supervisor'
where builder.code = 'ZZHIS';
create function pg_temp.job_id() returns bigint language sql stable as $$
  select id from valtrim.jobs where code = 'ZZHIS-1'
$$;
insert into valtrim.plans (job_id, code, name) values (pg_temp.job_id(), 'P1', 'Plan one');
insert into valtrim.plan_prices (plan_id, base_price, effective_from)
select id, 1000, current_date - 10 from valtrim.plans where job_id = pg_temp.job_id();
insert into valtrim.phases (job_id, code) values (pg_temp.job_id(), '1');
insert into valtrim.lots (phase_id, job_id, plan_id, lot_number, display_order)
select phase.id, phase.job_id, plan.id, lot.number, lot.number::integer
from valtrim.phases phase
join valtrim.plans plan on plan.job_id = phase.job_id
cross join (values ('11'), ('12'), ('13')) lot(number)
where phase.job_id = pg_temp.job_id();
insert into valtrim.job_documents (job_id, document_type, storage_path, original_name, size_bytes, uploaded_by, is_complete)
select pg_temp.job_id(), 'PRELIMINARY_NOTICE', 'zz-history/notice.pdf', 'notice.pdf', 10, admin_id, true from context;

create temporary table before_test as select id from valtrim.audit_events;
create temporary view events as
select event.* from valtrim.audit_events event where not exists (select 1 from before_test where before_test.id = event.id);
-- As a commit does: the work of the application first, and the history of all of it at the end.
create function pg_temp.finish_request() returns void language plpgsql as $$
declare
  v_name text;
begin
  for v_name in
    select format('%I.%I', namespace.nspname, own.conname)
    from pg_constraint own join pg_namespace namespace on namespace.oid = own.connamespace
    where own.contype = 't' and own.condeferrable and namespace.nspname = 'valtrim'
  loop
    execute format('set constraints %s immediate', v_name);
  end loop;
  set constraints all immediate;
  set constraints all deferred;
end;
$$;
create function pg_temp.next_step() returns void language sql as $$
  delete from valtrim.audit_events where id in (select id from events);
  select set_config('valtrim.audit_link_person', '', true), set_config('valtrim.change_order_synced_packages', '', true);
$$;
create function pg_temp.actions() returns text language sql stable as $$
  select string_agg(action || ' ' || actor_type || ' ' || result, ', ' order by action) from events
$$;
create function pg_temp.change(p_label text) returns text language sql stable as $$
  select string_agg(coalesce(change ->> 'before', 'none') || ' > ' || coalesce(change ->> 'after', 'none'), ', ')
  from events, jsonb_array_elements(metadata -> 'changes') change where change ->> 'label' = p_label
$$;
create function pg_temp.lot_id(p_number text) returns bigint language sql stable as $$
  select id from valtrim.lots where job_id = pg_temp.job_id() and lot_number = p_number
$$;
create temporary table orders (name text primary key, id bigint);
create function pg_temp.order_id(p_name text) returns bigint language sql stable as $$ select id from orders where name = p_name $$;
select pg_temp.finish_request();
select pg_temp.next_step();

select is((select count(*) from pg_trigger own join pg_proc work on work.oid = own.tgfoid
  where work.proname in ('note_audit_change', 'note_package_change', 'note_change_order_change', 'audit_package_submission')), 0::bigint,
  'The triggers that told the same twice are gone');

-- Extras / COs ------------------------------------------------------------------------------------------

insert into orders select 'P', valtrim.create_change_order(p_job_id => pg_temp.job_id(), p_title => 'By Plan', p_requested_by => 'Someone',
  p_lines => (select jsonb_agg(jsonb_build_object('lot_id', id, 'scope_of_work', 'Upgrade', 'amount', 10)) from valtrim.lots where job_id = pg_temp.job_id() and lot_number in ('11', '12')),
  p_internal_number => null, p_request_date => null, p_needed_by_date => null,
  p_coverage => (select jsonb_build_object('mode', 'plans', 'planIds', jsonb_build_array(id::text)) from valtrim.plans where job_id = pg_temp.job_id()),
  p_status => 'APPROVED', p_po_co_number => null,
  p_plan_rules => (select jsonb_build_array(jsonb_build_object('plan_id', id, 'scope_of_work', 'Upgrade', 'amount', 10)) from valtrim.plans where job_id = pg_temp.job_id()));
select pg_temp.finish_request();
select is(pg_temp.actions(), 'CHANGE_ORDER_CREATED USER SUCCESS', 'A new Extra / CO is one event');
select is(pg_temp.change('Title'), 'none > By Plan', 'It has the title');
select pg_temp.next_step();
insert into orders select 'package', valtrim.create_draw_package_with_price_differences(pg_temp.job_id(),
  (select jsonb_build_array(jsonb_build_object('lot_id', pg_temp.lot_id('13'), 'draw_number', 1))));
select pg_temp.finish_request();
select is(pg_temp.actions(), 'CHANGE_ORDER_CREATED USER SUCCESS, PACKAGE_CREATED USER SUCCESS', 'A Package that makes an Extra / CO is one event of each');
select is(pg_temp.change('From Package'), (select 'none > ' || package_number from valtrim.draw_packages where id = pg_temp.order_id('package')), 'The Extra / CO says which Package made it');
select pg_temp.next_step();
insert into orders select 'S', valtrim.create_change_order(p_job_id => pg_temp.job_id(), p_title => 'Gate', p_requested_by => 'Someone',
  p_lines => '[{"location": "Clubhouse", "scope_of_work": "Gate", "amount": 20}]', p_internal_number => null, p_request_date => null,
  p_needed_by_date => null, p_coverage => '{}', p_status => 'APPROVED', p_po_co_number => null, p_plan_rules => '[]');
select pg_temp.finish_request();
select pg_temp.next_step();
select valtrim.set_change_order_status(pg_temp.order_id('S'), 'DRAFT', 'Wrong amount');
select pg_temp.finish_request();
select is(pg_temp.actions(), 'CHANGE_ORDER_BACK_TO_DRAFT USER SUCCESS', 'Moving it back is one event');
select is(pg_temp.change('Change of status'), 'none > Note: Wrong amount', 'And it has the note');
select pg_temp.next_step();
select valtrim.delete_change_order(pg_temp.order_id('S'));
select pg_temp.finish_request();
select ok((select action = 'CHANGE_ORDER_DELETED' and summary like '%$20.00%' and metadata::text like '%Gate%' and metadata::text like '%Clubhouse%' from events),
  'A deleted Extra / CO keeps its total, title and lines');
select pg_temp.next_step();

-- Purchase Order PDFs and emails ----------------------------------------------------------------------------

insert into valtrim.change_order_po_files (storage_path, original_name, size_bytes, content_sha256, uploaded_by)
select 'zz-history/po.pdf', 'po.pdf', 10, repeat('a', 64), admin_id from context;
select is((select action || ' ' || (changes -> 0 ->> 'after') from events), 'CHANGE_ORDER_PO_UPLOADED Waiting for its Job', 'An uploaded PDF is an event');
select pg_temp.next_step();
update valtrim.change_order_po_files set read_status = 'READING' where storage_path = 'zz-history/po.pdf';
select is((select count(*) from events), 0::bigint, 'Reading it is not');
update valtrim.change_order_po_files set job_id = pg_temp.job_id() where storage_path = 'zz-history/po.pdf';
select is((select action || ' ' || (changes -> 0 ->> 'after') from events), 'CHANGE_ORDER_PO_ASSIGNED ZZHIS-1', 'Giving it a Job is an event');
select pg_temp.next_step();
delete from valtrim.change_order_po_files where storage_path = 'zz-history/po.pdf';
select is((select action::text from events), 'CHANGE_ORDER_PO_DELETED', 'Deleting it is an event');
select pg_temp.next_step();

-- Emails: the functions write with the service account -------------------------------------------------------------------------

update valtrim.change_order_invoice_email_settings set recipients = array['zz@example.test'], weekday = case weekday when 1 then 2 else 1 end;
select ok((select action = 'CHANGE_ORDER_INVOICE_LIST_CONFIGURED' and changes @> '[{"field": "Sent to", "after": "zz@example.test"}]' from events),
  'Changing the weekly email is an event');
select pg_temp.next_step();
select pg_temp.sign_in(false);
insert into valtrim.change_order_approval_emails (change_order_id, line_count, recipients, subject, sent_from, sent_by)
select pg_temp.order_id('P'), 2, array['a@example.test', 'b@example.test'], 'Approved', 'box@example.test', admin_id from context;
select ok((select action = 'CHANGE_ORDER_EMAILED' and actor_user_id = (select admin_id from context)
  and changes @> '[{"field": "Sent to", "after": "a@example.test, b@example.test"}]' from events), 'An email names who sent it and who received it');
select pg_temp.next_step();

select pg_temp.sign_in(true);

-- Documents of a Package and problems of its invoice ------------------------------------------------------------

create temporary table files as
with added as (
  insert into valtrim.stored_files (bucket_id, object_path, original_filename)
  values ('zz', 'zz-history/a.pdf', 'a.pdf'), ('zz', 'zz-history/b.pdf', 'b.pdf') returning id, original_filename
) select * from added;
insert into valtrim.package_documents (package_id, document_type, label, status, file_id, completed_at)
select pg_temp.order_id('package'), 'RELEASE', 'ZZ Release', 'COMPLETE', id, now() from files where original_filename = 'a.pdf';
select pg_temp.finish_request();
select is(pg_temp.actions(), 'PACKAGE_DOCUMENT_SAVED USER SUCCESS', 'A saved document is an event');
select is(pg_temp.change('ZZ Release'), 'none > File: a.pdf', 'It names the file');
select pg_temp.next_step();
update valtrim.package_documents set file_id = (select id from files where original_filename = 'b.pdf') where label = 'ZZ Release';
select pg_temp.finish_request();
select is(pg_temp.change('ZZ Release – File'), 'a.pdf > b.pdf', 'A replaced one has both files');
select pg_temp.next_step();
update valtrim.package_documents set notes = 'Other' where label = 'ZZ Release';
select pg_temp.finish_request();
select is(pg_temp.actions(), null, 'Another change of it is not');
delete from valtrim.package_documents where label = 'ZZ Release';
select pg_temp.finish_request();
select is(pg_temp.actions(), 'PACKAGE_DOCUMENT_REMOVED USER SUCCESS', 'A removed one is an event');
select pg_temp.next_step();

select pg_temp.sign_in(false);
select valtrim.claim_quickbooks_invoice_sync(pg_temp.order_id('package'), admin_id, 'production', 'realm', 'ZZ-1') from context;
select valtrim.complete_quickbooks_invoice_sync(pg_temp.order_id('package'), 'q1', 'ZZ-1', '0', 540.00, '{"secret": "payload"}', null, null, null);
select pg_temp.finish_request();
select is(pg_temp.actions(), 'INVOICE_CREATED USER SUCCESS', 'A created invoice is one event');
select pg_temp.next_step();
update valtrim.quickbooks_invoice_syncs set update_pending = true, update_error = 'QuickBooks did not answer' where package_id = pg_temp.order_id('package');
select pg_temp.finish_request();
select is(pg_temp.actions(), 'INVOICE_UPDATED SYSTEM FAILED', 'A change QuickBooks did not take is a failed event');
select ok((select metadata::text like '%QuickBooks did not answer%' from events), 'With the error');
select pg_temp.next_step();
select valtrim.void_quickbooks_invoice_sync(pg_temp.order_id('package'), admin_id) from context;
select pg_temp.finish_request();
select is(pg_temp.actions(), 'INVOICE_VOIDED USER SUCCESS', 'A voided invoice is one event');
select pg_temp.next_step();
select valtrim.detach_voided_quickbooks_invoice(pg_temp.order_id('package'), admin_id) from context;
select pg_temp.finish_request();
select is(pg_temp.actions(), 'INVOICE_CLEARED USER SUCCESS', 'Taking it off the Package is one event of the person');
select ok((select metadata::text like '%ZZ-1%' and metadata::text not like '%payload%' from events), 'With its number, never what was sent to QuickBooks');
select pg_temp.next_step();

-- The QuickBooks setup --------------------------------------------------------------------------------------------

insert into valtrim.builder_quickbooks_customers (builder_id, environment, customer_id, display_name, created_by)
select id, 'production', '1', 'Customer one', admin_id from valtrim.builders, context where code = 'ZZHIS';
update valtrim.builder_quickbooks_customers set display_name = 'Customer 1' where display_name = 'Customer one';
select ok((select action = 'QUICKBOOKS_CUSTOMER_LINKED' and entity_type = 'BUILDER' and actor_user_id = (select admin_id from context)
  and changes -> 0 ->> 'after' = 'Customer one' from events), 'Linking a Builder is one event; a new name of the same Customer is not');
select pg_temp.next_step();
select valtrim.unlink_builder_quickbooks_customer(admin_id, id, 'production') from valtrim.builders, context where code = 'ZZHIS';
select ok((select action = 'QUICKBOOKS_CUSTOMER_UNLINKED' and actor_user_id = (select admin_id from context)
  and changes -> 0 ->> 'before' = 'Customer 1' from events), 'Unlinking it names who did it');
select pg_temp.next_step();

insert into valtrim.quickbooks_connections (environment, realm_id, company_name, refresh_token_secret_id, granted_scope, status, connected_by, connected_at)
select 'sandbox', 'zz', 'ZZ Company', gen_random_uuid(), 'scope', 'CONNECTED', admin_id, now() + interval '1 second' from context
on conflict (environment) do update set company_name = excluded.company_name, connected_by = excluded.connected_by, connected_at = excluded.connected_at;
update valtrim.quickbooks_connections set token_lease_owner = gen_random_uuid(), token_lease_expires_at = now() where environment = 'sandbox';
select ok((select action = 'QUICKBOOKS_CONNECTED' and actor_user_id = (select admin_id from context) and entity_label = 'QuickBooks Test'
  and changes -> 0 ->> 'after' = 'ZZ Company' from events), 'Connecting a company is one event; renewing its token is not');
select pg_temp.next_step();

select pg_temp.sign_in(true);
insert into valtrim.quickbooks_environment_log (environment, previous_environment, changed_by) select 'production', 'sandbox', admin_id from context;
select ok((select action = 'QUICKBOOKS_MODE_CHANGED' and changes @> '[{"before": "Test", "after": "Production"}]' from events),
  'Changing where new invoices go is an event');
select pg_temp.next_step();

-- What the Superintendent answers ----------------------------------------------------------------------------------

create temporary table visit as
with activity as (
  insert into valtrim.production_activities (phase_id, job_id, supervisor_id, superintendent_id, supervisor_name, superintendent_name)
  select phase.id, job.id, job.supervisor_id, job.superintendent_id, 'ZZ History Supervisor', 'ZZ Superintendent'
  from valtrim.jobs job join valtrim.phases phase on phase.job_id = job.id where job.id = pg_temp.job_id() returning id
), stage as (
  insert into valtrim.production_stages (activity_id, stage_type) select id, 'EXT' from activity returning id, activity_id
) select id as stage_id, activity_id, null::bigint as schedule_id from stage;
insert into valtrim.production_schedules (stage_id, activity_id, variant, scheduled_date, date_owner)
select stage_id, activity_id, 'BASE', current_date + 20, 'SUPERVISOR' from visit;
update visit set schedule_id = (select id from valtrim.production_schedules schedule where schedule.stage_id = visit.stage_id);
select pg_temp.finish_request();
select is(pg_temp.actions(), 'CALENDAR_EVENT_CREATED USER SUCCESS', 'An event of the Calendar is one event');
select pg_temp.next_step();
insert into valtrim.production_date_notices (activity_id, items, recipient_contact_id, recipient_name, recipient_email, request_id, status, expires_at)
select activity_id, jsonb_build_array(jsonb_build_object('scheduleId', schedule_id, 'main', true, 'to', current_date + 20)),
  (select superintendent_id from valtrim.jobs where id = pg_temp.job_id()), 'ZZ Superintendent', 'zzhistory@builder.test', 'zz-history-1', 'SENT', now() + interval '1 day' from visit;
select set_config('request.jwt.claims', '{"role": "service_role"}', true);
select valtrim.answer_production_date_notice((select public_id from valtrim.production_date_notices where request_id = 'zz-history-1'),
  'NOT_READY', (select jsonb_build_object(schedule_id::text, current_date + 23) from visit), null);
select pg_temp.finish_request();
select is(pg_temp.actions(), 'CALENDAR_DATE_CHANGED SYSTEM SUCCESS', 'A date moved from the link of the email is one event');
select ok((select actor_name = 'ZZ Superintendent' and actor_user_id is null and metadata @> '{"fromEmailLink": true}' from events),
  'It names the Superintendent and says it came from the link');
select pg_temp.next_step();

select pg_temp.sign_in(true);
insert into valtrim.builder_follow_up_events (schedule_id, action, target_work_date, contact_name, created_by)
select schedule_id, 'CONFIRMED', current_date + 23, 'ZZ Superintendent', admin_id from visit, context;
insert into valtrim.builder_follow_up_events (schedule_id, action, target_work_date) select schedule_id, 'EMAIL_SENT', current_date + 23 from visit;
select is(pg_temp.actions(), 'CALENDAR_FOLLOW_UP_ANSWERED USER SUCCESS', 'An answer someone records is an event; the email is not');
select is(pg_temp.change('Answer') || ', ' || pg_temp.change('Superintendent'), 'none > Confirmed, none > ZZ Superintendent', 'It has the answer and who gave it');
select pg_temp.next_step();
update valtrim.production_schedules set scheduled_date = current_date + 24 where id = (select schedule_id from visit);
select pg_temp.finish_request();
select ok((select actor_user_id = (select admin_id from context) and not metadata ? 'fromEmailLink' from events where action = 'CALENDAR_DATE_CHANGED'),
  'A date a person moves is still theirs');
select pg_temp.next_step();

-- If the history fails ----------------------------------------------------------------------------------------------

alter table valtrim.audit_events add constraint zz_audit_fails check (module not in ('CALENDAR', 'BILLING')) not valid;
select lives_ok($$
  do $do$ begin
    insert into valtrim.builder_follow_up_events (schedule_id, action, target_work_date) select schedule_id, 'ON_HOLD', current_date + 24 from visit;
    insert into valtrim.package_documents (package_id, document_type, label, file_id) select pg_temp.order_id('package'), 'RELEASE', 'ZZ Release', id from files limit 1;
    set constraints all immediate;
  end $do$
$$, 'What the person did is saved even if its history fails');
alter table valtrim.audit_events drop constraint zz_audit_fails;
select is((select count(*) from private.audit_batches) + (select count(*) from private.audit_batch_items), 0::bigint, 'No note stays behind');

select ok(not has_function_privilege('authenticated', 'valtrim.unlink_builder_quickbooks_customer(uuid,bigint,text)', 'execute')
  and has_function_privilege('service_role', 'valtrim.unlink_builder_quickbooks_customer(uuid,bigint,text)', 'execute')
  and not has_function_privilege('authenticated', 'private.describe_package_audit(private.audit_batches,text)', 'execute'),
  'Users cannot name another person or write events themselves');

select * from finish();

rollback;
