-- Taking a Lot out of a Phase that is on the Calendar (20270108137410). It needs a database with an
-- active Admin and an active Job with a priced Plan and no Utility Building; everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(24);

create temp table who as
  select id from valtrim.app_users where is_active and role::text = 'ADMIN' order by id limit 1;
create temp table picked as
  select job.id as job_id, plan.id as plan_id
  from valtrim.jobs job
  join valtrim.billing_setup_versions version on version.id = job.billing_setup_version_id and not version.utility_building
  join valtrim.people supervisor on supervisor.id = job.supervisor_id and supervisor.is_active
  join valtrim.builder_contacts contact on contact.id = job.superintendent_id and contact.builder_id = job.builder_id and contact.is_active
  join valtrim.plans plan on plan.job_id = job.id and plan.is_active
  where job.is_active and private.current_plan_price_id(plan.id) is not null
  order by job.id, plan.id limit 1;
select set_config('request.jwt.claims', jsonb_build_object('sub', id, 'role', 'authenticated')::text, true) from who;

-- The rows the form sends: the Lots of the Phase that stay, and new ones by number.
create function pg_temp.lots(p_phase bigint, p_keep text[], p_new text[] default '{}') returns jsonb language sql as $$
  select coalesce(jsonb_agg(item), '[]') from (
    select jsonb_build_object('id', lot.id, 'lot_number', lot.lot_number, 'plan_id', lot.plan_id, 'option_ids', '[]'::jsonb) as item
    from valtrim.lots lot where lot.phase_id = p_phase and lot.lot_number = any(p_keep)
    union all
    select jsonb_build_object('id', null, 'lot_number', number, 'plan_id', (select plan_id from picked), 'option_ids', '[]'::jsonb)
    from unnest(p_new) number
  ) rows
$$;
create function pg_temp.phase(p_code text, p_numbers text[]) returns bigint language sql as $$
  select valtrim.save_sequence_sheet_phase((select job_id from picked), null, p_code, null, pg_temp.lots(0, '{}', p_numbers), false)
$$;
create function pg_temp.save(p_phase bigint, p_keep text[], p_calendar boolean, p_new text[] default '{}') returns bigint language sql as $$
  select valtrim.save_sequence_sheet_phase((select job_id from picked), p_phase, (select code from valtrim.phases where id = p_phase), null, pg_temp.lots(p_phase, p_keep, p_new), false, p_calendar)
$$;
create function pg_temp.ids(p_phase bigint, p_numbers text[]) returns bigint[] language sql as $$
  select array_agg(id order by id) from valtrim.lots where phase_id = p_phase and lot_number = any(p_numbers)
$$;
create function pg_temp.event(p_date text, p_ids bigint[], p_variant text default 'BASE') returns jsonb language sql as $$
  select jsonb_build_object('variant', p_variant, 'date', p_date, 'note', 'Sample note', 'lotIds', to_jsonb(p_ids))
$$;
-- EXT and HW on one date; DM as told.
create function pg_temp.schedule(p_phase bigint, p_all text[], p_dm jsonb) returns bigint language sql as $$
  select valtrim.save_production_activity(null, p_phase, pg_temp.ids(p_phase, p_all), jsonb_build_array(
    jsonb_build_object('type', 'EXT', 'schedules', jsonb_build_array(pg_temp.event('2027-01-19', pg_temp.ids(p_phase, p_all)))),
    jsonb_build_object('type', 'DM', 'schedules', p_dm),
    jsonb_build_object('type', 'HW', 'schedules', jsonb_build_array(pg_temp.event('2027-03-10', pg_temp.ids(p_phase, p_all))))
  ), null)
$$;
create function pg_temp.numbers(p_phase bigint) returns text language sql as $$
  select string_agg(lot_number, ',' order by display_order) from valtrim.lots where phase_id = p_phase
$$;
create function pg_temp.dm(p_activity bigint) returns text language sql as $$
  select string_agg(s.variant || ' ' || s.lot_start_label || '-' || s.lot_end_label, ';' order by s.id)
  from valtrim.production_schedules s join valtrim.production_stages g on g.id = s.stage_id
  where s.activity_id = p_activity and s.is_active and g.stage_type = 'DM'
$$;

-- A Phase that is not on the Calendar ----------------------------------------------------------
create temp table free as select pg_temp.phase('T111-FREE', '{12,24}') as id;
select lives_ok($$ select pg_temp.save((select id from free), '{12}', false) $$, 'A Lot that nothing uses is removed without asking');
select is(pg_temp.numbers((select id from free)), '12', 'Only that Lot goes');

-- On the Calendar --------------------------------------------------------------------------------
create temp table model as select pg_temp.phase('T111-MODEL', '{12,24}') as id;
create temp table activity as select pg_temp.schedule(id, '{12,24}', jsonb_build_array(pg_temp.event('2027-02-25', pg_temp.ids(id, '{12,24}')))) as id from model;

create temp table said (message text, hint text, detail jsonb);
do $$
declare v_message text; v_hint text; v_detail text;
begin
  perform pg_temp.save((select id from model), '{12}', false);
exception when others then
  get stacked diagnostics v_message = message_text, v_hint = pg_exception_hint, v_detail = pg_exception_detail;
  insert into said values (v_message, v_hint, v_detail::jsonb);
end $$;
select is((select message from said), 'Lot 24 cannot be removed: it is on the Calendar', 'It says which Lot and why');
select is((select hint from said), 'LOTS_ON_CALENDAR', 'The screen can tell this from other errors');
select is((select jsonb_path_query_array(detail, '$.events[*].type') from said), '["EXT", "DM", "HW"]'::jsonb, 'The events are listed by date');
select is((select detail ->> 'cancels_activity' from said), 'false', 'The activity keeps a Lot');
select is(pg_temp.numbers((select id from model)), '12,24', 'Nothing was saved');
select throws_ok(
  $$ select valtrim.save_sequence_sheet_phase((select job_id from picked), (select id from model), 'T111-MODEL', null, pg_temp.lots((select id from model), '{12}'), false) $$,
  '23514', 'Lot 24 cannot be removed: it is on the Calendar', 'The save without the choice asks too');

select lives_ok($$ select pg_temp.save((select id from model), '{12}', true) $$, 'With the choice, the Lot is removed');
select is(pg_temp.numbers((select id from model)), '12', 'The Phase keeps the other Lot');
select is((select status::text from valtrim.production_activities where id = (select id from activity)), 'ACTIVE', 'The activity stays');
select is(
  (select string_agg(s.scheduled_date || ' ' || s.note || ' ' || s.lot_start_label || '-' || s.lot_end_label || ' ' || (select count(*) from valtrim.production_schedule_lots o where o.schedule_id = s.id), ';' order by s.scheduled_date)
   from valtrim.production_schedules s where s.activity_id = (select id from activity) and s.is_active),
  '2027-01-19 Sample note 12-12 1;2027-02-25 Sample note 12-12 1;2027-03-10 Sample note 12-12 1',
  'The dates and notes stay, for the Lot that is left');

-- Divided dates --------------------------------------------------------------------------------
create temp table split as select pg_temp.phase('T111-SPLIT', '{1,2,3}') as id;
create temp table split_activity as select pg_temp.schedule(id, '{1,2,3}', jsonb_build_array(
  pg_temp.event('2027-02-01', pg_temp.ids(id, '{1}'), 'DIVISION'),
  pg_temp.event('2027-02-08', pg_temp.ids(id, '{2,3}'), 'DIVISION'))) as id from split;
select is(pg_temp.dm((select id from split_activity)), 'DIVISION 1-1;DIVISION 2-3', 'Two dates to begin with');
select lives_ok($$ select pg_temp.save((select id from split), '{2,3}', true) $$, 'The only Lot of a divided date is removed');
select is(pg_temp.dm((select id from split_activity)), 'BASE 2-3', 'The date that is left is no longer divided');
select lives_ok($$
  select valtrim.save_production_activity(a.id, p.id, pg_temp.ids(p.id, '{2,3}'), (
    select jsonb_agg(jsonb_build_object('type', type, 'schedules', schedules)) from (
      select g.stage_type as type, jsonb_agg(jsonb_build_object('id', s.id, 'variant', s.variant, 'date', s.scheduled_date, 'lotIds', to_jsonb(pg_temp.ids(p.id, '{2,3}')))) as schedules
      from valtrim.production_schedules s join valtrim.production_stages g on g.id = s.stage_id
      where s.activity_id = a.id and s.is_active group by g.stage_type
    ) stages), null)
  from split_activity a, split p
$$, 'The Calendar can still save that activity');

-- Every Lot replaced -----------------------------------------------------------------------------
create temp table whole as select pg_temp.phase('T111-WHOLE', '{7}') as id;
create temp table whole_activity as select pg_temp.schedule(id, '{7}', jsonb_build_array(pg_temp.event('2027-02-25', pg_temp.ids(id, '{7}')))) as id from whole;
select lives_ok($$ select pg_temp.save((select id from whole), '{}', true, '{8}') $$, 'All the Lots of an activity can be replaced');
select is((select status::text from valtrim.production_activities where id = (select id from whole_activity)), 'CANCELLED', 'An activity without Lots leaves the Calendar');

-- An event deleted on the Calendar ------------------------------------------------------------
create temp table gone as select pg_temp.phase('T111-GONE', '{5,6}') as id;
create temp table gone_activity as select pg_temp.schedule(id, '{5,6}', jsonb_build_array(pg_temp.event('2027-02-25', pg_temp.ids(id, '{5,6}')))) as id from gone;
select valtrim.cancel_production_activity((select id from gone_activity));
select lives_ok($$ select pg_temp.save((select id from gone), '{5}', false) $$, 'A deleted event no longer holds its Lots');

-- An Extra / CO --------------------------------------------------------------------------------
create temp table billed as
  select phase.id, phase.job_id, phase.code, phase.building, lot.id as lot_id, lot.lot_number
  from valtrim.package_draws line join valtrim.lots lot on lot.id = line.lot_id
  join valtrim.phases phase on phase.id = lot.phase_id and phase.is_active
  join valtrim.jobs job on job.id = phase.job_id and job.is_active
  where not lot.is_utility_building
    and not exists (select 1 from valtrim.lots other join valtrim.plans plan on plan.id = other.plan_id where other.phase_id = phase.id and not plan.is_active)
    and (select count(*) from valtrim.lots other where other.phase_id = phase.id and not other.is_utility_building) > 1
  order by phase.id, lot.id limit 1;
create temp table refused (message text);
do $$
begin
  perform valtrim.save_sequence_sheet_phase(b.job_id, b.id, b.code, b.building, (
    select jsonb_agg(jsonb_build_object('id', lot.id, 'lot_number', lot.lot_number, 'plan_id', lot.plan_id,
      'is_utility_building', lot.is_utility_building, 'utility_name', lot.utility_name, 'option_ids', '[]'::jsonb))
    from valtrim.lots lot where lot.phase_id = b.id and lot.id <> b.lot_id), false, true)
  from billed b;
exception when others then
  insert into refused values (sqlerrm);
end $$;
select matches((select message from refused), '^Lot .+ cannot be removed: it is in Draw Package ', 'A billed Lot stays, even with the choice, and the Package is named');
select ok((select exists (select 1 from valtrim.lots where id = lot_id) from billed), 'And nothing of it was touched');

-- Who ------------------------------------------------------------------------------------------
select ok(not has_function_privilege('anon', 'valtrim.save_sequence_sheet_phase(bigint,bigint,text,text,jsonb,boolean,boolean)', 'execute'), 'Not without signing in');
select ok(not has_function_privilege('authenticated', 'private.prepare_sequence_sheet_lots_removal(bigint,bigint[])', 'execute'), 'The check is not called on its own');
select set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
select throws_ok($$ select pg_temp.save((select id from model), '{12}', true) $$, '42501', 'You do not have permission to change Sequence Sheets', 'Only Admin and Scheduling');

select * from finish();
rollback;
