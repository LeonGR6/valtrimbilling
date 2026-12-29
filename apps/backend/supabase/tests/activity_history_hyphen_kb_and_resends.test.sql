-- Emails of Customer Service sent again, Hyphen Orders and KB Orders are in Activity History (20270109111000).
-- Everything rolls back. It needs one active ADMIN.
begin;

create extension if not exists pgtap with schema extensions;

select plan(36);

create temporary table context as
select (select app_user.id from valtrim.app_users app_user
  where app_user.is_active and app_user.role = 'ADMIN' order by app_user.id limit 1) as admin_id;

create function pg_temp.sign_in(p_yes boolean) returns void language sql as $$
  select set_config('request.jwt.claims', case when p_yes
    then jsonb_build_object('sub', admin_id, 'role', 'authenticated')::text else '{}' end, true) from context
$$;
select pg_temp.sign_in(true);

-- A Builder with two Draws of 60% and 40%, 10% of Retention, and three Lots of $1,000.
insert into valtrim.builders (code, name, is_active) values ('ZZKBH', 'ZZ Hyphen Builder', true);
select valtrim.save_builder_billing_setup((select id from valtrim.builders where code = 'ZZKBH'),
  '{"frequency": "MONTHLY", "cutoffDay": 20, "paymentTermsDays": 30, "invoiceLineFormat": "LOT_SCOPE",
    "submissionMethod": "PORTAL", "submissionDestination": "Their portal", "retentionEnabled": true, "retentionPercentage": 10}'::jsonb,
  '[{"drawNumber": 1, "percentage": 60, "eventType": "EXT"}, {"drawNumber": 2, "percentage": 40, "eventType": "DM"}]'::jsonb,
  '[]'::jsonb);
insert into valtrim.people (name, email, territory) values ('ZZ Hyphen Supervisor', 'zzhyphen@example.test', 'North');
insert into valtrim.person_roles (person_id, role) select id, 'SUPERVISOR' from valtrim.people where name = 'ZZ Hyphen Supervisor';
insert into valtrim.builder_contacts (builder_id, type, name, email)
select id, 'JOBSITE_SUPERINTENDENT', 'ZZ Superintendent', 'zzhyphen@builder.test' from valtrim.builders where code = 'ZZKBH';
insert into valtrim.jobs (builder_id, code, community, supervisor_id, superintendent_id, billing_setup_version_id)
select builder.id, 'ZZKBH-1', 'ZZ Community', person.id, contact.id, version.id
from valtrim.builders builder
join valtrim.billing_setup_versions version on version.builder_id = builder.id and version.status = 'ACTIVE'
join valtrim.builder_contacts contact on contact.builder_id = builder.id
join valtrim.people person on person.name = 'ZZ Hyphen Supervisor'
where builder.code = 'ZZKBH';
create function pg_temp.job_id() returns bigint language sql stable as $$
  select id from valtrim.jobs where code = 'ZZKBH-1'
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
select pg_temp.job_id(), 'PRELIMINARY_NOTICE', 'zz-hyphen/notice.pdf', 'notice.pdf', 10, admin_id, true from context;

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
select pg_temp.finish_request();
select pg_temp.next_step();

-- Customer Service emails sent again -------------------------------------------------------------------------

create temporary table request as
with property as (insert into valtrim.service_properties (address) values ('ZZ Hyphen property') returning id)
select null::bigint as id, id as property_id from property;
with made as (
  insert into valtrim.service_requests (property_id, reported_on, homeowner_name, homeowner_email, description, work_category, estimated_duration_minutes)
  select property_id, current_date, 'ZZ Customer', 'zzcustomer@example.test', 'ZZ', 'HARDWARE', 60 from request returning id
) update request set id = made.id from made;
create function pg_temp.email(p_target integer, p_by uuid, p_status text, p_extra jsonb default '{}') returns void language sql as $$
  insert into valtrim.service_communications (request_id, channel, communication_type, status, recipient, error_message, metadata, created_by)
  select id, 'EMAIL', 'APPOINTMENT_PROPOSAL', p_status::valtrim.service_communication_status, 'zzcustomer@example.test',
    case when p_status = 'FAILED' then 'No mailbox' end,
    jsonb_build_object('subject', 'Your visit', 'delivery', jsonb_build_object('kind', 'PROPOSAL_INVITATION', 'targetId', p_target)) || p_extra, p_by
  from request
$$;
select pg_temp.finish_request();
select pg_temp.next_step();
select pg_temp.email(-1, admin_id, 'FAILED') from context;
select is(pg_temp.actions(), null, 'The first email is not a resend');
select pg_temp.email(-1, admin_id, 'FAILED') from context;
select is(pg_temp.actions() || ', ' || pg_temp.change('Error'), 'SERVICE_EMAIL_RESENT USER FAILED, none > No mailbox', 'Trying again one that failed is, with how it went');
select pg_temp.next_step();
select pg_temp.email(-2, admin_id, 'SENT', '{"resentBy": "ZZ"}') from context;
select is(pg_temp.actions() || ', ' || pg_temp.change('Sent to'), 'SERVICE_EMAIL_RESENT USER SUCCESS, none > zzcustomer@example.test', 'One sent again by hand is');
select ok((select entity_label = (select folio from valtrim.service_requests where id = (select id from request)) from events), 'It has its request');
select pg_temp.next_step();

-- Hyphen Orders ----------------------------------------------------------------------------------------------

insert into valtrim.spconnect_messages (environment, kind, builder_order_number, body_sha256, payload)
values ('UAT', 'UNKNOWN', 'ZZ-77', repeat('a', 64), '{}');
create temporary table message as select id from valtrim.spconnect_messages where builder_order_number = 'ZZ-77';
select is(pg_temp.actions(), null, 'A message that arrives is not an event');
select valtrim.spconnect_message_review(id, true, 'Fine') from message;
select is(pg_temp.actions() || ', ' || pg_temp.change('Reviewed') || ', ' || pg_temp.change('Note'), 'HYPHEN_MESSAGE_REVIEWED USER SUCCESS, No > Yes, none > Fine', 'A message someone reviews');
select pg_temp.next_step();
select valtrim.spconnect_message_review(id, true, 'Fine') from message;
select is(pg_temp.actions(), null, 'Saving the same is not an event');
select valtrim.spconnect_message_review(id, false, 'Fine') from message;
select is(pg_temp.actions() || ', ' || pg_temp.change('Reviewed'), 'HYPHEN_MESSAGE_REVIEW_CHANGED USER SUCCESS, Yes > No', 'And one that waits again');
select pg_temp.next_step();

insert into valtrim.spconnect_subdivision_jobs (account_number, subdivision, job_id) values ('ZZ-1', 'ZZ Guessed', pg_temp.job_id());
select is(pg_temp.actions(), null, 'A Job the app guesses is not an event');
select valtrim.spconnect_builder_account_set('ZZ-1', (select builder_id from valtrim.jobs where id = pg_temp.job_id()));
select is(pg_temp.actions() || ', ' || pg_temp.change('Builder'), 'HYPHEN_ACCOUNT_LINKED USER SUCCESS, none > ZZ Hyphen Builder', 'An account with its Builder');
select pg_temp.next_step();
select valtrim.spconnect_subdivision_job_set('ZZ-1', 'ZZ Oaks', pg_temp.job_id());
select is(pg_temp.actions(), 'HYPHEN_COMMUNITY_LINKED USER SUCCESS', 'A community with its Job');
select ok((select metadata ->> 'jobCode' = 'ZZKBH-1' and summary like 'Hyphen community ZZ Oaks was linked to Job ZZKBH-1%' from events), 'It says which');
select pg_temp.next_step();

insert into valtrim.spconnect_orders (environment, order_id, status, po_number, has_original, line_count, notes, needs_review, review_reasons, message_count, rebuilt_at, job_id)
values ('UAT', 990000077, 'OPEN', 'ZZ-PO-7', true, 0, '{}', false, '{}', 1, now(), pg_temp.job_id()),
  ('UAT', 990000078, 'OPEN', 'ZZ-PO-8', true, 0, '{}', false, '{}', 1, now(), pg_temp.job_id());
select valtrim.spconnect_acknowledge('BILLING_CHANGE', array['990000077|1', '990000078|1']);
select is(pg_temp.actions() || ', ' || pg_temp.change('Marked as seen'), 'HYPHEN_MARKED_AS_SEEN USER SUCCESS, none > Order ZZ-PO-7, Order ZZ-PO-8', 'Two orders marked together are one event');
select pg_temp.next_step();
select valtrim.spconnect_acknowledge('COMMUNITY', array['ZZ-1|ZZ Pines']);
select is(pg_temp.change('Marked as seen'), 'none > ZZ Pines', 'A community set aside');
select pg_temp.next_step();
select valtrim.spconnect_acknowledge('COMMUNITY', array['ZZ-1|ZZ Pines']);
select is(pg_temp.actions(), 'HYPHEN_MARKED_AS_SEEN USER SUCCESS', 'Also the second time');
select pg_temp.next_step();
insert into valtrim.spconnect_acknowledgements (kind, key) values ('DATE', '1|2026-01-01');
select is(pg_temp.actions(), null, 'What the app sets aside by itself is not an event');
select valtrim.spconnect_extra_order_dismiss(990000077, true, 'UAT');
select valtrim.spconnect_extra_order_dismiss(990000077, true, 'UAT');
select is(pg_temp.actions(), 'HYPHEN_ORDER_DISMISSED USER SUCCESS', 'An order taken out of the Extras / COs, once');
select pg_temp.next_step();
select valtrim.spconnect_extra_order_dismiss(990000077, false, 'UAT');
select is(pg_temp.actions() || ' ' || (select entity_label from events), 'HYPHEN_ORDER_RESTORED USER SUCCESS Order ZZ-PO-7', 'And one put back');
select pg_temp.next_step();

-- KB Orders ---------------------------------------------------------------------------------------------------

update valtrim.kb_portal_divisions set builder_id = (select builder_id from valtrim.jobs where id = pg_temp.job_id()) where code = '3022';
insert into valtrim.kb_portal_communities (division, community_id, name) values ('3022', '999077', 'ZZ KB Oaks');
update valtrim.kb_portal_communities set last_read_at = now() where community_id = '999077';
insert into valtrim.kb_portal_orders (order_number, division, community_id, lot, lot_key, description, type, amount, pay_sequence, attention, attention_at)
select number, '3022', '999077', '1', '1', 'ZZ order', 'Field PO', 250, '', 'NEW', now() from unnest(array['990000071', '990000072', '990000073']) number;
update valtrim.kb_portal_orders set amount = 260 where order_number = '990000071';
select is(pg_temp.actions(), null, 'Reading KB Home is not an event');
select valtrim.set_kb_portal_community_job('3022', '999077', pg_temp.job_id());
select is(pg_temp.actions(), 'KB_COMMUNITY_LINKED USER SUCCESS', 'A community with its Job');
select pg_temp.next_step();
select valtrim.review_kb_portal_orders(array['990000071', '990000072']);
select is(pg_temp.actions() || ', ' || pg_temp.change('Reviewed'), 'KB_ORDERS_REVIEWED USER SUCCESS, none > 990000071, 990000072', 'Orders reviewed together are one event');
select is((select summary from events), '2 KB Home orders were reviewed.', 'It says how many');
select pg_temp.next_step();
select valtrim.review_kb_portal_orders(array['990000071']);
select is(pg_temp.actions(), null, 'One already reviewed is not reviewed again');

insert into valtrim.kb_portal_lot_checks (division, community_id, lot_key, status, difference, note, checked_by, money_differences)
select '3022', '999077', '1', 'DIFFERENT', -40, 'Asked KB', admin_id, '[]' from context;
select is(pg_temp.actions() || ', ' || pg_temp.change('Difference') || ', ' || pg_temp.change('Note'), 'KB_LOT_CHECKED USER SUCCESS, none > -$40.00, none > Asked KB', 'A Lot marked as checked');
select pg_temp.next_step();
update valtrim.kb_portal_lot_checks set checked_at = now() + interval '1 second' where community_id = '999077';
select is(pg_temp.actions(), null, 'Saved again with nothing new is not an event');
select valtrim.check_kb_portal_lot('3022', '999077', '1', false, null);
select is(pg_temp.actions() || ' ' || (select entity_label from events), 'KB_LOT_UNCHECKED USER SUCCESS ZZ KB Oaks · Lot 1', 'And no longer checked');
select pg_temp.next_step();

create temporary table rule as select valtrim.save_kb_portal_rule('ZZ show a note', '{"kind":"NOTE","contains":"zz-nothing","note":"ZZ"}') as id;
select is(pg_temp.actions() || ', ' || pg_temp.change('Rule'), 'KB_RULE_ADDED USER SUCCESS, none > ZZ show a note', 'A rule');
select pg_temp.next_step();
select valtrim.stop_kb_portal_rule(id) from rule;
select valtrim.stop_kb_portal_rule(id) from rule;
select is(pg_temp.actions(), 'KB_RULE_STOPPED USER SUCCESS', 'And one that is stopped, once');
select pg_temp.next_step();

update valtrim.kb_portal_settings set scheduled_reads_enabled = false, scheduled_files_enabled = false, notices_enabled = false, notice_recipients = '{}';
select pg_temp.next_step();
select valtrim.set_kb_portal_schedule(true);
select is(pg_temp.actions() || ', ' || pg_temp.change('Automatic reads'), 'KB_SETTINGS_CHANGED USER SUCCESS, Off > On', 'A switch');
select pg_temp.next_step();
select valtrim.set_kb_portal_schedule(true);
select is(pg_temp.actions(), null, 'The same switch again is not an event');
select valtrim.set_kb_portal_notices(true, array['a@example.test']);
select is(pg_temp.change('Emails') || ', ' || pg_temp.change('Email recipients'), 'Off > On, none > a@example.test', 'The emails and who gets them');
select pg_temp.next_step();
insert into valtrim.kb_portal_page_samples (division, columns, rows) values ('3022', array['ZZ A', 'ZZ B'], '[]');
insert into valtrim.kb_portal_layouts (sample_id, columns, fields, approved_by)
select sample.id, sample.columns, '{}', admin_id from valtrim.kb_portal_page_samples sample, context where sample.columns = array['ZZ A', 'ZZ B'];
select is(pg_temp.actions() || ', ' || pg_temp.change('Columns'), 'KB_LAYOUT_APPROVED USER SUCCESS, none > ZZ A, ZZ B', 'How the list is read');
select pg_temp.next_step();
insert into valtrim.kb_portal_notices (kind, recipients, counts, requested_by) select 'TEST', array['a@example.test'], '{}', admin_id from context;
select is(pg_temp.actions(), null, 'An email that starts is not an event');
update valtrim.kb_portal_notices set status = 'SENT', finished_at = now(), subject = 'ZZ KB' where status = 'SENDING' and recipients = array['a@example.test'];
select is(pg_temp.actions() || ' ' || (select entity_label from events), 'KB_NOTICE_EMAILED USER SUCCESS ZZ KB', 'One that went out is');
select pg_temp.next_step();

-- If the history fails --------------------------------------------------------------------------------------------

alter table valtrim.audit_events add constraint zz_audit_fails check (module not in ('HYPHEN', 'KB_ORDERS', 'CUSTOMER_SERVICE')) not valid;
select lives_ok($$
  do $do$ begin
    perform pg_temp.email(-2, admin_id, 'SENT', '{"resentBy": "ZZ"}') from context;
    perform valtrim.spconnect_message_review(id, true, 'Fine') from message;
    perform valtrim.spconnect_acknowledge('BILLING_CHANGE', array['990000078|2']);
    perform valtrim.review_kb_portal_orders(array['990000073']);
    perform valtrim.set_kb_portal_schedule(false);
  end $do$
$$, 'Everything is still saved when the history fails');
select ok((select reviewed_at is not null from valtrim.kb_portal_orders where order_number = '990000073'), 'It really is');
alter table valtrim.audit_events drop constraint zz_audit_fails;

select * from finish();

rollback;
