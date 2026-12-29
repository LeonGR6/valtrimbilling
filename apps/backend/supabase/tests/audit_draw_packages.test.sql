-- The Packages of Draw & Invoice are in Activity History, one event for each action
-- (20270109106000). Everything rolls back. It needs one active ADMIN.
begin;

create extension if not exists pgtap with schema extensions;

select plan(28);

create temporary table context as
select (select app_user.id from valtrim.app_users app_user
  where app_user.is_active and app_user.role = 'ADMIN' order by app_user.id limit 1) as admin_id;

create function pg_temp.sign_in(p_yes boolean) returns void language sql as $$
  select set_config('request.jwt.claims', case when p_yes
    then jsonb_build_object('sub', admin_id, 'role', 'authenticated')::text else '{}' end, true) from context
$$;
select pg_temp.sign_in(true);

-- A Builder with two Draws of 60% and 40%, 10% of Retention, and three Lots of $1,000.
insert into valtrim.builders (code, name, is_active) values ('ZZAUD', 'ZZ Audit Builder', true);
select valtrim.save_builder_billing_setup((select id from valtrim.builders where code = 'ZZAUD'),
  '{"frequency": "MONTHLY", "cutoffDay": 20, "paymentTermsDays": 30, "invoiceLineFormat": "LOT_SCOPE",
    "submissionMethod": "PORTAL", "submissionDestination": "Their portal", "retentionEnabled": true, "retentionPercentage": 10}'::jsonb,
  '[{"drawNumber": 1, "percentage": 60, "eventType": "EXT"}, {"drawNumber": 2, "percentage": 40, "eventType": "DM"}]'::jsonb,
  '[]'::jsonb);
insert into valtrim.people (name, email, territory) values ('ZZ Audit Supervisor', 'zzaudit@example.test', 'North');
insert into valtrim.person_roles (person_id, role) select id, 'SUPERVISOR' from valtrim.people where name = 'ZZ Audit Supervisor';
insert into valtrim.builder_contacts (builder_id, type, name, email)
select id, 'JOBSITE_SUPERINTENDENT', 'ZZ Superintendent', 'zzaudit@builder.test' from valtrim.builders where code = 'ZZAUD';
insert into valtrim.jobs (builder_id, code, community, supervisor_id, superintendent_id, billing_setup_version_id)
select builder.id, 'ZZAUD-1', 'ZZ Community', person.id, contact.id, version.id
from valtrim.builders builder
join valtrim.billing_setup_versions version on version.builder_id = builder.id and version.status = 'ACTIVE'
join valtrim.builder_contacts contact on contact.builder_id = builder.id
join valtrim.people person on person.name = 'ZZ Audit Supervisor'
where builder.code = 'ZZAUD';
create function pg_temp.job_id() returns bigint language sql stable as $$
  select id from valtrim.jobs where code = 'ZZAUD-1'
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
select pg_temp.job_id(), 'PRELIMINARY_NOTICE', 'zz-audit/notice.pdf', 'notice.pdf', 10, admin_id, true from context;

create temporary view events as
select event.* from valtrim.audit_events event
where event.module = 'PACKAGES' and event.metadata ->> 'jobCode' = 'ZZAUD-1';

create function pg_temp.finish_request() returns void language plpgsql as $$
begin
  set constraints all immediate;
  set constraints all deferred;
end;
$$;
create function pg_temp.next_step() returns void language sql as $$
  delete from valtrim.audit_events where module = 'PACKAGES' and metadata ->> 'jobCode' = 'ZZAUD-1'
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

-- Created ---------------------------------------------------------------------------------------

select lives_ok($$
  insert into packages select 'A', valtrim.create_draw_package_with_price_differences(pg_temp.job_id(), pg_temp.cells('11:1,12:1'))
$$, 'A Package can be created');
select is((select count(*) from events), 0::bigint, 'Nothing is written before the transaction ends');
select pg_temp.finish_request();
select is((select array_agg(action::text) from events), array['PACKAGE_CREATED'], 'A new Package is one event');
select is((select changes from events), '[
  {"label": "Package", "change": "ADDED", "field": "Gross amount", "before": null, "after": 1200.00},
  {"label": "Package", "change": "ADDED", "field": "Net amount", "before": null, "after": 1080.00},
  {"label": "Package", "change": "ADDED", "field": "Status", "before": null, "after": "Draft"},
  {"label": "Phase 1 · Lot 11", "change": "ADDED", "field": "Draw 1", "before": null, "after": 540.00},
  {"label": "Phase 1 · Lot 12", "change": "ADDED", "field": "Draw 1", "before": null, "after": 540.00}
]'::jsonb, 'It lists the amounts and each Lot');
select ok((select actor_type = 'USER' and actor_user_id = (select admin_id from context)
  and entity_label = pg_temp.number_of('A') and metadata ->> 'builderName' = 'ZZ Audit Builder' from events),
  'It names the person, the Package and the Builder');
select is((select count(*) from private.audit_pending_packages), 0::bigint, 'No note stays behind');
select pg_temp.next_step();

-- Edited ----------------------------------------------------------------------------------------

select valtrim.edit_draw_invoice_package(pg_temp.package_id('A'), pg_temp.cells('11:1,13:1,13:2'), 'Wrong Lot', 'A private note');
select pg_temp.finish_request();
select is((select array_agg(action::text) from events), array['PACKAGE_EDITED'], 'An edit is one event');
select is((select changes from events), '[
  {"label": "Package", "change": "UPDATED", "field": "Gross amount", "before": 1200.00, "after": 1600.00},
  {"label": "Package", "change": "UPDATED", "field": "Net amount", "before": 1080.00, "after": 1440.00},
  {"label": "Phase 1 · Lot 12", "change": "DELETED", "field": "Draw 1", "before": "Included", "after": null},
  {"label": "Phase 1 · Lot 13", "change": "ADDED", "field": "Draw 1", "before": null, "after": 540.00},
  {"label": "Phase 1 · Lot 13", "change": "ADDED", "field": "Draw 2", "before": null, "after": 360.00}
]'::jsonb, 'It shows the amounts before and after, and the Lots added and removed');
select ok((select metadata ->> 'reason' = 'Wrong Lot' and metadata -> 'notesChanged' = 'true'
  and to_jsonb(events)::text not like '%private note%' from events), 'It has the reason, and never the text of the notes');
select pg_temp.next_step();

-- Status ----------------------------------------------------------------------------------------

select valtrim.mark_package_submitted(pg_temp.package_id('A'));
select pg_temp.finish_request();
select is((select changes from events), '[
  {"label": "Package", "change": "UPDATED", "field": "Status", "before": "Draft", "after": "Awaiting payment"}
]'::jsonb, 'Marking it as submitted shows the status before and after');
select is((select array_agg(action::text) from events), array['PACKAGE_STATUS_CHANGED'], 'A new status is one event');
select pg_temp.next_step();

select valtrim.set_draw_package_workflow_status(pg_temp.package_id('A'), 'AWAITING_PAYMENT');
select pg_temp.finish_request();
select is((select count(*) from events), 0::bigint, 'Choosing the status it already has is not an event');
select valtrim.set_draw_package_workflow_status(pg_temp.package_id('A'), 'DRAFT');
select pg_temp.finish_request();
select pg_temp.next_step();

-- Documents -------------------------------------------------------------------------------------

insert into valtrim.stored_files (bucket_id, object_path, original_filename)
values ('package-documents', 'zz/1.pdf', 'Release 1.pdf'), ('package-documents', 'zz/2.pdf', 'Release 2.pdf');
insert into valtrim.package_documents (package_id, document_type, label, is_required, status, file_id, completed_at)
select pg_temp.package_id('A'), 'RELEASE', 'Conditional Release', false, 'COMPLETE', id, now()
from valtrim.stored_files where object_path = 'zz/1.pdf';
select pg_temp.finish_request();
select ok((select action = 'PACKAGE_DOCUMENT_SAVED' and changes = '[
  {"label": "Conditional Release", "change": "ADDED", "field": "Release", "before": null, "after": "Release 1.pdf"}
]' from events), 'A saved Release is an event with its file');
select pg_temp.next_step();

update valtrim.package_documents set file_id = (select id from valtrim.stored_files where object_path = 'zz/2.pdf')
where package_id = pg_temp.package_id('A') and label = 'Conditional Release';
select pg_temp.finish_request();
select is((select action::text from events), 'PACKAGE_DOCUMENT_REPLACED', 'A new file in its place is another event');
select pg_temp.next_step();

delete from valtrim.package_documents where package_id = pg_temp.package_id('A') and label = 'Conditional Release';
select pg_temp.finish_request();
select ok((select action = 'PACKAGE_DOCUMENT_REMOVED' and changes -> 0 -> 'after' = 'null' from events),
  'Removing it is an event');
select pg_temp.next_step();

-- Lots moved to another Package --------------------------------------------------------------------

insert into packages select 'B', valtrim.create_draw_package_with_price_differences(pg_temp.job_id(), pg_temp.cells('12:1'));
select pg_temp.finish_request();
select pg_temp.next_step();
select valtrim.transfer_draw_package_cells(pg_temp.package_id('B'), pg_temp.package_id('A'), pg_temp.cells('11:1'), 'Bill together');
select pg_temp.finish_request();
select is((select array_agg(entity_label || ' ' || action order by entity_label) from events),
  array[pg_temp.number_of('A') || ' PACKAGE_LOTS_MOVED', pg_temp.number_of('B') || ' PACKAGE_LOTS_MOVED'],
  'Moving a Lot is one event in each Package');
select ok((select bool_and(changes @> jsonb_build_array(jsonb_build_object('label', 'Phase 1 · Lot 11', 'field', 'Draw 1',
  'before', pg_temp.number_of('A'), 'after', pg_temp.number_of('B')))) from events), 'Both say where the Lot was and where it is');
select ok((select changes @> '[{"field": "Net amount", "before": 540.00, "after": 1080.00}]'
  and summary like 'Lots were moved to %' from events where entity_label = pg_temp.number_of('B')),
  'The one that receives it shows its new amount');
select pg_temp.next_step();

select valtrim.transfer_draw_package_cells(pg_temp.package_id('B'), pg_temp.package_id('A'), pg_temp.cells('13:1,13:2'), 'Bill together');
select pg_temp.finish_request();
select ok((select action = 'PACKAGE_CANCELLED' and summary like '%all its Lots were moved to ' || pg_temp.number_of('B') || '.'
  from events where entity_label = pg_temp.number_of('A')), 'A Package left without Lots is cancelled, and it says why');
select pg_temp.next_step();

-- Cancelled --------------------------------------------------------------------------------------

select valtrim.cancel_draw_invoice_package(pg_temp.package_id('B'), 'Not needed');
select pg_temp.finish_request();
select ok((select action = 'PACKAGE_CANCELLED' and metadata ->> 'reason' = 'Not needed'
  and changes @> '[{"field": "Status", "before": "Draft", "after": "Cancelled"}]'
  and changes @> '[{"label": "Phase 1 · Lot 12", "before": "Included", "after": null}]' from events),
  'A cancelled Package has its reason and the Lots it had');
select pg_temp.next_step();

-- Emailed: the function writes with the service account --------------------------------------------

select pg_temp.sign_in(false);
insert into valtrim.package_submissions (package_id, method, destination, subject, file_name, sent_by)
select pg_temp.package_id('B'), 'EMAIL', 'billing@builder.test', 'The Package', 'package.pdf', admin_id from context;
select ok((select action = 'PACKAGE_EMAILED' and actor_user_id = (select admin_id from context)
  and changes @> '[{"field": "Sent to", "after": "billing@builder.test"}]' from events),
  'An emailed Package names the person who sent it and who received it');
select pg_temp.next_step();

-- The history failing must not lose the record of an email that is already out.
alter table valtrim.audit_events add constraint zz_audit_fails check (module <> 'PACKAGES') not valid;
select lives_ok($$
  insert into valtrim.package_submissions (package_id, method, destination, subject, file_name)
  values (pg_temp.package_id('B'), 'EMAIL', 'billing@builder.test', 'Second email', 'package.pdf')
$$, 'If the history fails, the record of the email is still saved');
select pg_temp.sign_in(true);
select throws_ok($$
  do $do$ begin
    perform valtrim.create_draw_package_with_price_differences(pg_temp.job_id(), pg_temp.cells('11:2'));
    set constraints all immediate;
  end $do$
$$, '23514', null, 'If the history fails, a new Package is not saved');
alter table valtrim.audit_events drop constraint zz_audit_fails;
select pg_temp.finish_request();

-- Without a signed-in person ----------------------------------------------------------------------------

insert into packages select 'C', valtrim.create_draw_package_with_price_differences(pg_temp.job_id(), pg_temp.cells('12:2'));
select pg_temp.finish_request();
select pg_temp.next_step();
select pg_temp.sign_in(false);
update valtrim.draw_packages set workflow_status = 'AWAITING_PAYMENT' where id = pg_temp.package_id('C');
select pg_temp.finish_request();
select ok((select action = 'PACKAGE_STATUS_CHANGED' and actor_type = 'SYSTEM' from events),
  'A change without a signed-in person is an event of the system');
select pg_temp.next_step();

-- Current prices given to a Lot of a draft Package ---------------------------------------------------

update valtrim.draw_packages set workflow_status = 'DRAFT' where id = pg_temp.package_id('C');
select pg_temp.finish_request();
select pg_temp.next_step();
select pg_temp.sign_in(true);
update valtrim.plan_prices set effective_to = current_date - 1
where plan_id = (select id from valtrim.plans where job_id = pg_temp.job_id());
insert into valtrim.plan_prices (plan_id, base_price, effective_from)
select id, 2000, current_date from valtrim.plans where job_id = pg_temp.job_id();
select valtrim.apply_phase_price_changes(pg_temp.job_id(),
  array(select id from valtrim.lots where job_id = pg_temp.job_id() and lot_number = '12'), '[]'::jsonb, 'New price');
select pg_temp.finish_request();
select is((select array_agg(action::text) from events), array['PACKAGE_PRICES_UPDATED'], 'Calculating a Package again is one event');
select ok((select metadata ->> 'reason' = 'New price'
  and changes @> '[{"field": "Net amount", "before": 360.00, "after": 720.00}]' from events),
  'It has the reason and the amounts before and after');
select pg_temp.next_step();

select ok(not has_function_privilege('authenticated', 'private.note_package_audit(private.audit_pending_packages)', 'execute')
  and not has_function_privilege('authenticated', 'private.add_package_audit_event(bigint,uuid,text,text,jsonb,jsonb,text)', 'execute'),
  'Users cannot write events themselves');
select ok(not has_table_privilege('authenticated', 'private.audit_pending_packages', 'select'), 'Users cannot read the notes');

select * from finish();

rollback;
