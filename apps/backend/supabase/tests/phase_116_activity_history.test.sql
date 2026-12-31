-- The Activity History of Packages, Extra / COs, Jobs, prices and the Calendar (20270108137510). It needs a database
-- with an active Admin, an active Job with a priced Plan and no Utility Building, and a Package waiting for payment;
-- everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create temp table who as
  select id, name from valtrim.app_users where is_active and role::text = 'ADMIN' order by id limit 1;
create temp table picked as
  select job.id as job_id, job.code, plan.id as plan_id, plan.code as plan_code
  from valtrim.jobs job
  join valtrim.billing_setup_versions version on version.id = job.billing_setup_version_id and not version.utility_building
  join valtrim.people supervisor on supervisor.id = job.supervisor_id and supervisor.is_active
  join valtrim.builder_contacts contact on contact.id = job.superintendent_id and contact.builder_id = job.builder_id and contact.is_active
  join valtrim.plans plan on plan.job_id = job.id and plan.is_active
  where job.is_active and private.current_plan_price_id(plan.id) is not null
  order by job.id, plan.id limit 1;
select set_config('request.jwt.claims', jsonb_build_object('sub', id, 'role', 'authenticated')::text, true) from who;

-- In the app each save is its own transaction and its event is written at the end. Here `told()` ends one: it
-- returns the events written since the last time.
create temp table seen as select id from valtrim.audit_events;
create function pg_temp.told() returns setof valtrim.audit_events language plpgsql as $$
begin
  set constraints all immediate;
  set constraints all deferred;
  return query
    with fresh as (
      insert into seen select event.id from valtrim.audit_events event
      where not exists (select 1 from seen where seen.id = event.id) returning id
    )
    select event.* from valtrim.audit_events event join fresh on fresh.id = event.id order by event.module, event.action;
end $$;
create temp table events as select * from valtrim.audit_events where false;
create function pg_temp.collect() returns integer language plpgsql as $$
declare v_count integer;
begin
  truncate events;
  insert into events (id, correlation_id, module, action, result, actor_type, actor_user_id, actor_name, actor_email,
    actor_role, entity_type, entity_id, entity_label, summary, previous_values, new_values, metadata, created_at)
  select id, correlation_id, module, action, result, actor_type, actor_user_id, actor_name, actor_email,
    actor_role, entity_type, entity_id, entity_label, summary, previous_values, new_values, metadata, created_at
  from pg_temp.told();
  get diagnostics v_count = row_count;
  return v_count;
end $$;
create function pg_temp.change(p_label text) returns text language sql as $$
  select coalesce(change ->> 'before', 'none') || ' > ' || coalesce(change ->> 'after', 'none')
  from events, jsonb_array_elements(metadata -> 'changes') change where change ->> 'label' = p_label
$$;
create function pg_temp.lots(p_phase bigint, p_keep text[], p_new text[] default '{}') returns jsonb language sql as $$
  select coalesce(jsonb_agg(item), '[]') from (
    select jsonb_build_object('id', lot.id, 'lot_number', lot.lot_number, 'plan_id', lot.plan_id, 'option_ids', '[]'::jsonb) as item
    from valtrim.lots lot where lot.phase_id = p_phase and lot.lot_number = any(p_keep)
    union all
    select jsonb_build_object('id', null, 'lot_number', number, 'plan_id', (select plan_id from picked), 'option_ids', '[]'::jsonb)
    from unnest(p_new) number
  ) rows
$$;
create function pg_temp.save(p_phase bigint, p_keep text[], p_new text[] default '{}') returns bigint language sql as $$
  select valtrim.save_sequence_sheet_phase((select job_id from picked), p_phase, 'T116', null, pg_temp.lots(p_phase, p_keep, p_new), false, true)
$$;

select pg_temp.collect();

-- Phases and Lots --------------------------------------------------------------------------------------------
create temp table phase as select pg_temp.save(null, '{}', '{1,2,3}') as id;
select is(pg_temp.collect(), 1, 'Creating a Phase with its Lots is one event');
select is((select action || ' ' || module from events), 'PHASE_CREATED JOBS', 'It says a Phase was created');
select is((select actor_user_id from events), (select id from who), 'It says who');
select is((select summary from events), (select 'Phase T116 of Job ' || code || ' was created: 3 Lots added.' from picked), 'And what, with its Lots');
select is(jsonb_array_length((select metadata -> 'changes' from events)), 4, 'The Phase and each of its Lots are listed');

select pg_temp.save((select id from phase), '{1,2,3}');
select is(pg_temp.collect(), 0, 'Saving a Phase without changing it is not an event');

select pg_temp.save((select id from phase), '{1,2}', '{4}');
select is(pg_temp.collect(), 1, 'Changing its Lots is one event');
select matches((select summary from events), 'was updated: 1 Lot added, 1 Lot removed\.$', 'With how many were added and removed');
select matches(pg_temp.change('Lot 4'), '^none > .*Lot: 4', 'The Lot added is listed');
select matches(pg_temp.change('Lot 3'), 'Lot: 3.* > none$', 'And the one removed');

update valtrim.lots set display_order = display_order + 100 where phase_id = (select id from phase);
select is(pg_temp.collect(), 0, 'The order of the Lots is not an event');

-- Calendar -------------------------------------------------------------------------------------------------------
create function pg_temp.stages(p_dm text) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('type', type, 'schedules', jsonb_build_array(jsonb_build_object(
    'variant', 'BASE', 'date', date, 'lotIds', (select jsonb_agg(id order by id) from valtrim.lots where phase_id = (select id from phase)),
    'id', (select s.id from valtrim.production_schedules s join valtrim.production_stages g on g.id = s.stage_id
      join valtrim.production_activities a on a.id = s.activity_id
      where a.phase_id = (select id from phase) and g.stage_type::text = type and s.is_active)))))
  from (values ('EXT', '2027-01-19'), ('DM', p_dm), ('HW', '2027-03-10')) event(type, date)
$$;
create function pg_temp.schedule(p_activity bigint, p_dm text) returns bigint language sql as $$
  select valtrim.save_production_activity(p_activity, (select id from phase),
    (select array_agg(id order by id) from valtrim.lots where phase_id = (select id from phase)), pg_temp.stages(p_dm), null)
$$;
create temp table activity as select pg_temp.schedule(null, '2027-02-25') as id;
select is(pg_temp.collect(), 1, 'Scheduling a Phase is one event');
select matches((select action || ' ' || summary from events), '^CALENDAR_EVENT_CREATED Phase T116 .*EXT Jan 19, 2027, DM Feb 25, 2027, HW Mar 10, 2027\.$', 'With its dates');
select pg_temp.schedule((select id from activity), '2027-02-25');
select is(pg_temp.collect(), 0, 'Saving it again without changes is not an event');
select pg_temp.schedule((select id from activity), '2027-03-01');
select is(pg_temp.collect(), 1, 'Moving a date is one event');
select matches((select action || ' ' || summary from events), '^CALENDAR_DATE_CHANGED .* moved: DM from Feb 25, 2027 to Mar 1, 2027\.$', 'Only the date that moved is told');
select valtrim.cancel_production_activity((select id from activity));
select is(pg_temp.collect(), 1, 'Deleting it from the Calendar is one event');
select matches((select action || ' ' || summary from events), '^CALENDAR_EVENT_DELETED .*It had EXT Jan 19, 2027, DM Mar 1, 2027, HW Mar 10, 2027\.$', 'With the dates it had');

-- Prices ----------------------------------------------------------------------------------------------------------
select valtrim.set_plan_price(plan_id, 4321.50, null) from picked;
select is(pg_temp.collect(), 1, 'A new Plan price is one event');
select is((select action || ' ' || summary from events), (select 'PRICES_CHANGED Job ' || code || ': 1 Plan price changed.' from picked), 'It says so');
select matches(pg_temp.change((select 'Plan ' || plan_code || ' – Price' from picked)), '^\$[0-9,.]+ > \$4,321\.50$', 'With the price before and after');
select valtrim.set_plan_price(plan_id, 4321.50, null) from picked;
select is(pg_temp.collect(), 0, 'The same price again is not an event');

create temp table added as
  with option as (
    insert into valtrim.plan_options (plan_id, code, name) select plan_id, 'T116OPT', 'Sample Option' from picked returning id
  ) select id from option;
select valtrim.set_option_price((select id from added), 80);
select is(pg_temp.collect(), 1, 'An Option added with its price is one event');
select matches((select summary from events), ': 1 Option added\.$', 'Its first price is part of adding it');
select matches((select metadata #>> '{changes,0,after}' from events), 'Price: \$80\.00', 'And is listed with it');

-- Extra / Change Orders ----------------------------------------------------------------------------------------
create function pg_temp.line(p_amount text) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('location', 'Sample place', 'scope_of_work', 'Sample work', 'amount', p_amount::numeric))
$$;
create temp table change_order as
  select valtrim.create_change_order(job_id, 'Sample', 'Sample Person', pg_temp.line('100')) as created from picked;
select is(pg_temp.collect(), 1, 'Creating an Extra / CO is one event');
select matches((select action || ' ' || summary from events), '^CHANGE_ORDER_CREATED CO-.* was created for \$100\.00\.$', 'With its total');
create temp table created_order as
  select change_order.id, change_order.internal_number from valtrim.change_orders change_order
  join events on events.entity_id::bigint = change_order.id;
select valtrim.update_change_order(id, (select job_id from picked), 'Sample', 'Sample Person', pg_temp.line('100'), internal_number) from created_order;
select is(pg_temp.collect(), 0, 'Saving it without changes is not an event, although its lines are written again');
select valtrim.update_change_order(id, (select job_id from picked), 'Sample', 'Sample Person', pg_temp.line('150'), internal_number) from created_order;
select is(pg_temp.collect(), 1, 'Changing its amount is one event');
select matches((select summary from events), 'its total went from \$100\.00 to \$150\.00\.$', 'With the total before and after');
select valtrim.set_change_order_status(id, 'PENDING') from created_order;
select valtrim.set_change_order_status(id, 'APPROVED') from created_order;
select is(pg_temp.collect(), 1, 'Two steps saved together are one event');
select is((select action from events), 'CHANGE_ORDER_APPROVED', 'The last step is the one told');
select valtrim.set_change_order_status(id, 'CANCELLED', 'Sample reason') from created_order;
select pg_temp.collect();
select is((select action from events), 'CHANGE_ORDER_CANCELLED', 'Cancelling it is an event');
select is(pg_temp.change('Reason'), 'none > Sample reason', 'With its reason');
select valtrim.delete_change_order(id) from created_order;
select pg_temp.collect();
select matches((select action || ' ' || summary from events), '^CHANGE_ORDER_DELETED CO-.* was deleted\. Its total was \$150\.00\.$', 'A deleted one keeps its number and total');

-- Packages -----------------------------------------------------------------------------------------------------------
create temp table package as
  select package.id, package.package_number from valtrim.draw_packages package
  join valtrim.quickbooks_invoice_syncs sync on sync.package_id = package.id and sync.status = 'CREATED'
  where package.workflow_status = 'AWAITING_PAYMENT' and package.status <> 'VOIDED' order by package.id limit 1;
select valtrim.set_draw_package_workflow_status(id, 'PAID_CLOSED') from package;
select is(pg_temp.collect(), 1, 'Marking a Package as paid is one event');
select is((select action || ' ' || entity_label from events), (select 'PACKAGE_PAID ' || package_number from package), 'It says which');
select valtrim.set_draw_package_workflow_status(id, 'AWAITING_PAYMENT') from package;
select pg_temp.collect();

-- What QuickBooks does on its own has no person.
select set_config('request.jwt.claims', '{}', true);
select valtrim.apply_quickbooks_invoice_state(id, 'OVERDUE', 100, 100, current_date - 1, true, '{}', now()) from package;
select is(pg_temp.collect(), 0, 'An invoice that becomes overdue is not an event');
select valtrim.apply_quickbooks_invoice_state(id, 'PAID', 100, 0, current_date - 1, false, '{}', now()) from package;
select is(pg_temp.collect(), 1, 'A payment seen in QuickBooks is one event');
select is((select actor_type || ' ' || actor_name || ' ' || action from events), 'SYSTEM System PACKAGE_PAID', 'Nobody is blamed for it');
select matches((select summary from events), 'its invoice was paid in QuickBooks\.$', 'And it says why');

-- Voiding is done by a server function for a person, who is the one to show.
select valtrim.apply_quickbooks_invoice_state(id, 'OPEN', 100, 100, current_date + 1, false, '{}', now()) from package;
select pg_temp.collect();
select valtrim.void_quickbooks_invoice_sync((select id from package), (select id from who));
select is(pg_temp.collect(), 1, 'Voiding an invoice is one event, with the Package going back to Draft');
select is((select action || ' ' || actor_name from events), (select 'INVOICE_VOIDED ' || name from who), 'It names who voided it');

-- Jobs ----------------------------------------------------------------------------------------------------------------
select set_config('request.jwt.claims', jsonb_build_object('sub', id, 'role', 'authenticated')::text, true) from who;
update valtrim.jobs set notes = 'Sample private note' where id = (select job_id from picked);
select is(pg_temp.collect(), 1, 'Changing the notes of a Job is an event');
select ok((select metadata ->> 'notesChanged' = 'true' and metadata::text not like '%private note%' from events), 'What they say is not copied');

-- A problem in the history never stops what the person saves -------------------------------------------
create or replace function private.describe_job_audit(p_batch private.audit_batches, p_job_text text)
returns private.audit_description language plpgsql as $$ begin raise exception 'broken on purpose'; end $$;
set local client_min_messages = error;
select lives_ok($$ update valtrim.jobs set notes = 'Saved' where id = (select job_id from picked) $$, 'The save goes on');
select is(pg_temp.collect(), 0, 'Without its event');
select is((select notes::text from valtrim.jobs where id = (select job_id from picked)), 'Saved', 'And the change is kept');

select is((select count(*)::integer from private.audit_batches) + (select count(*)::integer from private.audit_batch_items), 0, 'The working tables are left empty');

-- Who -------------------------------------------------------------------------------------------------------------------
select ok(not has_table_privilege('authenticated', 'private.audit_batch_items', 'select'), 'Nobody reads the working tables');
select ok(not has_function_privilege('authenticated', 'private.stage_audit(text,jsonb,uuid)', 'execute'), 'Nobody writes events by hand');
set local role authenticated;
select set_config('request.jwt.claims', jsonb_build_object('sub', (select id from valtrim.app_users where false), 'role', 'authenticated')::text, true);
select is((select count(*)::integer from valtrim.audit_events), 0, 'Only an Admin reads the history');

select * from finish();
rollback;
