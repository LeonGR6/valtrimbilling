-- Jobs, Plans & Options and prices are in Activity History, one event for each action
-- (20270109104000). Everything rolls back. It needs one active Job and one active ADMIN.
begin;

create extension if not exists pgtap with schema extensions;

select plan(27);

create temporary table context as
select
  (select job.id from valtrim.jobs job where job.is_active order by job.id limit 1) as job_id,
  (select app_user.id from valtrim.app_users app_user
    where app_user.is_active and app_user.role = 'ADMIN' order by app_user.id limit 1) as admin_id;

select set_config('request.jwt.claims',
  jsonb_build_object('sub', admin_id, 'role', 'authenticated')::text, true) from context;

-- Each step ends like its own request: the events are written, then read and removed.
create temporary view events as
select event.* from valtrim.audit_events event
where event.created_at = now() and event.module in ('JOBS', 'PLANS', 'PRICING');

create function pg_temp.finish_request() returns void language plpgsql as $$
begin
  set constraints all immediate;
  set constraints all deferred;
end;
$$;

create function pg_temp.next_step() returns void language sql as $$
  delete from valtrim.audit_events where created_at = now()
$$;

create function pg_temp.plan_id(p_code text) returns bigint language sql stable as $$
  select plan.id from valtrim.plans plan, context where plan.job_id = context.job_id and plan.code = p_code
$$;

-- Plans & Options --------------------------------------------------------------------------------

select lives_ok($$
  select valtrim.apply_plan_option_changes((select job_id from context), '{"new_plans": [
    {"code": "ZZ1", "name": "First", "options": [{"code": "10", "description": "Crown"}, {"code": "20", "description": "Shelves"}]},
    {"code": "ZZ2", "name": "Second"}
  ]}')
$$, 'Plans and Options can be added');
select is((select count(*) from events), 0::bigint, 'Nothing is written before the transaction ends');
select pg_temp.finish_request();
select is((select count(*) from events), 1::bigint, 'Adding two Plans and two Options is one event');
select ok((select action = 'PLANS_OPTIONS_ADDED' and summary like '2 Plans added, 2 Options added in Job %' from events),
  'The event says how many were added');
select is((select changes -> 1 from events),
  '{"label": "Plan ZZ1 · Option 10", "change": "ADDED", "field": "Description", "before": null, "after": "Crown"}'::jsonb,
  'Each added record is in the list');
select ok((select actor_type = 'USER' and actor_user_id = (select admin_id from context) from events),
  'The event names the person');
select is((select count(*) from private.audit_pending_changes), 0::bigint, 'No note stays behind');
select pg_temp.next_step();

-- Swapping two codes goes through temporary codes, which nobody chose.
select valtrim.apply_plan_option_changes((select job_id from context), jsonb_build_object('plan_updates', jsonb_build_array(
  jsonb_build_object('id', pg_temp.plan_id('ZZ1'), 'code', 'ZZ2', 'name', 'First'),
  jsonb_build_object('id', pg_temp.plan_id('ZZ2'), 'code', 'ZZ1', 'name', 'Second'))));
select pg_temp.finish_request();
select is((select changes from events), '[
  {"label": "Plan ZZ1", "change": "UPDATED", "field": "Code", "before": "ZZ1", "after": "ZZ2"},
  {"label": "Plan ZZ2", "change": "UPDATED", "field": "Code", "before": "ZZ2", "after": "ZZ1"}
]'::jsonb, 'Swapping codes shows only the codes before and after');
select pg_temp.next_step();

select valtrim.reorder_job_plans(context.job_id, (
  select array_agg(plan.id order by plan.display_order desc) from valtrim.plans plan
  where plan.job_id = context.job_id and plan.is_active)) from context;
select pg_temp.finish_request();
select is((select array_agg(action) from events)::text[], array['PLANS_REORDERED'], 'A new order is its own event');
select ok((select previous_values -> 'plan_order' <> new_values -> 'plan_order' from events),
  'It keeps both orders');
select pg_temp.next_step();

-- Prices ----------------------------------------------------------------------------------------

select valtrim.set_job_prices((select job_id from context),
  jsonb_build_array(jsonb_build_object('plan_id', pg_temp.plan_id('ZZ2'), 'base_price', 1000.50, 'hardware_price', null)),
  (select jsonb_agg(jsonb_build_object('option_id', option.id, 'price', 25)) from valtrim.plan_options option
    where option.plan_id = pg_temp.plan_id('ZZ2')));
select pg_temp.finish_request();
select ok((select count(*) = 1 and min(action) = 'PRICES_CHANGED' and min(summary) like '3 prices were changed in Job %' from events),
  'Saving three prices is one event');
select pg_temp.next_step();

-- A price of another day is closed and a new one opened.
update valtrim.plan_prices set effective_from = current_date - 10 where plan_id = pg_temp.plan_id('ZZ2');
select pg_temp.finish_request();
select is((select count(*) from events), 0::bigint, 'Dates alone are not a price change');
select valtrim.set_plan_price(pg_temp.plan_id('ZZ2'), 1200, 80);
select pg_temp.finish_request();
select is((select changes from events), '[
  {"label": "Plan ZZ2", "change": "UPDATED", "field": "Plan price", "before": 1000.50, "after": 1200},
  {"label": "Plan ZZ2", "change": "ADDED", "field": "Hardware price", "before": null, "after": 80}
]'::jsonb, 'Replacing a price shows the previous amount and the new one');
select pg_temp.next_step();

select valtrim.set_plan_price(pg_temp.plan_id('ZZ2'), 1200, 80);
select pg_temp.finish_request();
select is((select count(*) from events), 0::bigint, 'Saving the same price is not a change');

select valtrim.set_option_price((select min(option.id) from valtrim.plan_options option
  where option.plan_id = pg_temp.plan_id('ZZ2')), 0, true);
select pg_temp.finish_request();
select is((select changes -> 0 ->> 'after' from events), 'NA', 'NA is not shown as a price of zero');
select pg_temp.next_step();

insert into valtrim.phase_price_recalculations (job_id, reason, lot_count, option_count, created_by)
select job_id, 'New contract', 3, 0, admin_id from context;
select pg_temp.finish_request();
select ok((select action = 'PHASE_PRICES_UPDATED' and summary like 'Current prices were given to 3 Lots of Job %'
  and metadata ->> 'reason' = 'New contract' from events), 'Giving current prices to Lots keeps its reason');
select pg_temp.next_step();

-- Deleting --------------------------------------------------------------------------------------

select valtrim.deactivate_job_plan(pg_temp.plan_id('ZZ2'));
select pg_temp.finish_request();
select ok((select action = 'PLANS_OPTIONS_DELETED' and summary like '1 Plan deleted, 2 Options deleted in Job %' from events),
  'Deleting a Plan counts its Options');
select pg_temp.next_step();

update valtrim.plans set code = 'ZZ2 (DELETED)' where id = pg_temp.plan_id('ZZ2');
select pg_temp.finish_request();
select is((select count(*) from events), 0::bigint, 'Renaming a deleted Plan is not shown');

-- Jobs ------------------------------------------------------------------------------------------

update valtrim.jobs set community = community || ' ZZ' where id = (select job_id from context);
select pg_temp.finish_request();
select ok((select action = 'JOB_UPDATED' and metadata -> 'changedFields' = '["community"]'::jsonb
  and new_values ->> 'community' like '% ZZ' from events), 'A Job keeps only the fields that changed');
select pg_temp.next_step();

update valtrim.jobs set notes = 'A private note' where id = (select job_id from context);
select pg_temp.finish_request();
select ok((select (metadata ->> 'notesChanged')::boolean and position('private note' in to_jsonb(events)::text) = 0 from events),
  'Notes are marked as changed, without their text');
select pg_temp.next_step();

update valtrim.jobs job set supervisor_id = person_role.person_id
from (select role.person_id from valtrim.person_roles role, valtrim.jobs current
  where role.role = 'SUPERVISOR' and current.id = (select job_id from context)
    and role.person_id <> current.supervisor_id order by role.person_id limit 1) person_role
where job.id = (select job_id from context);
select pg_temp.finish_request();
select is((select new_values ->> 'supervisor' from events),
  (select person.name::text from valtrim.jobs job join valtrim.people person on person.id = job.supervisor_id
    where job.id = (select job_id from context)), 'A contact is shown by name');
select pg_temp.next_step();

update valtrim.jobs set updated_at = now() where id = (select job_id from context);
select pg_temp.finish_request();
select is((select count(*) from events), 0::bigint, 'Saving a Job without changes writes nothing');

update valtrim.jobs set is_active = false where id = (select job_id from context);
select pg_temp.finish_request();
select is((select action::text from events), 'JOB_DEACTIVATED', 'Deactivating a Job is its own action');
select pg_temp.next_step();

select set_config('request.jwt.claims', '', true);
update valtrim.jobs set is_active = true where id = (select job_id from context);
select pg_temp.finish_request();
select ok((select action = 'JOB_REACTIVATED' and actor_type = 'SYSTEM' and actor_name = 'System' from events),
  'A change without a signed-in person says System, even if a person edited the Job before');
select pg_temp.next_step();

-- Access ----------------------------------------------------------------------------------------

select ok(not has_table_privilege('authenticated', 'private.audit_pending_changes', 'select')
  and not has_table_privilege('authenticated', 'private.audit_pending_changes', 'insert'),
  'Users cannot read or write the notes');
select ok(not has_table_privilege('authenticated', 'valtrim.audit_events', 'insert')
  and not has_table_privilege('authenticated', 'valtrim.audit_events', 'update')
  and not has_table_privilege('authenticated', 'valtrim.audit_events', 'delete'),
  'Users cannot change the history');

-- If the history cannot be written, the change is not saved either.
alter table valtrim.audit_events add constraint zz_block check (module <> 'JOBS') not valid;
select throws_ok($$
  do $do$ begin
    update valtrim.jobs set community = community || ' ZZ' where id = (select job_id from context);
    set constraints all immediate;
  end $do$
$$, '23514', null, 'A Job is not saved without its event');

select * from finish();

rollback;
