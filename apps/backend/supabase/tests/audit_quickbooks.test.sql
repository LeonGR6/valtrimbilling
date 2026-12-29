-- What happens with QuickBooks is in Activity History (20270109107000). It calls the same database
-- functions as the Edge Functions and never QuickBooks. Everything rolls back. It needs one active ADMIN.
begin;

create extension if not exists pgtap with schema extensions;

select plan(30);

create temporary table context as
select (select app_user.id from valtrim.app_users app_user
  where app_user.is_active and app_user.role = 'ADMIN' order by app_user.id limit 1) as admin_id;

create function pg_temp.sign_in(p_yes boolean) returns void language sql as $$
  select set_config('request.jwt.claims', case when p_yes
    then jsonb_build_object('sub', admin_id, 'role', 'authenticated')::text else '{}' end, true) from context
$$;
select pg_temp.sign_in(true);

-- A Builder with two Draws of 60% and 40%, 10% of Retention, and three Lots of $1,000.
insert into valtrim.builders (code, name, is_active) values ('ZZQBO', 'ZZ QuickBooks Builder', true);
select valtrim.save_builder_billing_setup((select id from valtrim.builders where code = 'ZZQBO'),
  '{"frequency": "MONTHLY", "cutoffDay": 20, "paymentTermsDays": 30, "invoiceLineFormat": "LOT_SCOPE",
    "submissionMethod": "PORTAL", "submissionDestination": "Their portal", "retentionEnabled": true, "retentionPercentage": 10}'::jsonb,
  '[{"drawNumber": 1, "percentage": 60, "eventType": "EXT"}, {"drawNumber": 2, "percentage": 40, "eventType": "DM"}]'::jsonb,
  '[]'::jsonb);
insert into valtrim.people (name, email, territory) values ('ZZ QuickBooks Supervisor', 'zzquickbooks@example.test', 'North');
insert into valtrim.person_roles (person_id, role) select id, 'SUPERVISOR' from valtrim.people where name = 'ZZ QuickBooks Supervisor';
insert into valtrim.builder_contacts (builder_id, type, name, email)
select id, 'JOBSITE_SUPERINTENDENT', 'ZZ Superintendent', 'zzquickbooks@builder.test' from valtrim.builders where code = 'ZZQBO';
insert into valtrim.jobs (builder_id, code, community, supervisor_id, superintendent_id, billing_setup_version_id)
select builder.id, 'ZZQBO-1', 'ZZ Community', person.id, contact.id, version.id
from valtrim.builders builder
join valtrim.billing_setup_versions version on version.builder_id = builder.id and version.status = 'ACTIVE'
join valtrim.builder_contacts contact on contact.builder_id = builder.id
join valtrim.people person on person.name = 'ZZ QuickBooks Supervisor'
where builder.code = 'ZZQBO';
create function pg_temp.job_id() returns bigint language sql stable as $$
  select id from valtrim.jobs where code = 'ZZQBO-1'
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
select pg_temp.job_id(), 'PRELIMINARY_NOTICE', 'zz-quickbooks/notice.pdf', 'notice.pdf', 10, admin_id, true from context;

create temporary view events as
select event.* from valtrim.audit_events event
where event.module in ('PACKAGES', 'QUICKBOOKS') and (event.metadata ->> 'jobCode' = 'ZZQBO-1'
  or event.metadata ->> 'builderCode' = 'ZZQBO' or event.entity_type = 'QUICKBOOKS_CONNECTION' and event.created_at = now());

create function pg_temp.finish_request() returns void language plpgsql as $$
begin
  set constraints all immediate;
  set constraints all deferred;
end;
$$;
create function pg_temp.next_step() returns void language sql as $$
  delete from valtrim.audit_events where id in (select id from events)
$$;
-- '11:1,12:1' are Lot 11 and Lot 12 at Draw 1.
create function pg_temp.cells(p_cells text) returns jsonb language sql stable as $$
  select jsonb_agg(jsonb_build_object('lot_id', lot.id, 'draw_number', split_part(cell, ':', 2)::integer))
  from unnest(string_to_array(p_cells, ',')) cell
  join valtrim.lots lot on lot.job_id = pg_temp.job_id() and lot.lot_number = split_part(cell, ':', 1)
$$;
create temporary table packages (name text primary key, id bigint);
create function pg_temp.package_id(p_name text) returns bigint language sql stable as $$
  select id from packages where name = p_name
$$;
create function pg_temp.number_of(p_name text) returns text language sql stable as $$
  select package_number::text from valtrim.draw_packages where id = pg_temp.package_id(p_name)
$$;
select pg_temp.finish_request();

-- What the history shows of the last action: who, which action, its result and its changes.
create function pg_temp.only_event() returns text language sql stable as $$
  select string_agg(action || ' ' || actor_type || ' ' || result, ', ' order by action) from events
$$;
create function pg_temp.new_package(p_name text, p_cells text) returns void language sql as $$
  insert into packages select p_name, valtrim.create_draw_package_with_price_differences(pg_temp.job_id(), pg_temp.cells(p_cells))
$$;
select pg_temp.new_package('A', '11:1,12:1');
select pg_temp.new_package('B', '13:1');
select pg_temp.finish_request();
select pg_temp.next_step();
-- From here on, as the QuickBooks functions write: with the service account.
select pg_temp.sign_in(false);

-- The invoice is created -------------------------------------------------------------------------

select ok((select (valtrim.claim_quickbooks_invoice_sync(pg_temp.package_id('A'), admin_id, 'production', 'realm', 'ZZ-1') ->> 'claimed')::boolean
  from context), 'The invoice can be sent');
select pg_temp.finish_request();
select is((select count(*) from events), 0::bigint, 'An attempt that starts is not an event');
select valtrim.fail_quickbooks_invoice_sync(pg_temp.package_id('A'), 'The Customer is inactive', false);
select pg_temp.finish_request();
select is(pg_temp.only_event(), 'INVOICE_FAILED USER FAILED', 'An invoice QuickBooks refuses is a failed event of the person who sent it');
select is((select changes from events), '[
  {"label": "QuickBooks invoice", "change": "ADDED", "field": "Error", "before": null, "after": "The Customer is inactive"}
]'::jsonb, 'It says why');
select pg_temp.next_step();

select valtrim.claim_quickbooks_invoice_sync(pg_temp.package_id('A'), admin_id, 'production', 'realm', 'ZZ-1') from context;
select valtrim.complete_quickbooks_invoice_sync(pg_temp.package_id('A'), 'q1', 'ZZ-1', '0', 1075.00, '{"secret": "payload"}', 'Rounding', -5.00, null);
select pg_temp.finish_request();
select is(pg_temp.only_event(), 'INVOICE_CREATED USER SUCCESS', 'A created invoice is one event, also with an additional line');
select is((select changes from events), '[
  {"label": "QuickBooks invoice", "change": "ADDED", "field": "Invoice number", "before": null, "after": "ZZ-1"},
  {"label": "QuickBooks invoice", "change": "ADDED", "field": "Total", "before": null, "after": 1075.00},
  {"label": "QuickBooks invoice", "change": "ADDED", "field": "Additional line", "before": null, "after": "Rounding"},
  {"label": "QuickBooks invoice", "change": "ADDED", "field": "Additional line amount", "before": null, "after": -5.00}
]'::jsonb, 'It has the number, the total and the line');
select ok((select actor_user_id = (select admin_id from context) and entity_label = pg_temp.number_of('A')
  and metadata ->> 'invoiceNumber' = 'ZZ-1' and metadata ->> 'quickbooksCompany' = 'Production'
  and summary = format('Invoice ZZ-1 was created in QuickBooks for Package %s of Job ZZQBO-1.', pg_temp.number_of('A'))
  and to_jsonb(events)::text not like '%payload%' from events), 'It names the person and the invoice, never what was sent');
select pg_temp.next_step();

-- Payments: QuickBooks tells, nobody signed in ------------------------------------------------------

select valtrim.apply_quickbooks_invoice_states(jsonb_build_array(jsonb_build_object(
  'package_id', pg_temp.package_id('A'), 'state', 'OPEN', 'total', 1075, 'balance', 1075)));
select pg_temp.finish_request();
select is(pg_temp.only_event(), 'INVOICE_STATE_CHANGED SYSTEM SUCCESS', 'The first reading moves the Package, so it is an event of the system');
select ok((select changes @> '[{"field": "Status", "before": "Draft", "after": "Awaiting payment"}]' from events), 'It shows the new status of the Package');
select pg_temp.next_step();

select valtrim.apply_quickbooks_invoice_state(pg_temp.package_id('A'), 'OPEN', 1075, 1075, null, false, '{}', now());
select pg_temp.finish_request();
select is((select count(*) from events), 0::bigint, 'Reading the same again is not an event');

select valtrim.apply_quickbooks_invoice_state(pg_temp.package_id('A'), 'PARTIALLY_PAID', 1075, 500, null, false, '{}', now());
select pg_temp.finish_request();
select is((select changes from events), '[
  {"label": "QuickBooks invoice", "change": "UPDATED", "field": "Payment status", "before": "Open", "after": "Partially paid"},
  {"label": "QuickBooks invoice", "change": "UPDATED", "field": "Balance", "before": 1075.00, "after": 500.00}
]'::jsonb, 'A part paid shows the balance before and after');
select pg_temp.next_step();

select valtrim.apply_quickbooks_invoice_state(pg_temp.package_id('A'), 'PAID', 1075, 0, null, false, '{}', now());
select pg_temp.finish_request();
select is(pg_temp.only_event(), 'INVOICE_PAID SYSTEM SUCCESS', 'A paid invoice is its own action');
select ok((select changes @> '[{"field": "Status", "before": "Awaiting payment", "after": "Paid / Closed"}]' from events), 'It shows the Package closed');
select pg_temp.next_step();
select valtrim.apply_quickbooks_invoice_state(pg_temp.package_id('A'), 'OPEN', 1075, 1075, null, false, '{}', now());
select pg_temp.finish_request();
select pg_temp.next_step();

-- Edited after it was invoiced --------------------------------------------------------------------

create function pg_temp.edit(p_cells text, p_dry_run boolean) returns void language sql as $$
  select valtrim.edit_invoiced_draw_package(p_actor_id => admin_id, p_package_id => pg_temp.package_id('A'),
    p_selections => pg_temp.cells(p_cells), p_hardware_selections => '[]', p_released_options => '[]',
    p_reason => 'Lot 12 is not ready', p_notes => null, p_dry_run => p_dry_run) from context
$$;
select pg_temp.edit('11:1', true);
select pg_temp.finish_request();
select is((select count(*) from events), 0::bigint, 'The preview of an edit is not an event');
select pg_temp.edit('11:1', false);
select pg_temp.finish_request();
select is(pg_temp.only_event(), 'PACKAGE_EDITED USER SUCCESS', 'The edit is one event of the person who made it');
select is((select changes from events), '[
  {"label": "Package", "change": "UPDATED", "field": "Gross amount", "before": 1200.00, "after": 600.00},
  {"label": "Package", "change": "UPDATED", "field": "Net amount", "before": 1080.00, "after": 540.00},
  {"label": "Phase 1 · Lot 12", "change": "DELETED", "field": "Draw 1", "before": "Included", "after": null}
]'::jsonb, 'It shows the amounts and the Lot that left');
select pg_temp.next_step();

select valtrim.fail_quickbooks_invoice_update(pg_temp.package_id('A'), 'QuickBooks did not answer', true);
select pg_temp.finish_request();
select is(pg_temp.only_event(), 'INVOICE_UPDATE_FAILED SYSTEM FAILED', 'A change QuickBooks did not take is a failed event');
select pg_temp.next_step();
select valtrim.complete_quickbooks_invoice_update(pg_temp.package_id('A'), '1', 535.00, '{}');
select pg_temp.finish_request();
select ok((select action = 'INVOICE_UPDATED'
  and changes = '[{"label": "QuickBooks invoice", "change": "UPDATED", "field": "Total", "before": 1075.00, "after": 535.00}]' from events),
  'The invoice updated in QuickBooks shows both totals');
select pg_temp.next_step();

select valtrim.set_invoice_difference(admin_id, pg_temp.package_id('A'), null, null, null, false) from context;
select pg_temp.finish_request();
select ok((select action = 'INVOICE_DIFFERENCE_CHANGED' and actor_user_id = (select admin_id from context) and changes = '[
  {"label": "QuickBooks invoice", "change": "DELETED", "field": "Additional line", "before": "Rounding", "after": null},
  {"label": "QuickBooks invoice", "change": "DELETED", "field": "Additional line amount", "before": -5.00, "after": null}
]' from events), 'Taking the additional line off is an event of the person');
select valtrim.complete_quickbooks_invoice_update(pg_temp.package_id('A'), '2', 540.00, '{}');
select pg_temp.finish_request();
select pg_temp.next_step();

-- Voided, and ready for another ----------------------------------------------------------------------

select valtrim.void_quickbooks_invoice_sync(pg_temp.package_id('A'), admin_id) from context;
select pg_temp.finish_request();
select ok((select action = 'INVOICE_VOIDED' and actor_user_id = (select admin_id from context)
  and changes @> '[{"field": "Invoice status", "before": "Created", "after": "Voided"}]'
  and changes @> '[{"field": "Status", "before": "Awaiting payment", "after": "Draft"}]' from events),
  'A voided invoice is one event, with the Package back in Draft');
select pg_temp.next_step();
select valtrim.detach_voided_quickbooks_invoice(pg_temp.package_id('A'), admin_id) from context;
select pg_temp.finish_request();
select ok((select action = 'INVOICE_CLEARED' and actor_user_id = (select admin_id from context)
  and changes @> '[{"field": "Invoice number", "before": "ZZ-1", "after": null}]' from events),
  'Taking the voided invoice off is an event with its number');
select pg_temp.next_step();

-- The setup ----------------------------------------------------------------------------------------

insert into valtrim.builder_quickbooks_customers (builder_id, environment, customer_id, display_name, created_by)
select id, 'production', '1', 'Customer one', admin_id from valtrim.builders, context where code = 'ZZQBO';
update valtrim.builder_quickbooks_customers set display_name = 'Customer 1' where display_name = 'Customer one';
select ok((select action = 'QUICKBOOKS_CUSTOMER_LINKED' and entity_type = 'BUILDER' and actor_user_id = (select admin_id from context)
  and changes -> 0 ->> 'after' = 'Customer one' from events), 'Linking a Builder is one event; a new name of the same Customer is not');
select pg_temp.next_step();
select valtrim.unlink_builder_quickbooks_customer(admin_id, id, 'production') from valtrim.builders, context where code = 'ZZQBO';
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

-- If the history fails ------------------------------------------------------------------------------

alter table valtrim.audit_events add constraint zz_audit_fails check (module not in ('PACKAGES', 'QUICKBOOKS')) not valid;
select throws_ok($$
  insert into valtrim.quickbooks_environment_log (environment, previous_environment, changed_by) select 'sandbox', 'production', admin_id from context
$$, '23514', null, 'What a signed-in person changes is not saved without its history');
select pg_temp.sign_in(false);
select lives_ok($$
  do $do$ begin
    perform valtrim.claim_quickbooks_invoice_sync(pg_temp.package_id('B'), (select admin_id from context), 'production', 'realm', 'ZZ-2');
    perform valtrim.complete_quickbooks_invoice_sync(pg_temp.package_id('B'), 'q2', 'ZZ-2', '0', 540.00, '{}', null, null, null);
    set constraints all immediate;
  end $do$
$$, 'An invoice that already exists in QuickBooks is saved even if its history fails');
select is((select quickbooks_status::text || ' ' || quickbooks_reference from valtrim.draw_packages where id = pg_temp.package_id('B')),
  'CREATED ZZ-2', 'The Package shows its invoice');
select is((select count(*) from private.audit_pending_packages), 0::bigint, 'No note stays behind');
alter table valtrim.audit_events drop constraint zz_audit_fails;

select ok(not has_function_privilege('authenticated', 'valtrim.unlink_builder_quickbooks_customer(uuid,bigint,text)', 'execute')
  and has_function_privilege('service_role', 'valtrim.unlink_builder_quickbooks_customer(uuid,bigint,text)', 'execute')
  and not has_function_privilege('authenticated', 'private.record_package_audit(private.audit_pending_packages)', 'execute'),
  'Users cannot name another person or write events themselves');

select * from finish();

rollback;
