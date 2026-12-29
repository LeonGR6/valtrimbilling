-- Two actions of Activity History that go through long functions (20270109104000): changing the
-- Builder Setup of a Job, and applying a price list. Everything rolls back. It needs one active ADMIN.
begin;

create extension if not exists pgtap with schema extensions;

select plan(8);

create temporary table context as
select (select app_user.id from valtrim.app_users app_user
  where app_user.is_active and app_user.role = 'ADMIN' order by app_user.id limit 1) as admin_id;
select set_config('request.jwt.claims',
  jsonb_build_object('sub', admin_id, 'role', 'authenticated')::text, true) from context;

create function pg_temp.save_setup(p_terms integer) returns bigint language sql as $$
  select valtrim.save_builder_billing_setup((select id from valtrim.builders where code = 'ZZAUD'),
    jsonb_build_object('frequency', 'MONTHLY', 'cutoffDay', 20, 'paymentTermsDays', p_terms, 'invoiceLineFormat', 'LOT_SCOPE',
      'submissionMethod', 'PORTAL', 'submissionDestination', 'Their portal'),
    '[{"drawNumber": 1, "percentage": 100, "eventType": "EXT"}]'::jsonb, '[]'::jsonb)
$$;

insert into valtrim.builders (code, name, is_active) values ('ZZAUD', 'ZZ Audit Builder', true);
select pg_temp.save_setup(30);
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

create temporary view events as
select event.* from valtrim.audit_events event
where event.entity_type = 'JOB' and event.entity_id = pg_temp.job_id()::text;
create function pg_temp.finish_request() returns void language plpgsql as $$
begin
  set constraints all immediate;
  set constraints all deferred;
end;
$$;
create function pg_temp.next_step() returns void language sql as $$
  delete from valtrim.audit_events where entity_type = 'JOB' and entity_id = pg_temp.job_id()::text
$$;

-- The Builder Setup of a Job --------------------------------------------------------------------

select pg_temp.save_setup(45);
select pg_temp.finish_request();
select pg_temp.next_step();
select lives_ok($$
  select valtrim.change_job_billing_setup(pg_temp.job_id(), (
    select version.id from valtrim.billing_setup_versions version join valtrim.builders builder on builder.id = version.builder_id
    where builder.code = 'ZZAUD' and version.status = 'ACTIVE'), 'New contract')
$$, 'A Job can take the new version of the Builder Setup');
select pg_temp.finish_request();
select is((select array_agg(action::text) from events), array['JOB_BILLING_SETUP_CHANGED'], 'It is one event of its own');
select ok((select previous_values = '{"billing_setup_version": "Version 1"}' and new_values = '{"billing_setup_version": "Version 2"}'
  from events), 'It shows the versions by number, not by id');
select is((select metadata ->> 'reason' from events), 'New contract', 'It has the reason that was given');
select pg_temp.next_step();

-- A price list ----------------------------------------------------------------------------------

insert into valtrim.plans (job_id, code, name) values (pg_temp.job_id(), 'P1', 'Plan one');
insert into valtrim.plan_prices (plan_id, base_price, effective_from)
select id, 1000, current_date from valtrim.plans where job_id = pg_temp.job_id();
select pg_temp.finish_request();
select pg_temp.next_step();

insert into valtrim.price_list_imports (job_id, status, method, files, result, created_by)
select pg_temp.job_id(), 'needs_review', 'code', '[]', '{"rows": [
  {"kind": "plan", "plan": "P1", "price": "1250.00"},
  {"kind": "plan", "plan": "P2", "plan_name": "Plan two", "price": "2000.00"},
  {"kind": "option", "plan": "P1", "option": "10", "description": "Crown", "price": "80.50"}
]}', admin_id from context;
select valtrim.apply_price_list_import((select id from valtrim.price_list_imports where job_id = pg_temp.job_id()), '{}', false);
select pg_temp.finish_request();
select is((select array_agg(action::text order by action) from events), array['PLANS_OPTIONS_ADDED', 'PRICES_CHANGED'],
  'Applying a price list is one event for what it added and one for its prices');
select ok((select summary like '3 prices were changed from a price list in Job ZZAUD-1%' from events where action = 'PRICES_CHANGED'),
  'It says the prices came from a price list');
select ok((select changes @> '[
  {"label": "Plan P1", "field": "Plan price", "change": "UPDATED", "before": 1000.00, "after": 1250.00},
  {"label": "Plan P2", "field": "Plan price", "change": "ADDED", "before": null, "after": 2000.00},
  {"label": "Plan P1 · Option 10", "field": "Option price", "change": "ADDED", "before": null, "after": 80.50}
]' from events where action = 'PRICES_CHANGED'), 'It lists each price before and after');
select ok((select bool_and(actor_user_id = (select admin_id from context)) from events), 'Both name the person');

select * from finish();

rollback;
