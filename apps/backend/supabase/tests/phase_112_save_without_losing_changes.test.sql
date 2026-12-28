-- Saves that do not lose what someone else saved, and Lots added to a scheduled Phase
-- (20270108137420). Same needs as phase_111; everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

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


create function pg_temp.checked(p_phase bigint, p_keep text[], p_new text[], p_confirmed boolean, p_version text default null) returns jsonb language sql as $$
  select valtrim.save_sequence_sheet_phase_checked((select job_id from picked), p_phase, (select code from valtrim.phases where id = p_phase), null,
    pg_temp.lots(p_phase, p_keep, p_new), p_version, p_confirmed)
$$;
create function pg_temp.asked(p_sql text) returns jsonb language plpgsql as $$
declare v_hint text; v_detail text;
begin
  execute p_sql;
  return null;
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint, v_detail = pg_exception_detail;
  return jsonb_build_object('message', sqlerrm, 'hint', v_hint) || coalesce(nullif(v_detail, '')::jsonb, '{}');
end;
$$;
-- The lots of every active event: "EXT BASE 12-24 (2)".
create function pg_temp.events(p_activity bigint) returns text language sql as $$
  select string_agg(g.stage_type || ' ' || s.variant || ' ' || s.lot_start_label || '-' || s.lot_end_label || ' (' || (select count(*) from valtrim.production_schedule_lots o where o.schedule_id = s.id) || ')', '; ' order by s.scheduled_date, s.id)
  from valtrim.production_schedules s join valtrim.production_stages g on g.id = s.stage_id where s.activity_id = p_activity and s.is_active
$$;

-- The version ----------------------------------------------------------------------------------
create temp table model as select pg_temp.phase('T112-MODEL', '{12,24}') as id;
create temp table activity as select pg_temp.schedule(id, '{12,24}', jsonb_build_array(pg_temp.event('2027-02-25', pg_temp.ids(id, '{12,24}')))) as id from model;
create temp table opened as select valtrim.sequence_sheet_phase_state((select id from model)) as phase, valtrim.production_activity_state((select id from activity)) as activity;
select is(valtrim.sequence_sheet_phase_state((select id from model)), (select phase from opened), 'The state of a Phase is the same while nothing changes');
select is((select jsonb_path_query_array(phase, '$.lots[*].lot_number') from opened), '["12", "24"]'::jsonb, 'It has the Lots');
select is((select jsonb_path_query_array(activity, '$.stages[*].type') from opened), '["EXT", "DM", "HW"]'::jsonb, 'The state of an activity has its events');

select lives_ok($$ select pg_temp.checked((select id from model), '{12,24}', '{}', false, (select phase ->> 'version' from opened)) $$, 'A save with the current version goes in');
update valtrim.lots set elevation = 'B' where id = (pg_temp.ids((select id from model), '{24}'))[1];
select is(pg_temp.asked($$ select pg_temp.checked((select id from model), '{12}', '{}', true, (select phase ->> 'version' from opened)) $$) ->> 'hint', 'PHASE_CHANGED', 'After another change it is refused');
select is(pg_temp.numbers((select id from model)), '12,24', 'And nothing is lost');

create function pg_temp.move_hw(p_version text) returns bigint language sql as $$
  select valtrim.save_production_activity_checked(a.id, m.id, pg_temp.ids(m.id, '{12,24}'), (
    select jsonb_agg(jsonb_build_object('type', stage ->> 'type', 'schedules', (
      select jsonb_agg(case when stage ->> 'type' = 'HW' then item || '{"date":"2027-03-15"}' else item end) from jsonb_array_elements(stage -> 'schedules') item)))
    from jsonb_array_elements((select activity -> 'stages' from opened)) stage), null, p_version)
  from activity a, model m
$$;
update valtrim.production_schedules s set scheduled_date = '2027-02-27' from valtrim.production_stages g where g.id = s.stage_id and g.stage_type = 'DM' and s.activity_id = (select id from activity);
select is(pg_temp.asked($$ select pg_temp.move_hw((select activity ->> 'version' from opened)) $$) ->> 'hint', 'ACTIVITY_CHANGED', 'An event saved from an old page is refused');
select is((select scheduled_date from valtrim.production_schedules s join valtrim.production_stages g on g.id = s.stage_id where g.stage_type = 'DM' and s.activity_id = (select id from activity)), '2027-02-27'::date, 'The DM someone moved stays');
select lives_ok($$ select pg_temp.move_hw(valtrim.production_activity_state((select id from activity)) ->> 'version') $$, 'With the current version it is saved');

-- A Lot added to a scheduled Phase --------------------------------------------------------------
create temp table question as select pg_temp.asked($$ select pg_temp.checked((select id from model), '{12,24}', '{30}', false) $$) as said;
select is((select said ->> 'hint' from question), 'LOTS_ON_CALENDAR', 'It asks first');
select is((select said #>> '{added,lots}' from question), 'Lot 30', 'Naming the Lot');
select is((select jsonb_array_length(said #> '{added,events}') from question), 3, 'And its three events');
select is(pg_temp.numbers((select id from model)), '12,24', 'Nothing is saved until the answer');
select is(pg_temp.checked((select id from model), '{12,24}', '{30}', true) #>> '{calendar,added,lots}', 'Lot 30', 'With the answer it is saved');
select is(pg_temp.events((select id from activity)), 'EXT BASE 12-30 (3); DM BASE 12-30 (3); HW BASE 12-30 (3)', 'The Lot is in every event');

-- Added and removed at once -----------------------------------------------------------------------
create temp table both_ways as select pg_temp.asked($$ select pg_temp.checked((select id from model), '{12,24}', '{31}', false) $$) as said;
select is((select (said ->> 'lots') || ' / ' || (said #>> '{added,lots}') from both_ways), 'Lot 30 / Lot 31', 'One question for both');
select lives_ok($$ select pg_temp.checked((select id from model), '{12,24}', '{31}', true) $$, 'And one save');
select is(pg_temp.events((select id from activity)), 'EXT BASE 12-31 (3); DM BASE 12-31 (3); HW BASE 12-31 (3)', 'One went and the other came');

-- Every Lot replaced ---------------------------------------------------------------------------
create temp table whole as select pg_temp.phase('T112-WHOLE', '{7}') as id;
create temp table whole_activity as select pg_temp.schedule(id, '{7}', jsonb_build_array(pg_temp.event('2027-02-25', pg_temp.ids(id, '{7}')))) as id from whole;
select lives_ok($$ select pg_temp.checked((select id from whole), '{}', '{8}', true) $$, 'The only Lot is replaced');
select is((select status::text from valtrim.production_activities where id = (select id from whole_activity)) || ' ' || pg_temp.events((select id from whole_activity)),
  'ACTIVE EXT BASE 8-8 (1); DM BASE 8-8 (1); HW BASE 8-8 (1)', 'Its dates stay, for the new Lot');
select is((select cancelled_at from valtrim.production_activities where id = (select id from whole_activity)), null, 'And it is not marked as deleted');

-- Divided dates --------------------------------------------------------------------------------
create temp table split as select pg_temp.phase('T112-SPLIT', '{1,3,7,9}') as id;
create temp table split_activity as select pg_temp.schedule(id, '{1,3,7,9}', jsonb_build_array(
  pg_temp.event('2027-02-01', pg_temp.ids(id, '{1,3}'), 'DIVISION'),
  pg_temp.event('2027-02-08', pg_temp.ids(id, '{7,9}'), 'DIVISION'))) as id from split;
select lives_ok($$ select pg_temp.checked((select id from split), '{1,3,7,9}', '{2,4,6,12}', true) $$, 'Lots are added to a divided DM');
select is(
  (select string_agg(numbers, ' / ' order by id) from (
    select s.id, string_agg(l.lot_number, ',' order by private.lot_number_order(l.lot_number)) as numbers
    from valtrim.production_schedules s join valtrim.production_stages g on g.id = s.stage_id and g.stage_type = 'DM'
    join valtrim.production_schedule_lots o on o.schedule_id = s.id join valtrim.lots l on l.id = o.lot_id
    where s.activity_id = (select id from split_activity) and s.is_active group by s.id) x),
  '1,2,3,4 / 6,7,9,12', 'Each goes to the date of its range, or the nearest one');

-- No Calendar, no question ------------------------------------------------------------------------
create temp table free as select pg_temp.phase('T112-FREE', '{1}') as id;
select is(pg_temp.checked((select id from free), '{1}', '{2}', false) -> 'calendar', 'null'::jsonb, 'A Phase that is not scheduled just takes the Lot');
select is(pg_temp.asked($$ select pg_temp.checked((select id from free), '{1,2}', '{2}', false) $$) ->> 'message', 'Each Lot number can appear only once in a Phase', 'Other errors stay as they were');
select ok((valtrim.save_sequence_sheet_phase_checked((select job_id from picked), null, 'T112-NEW', null, pg_temp.lots(0, '{}', '{1}'), null, false) ->> 'phase_id')::bigint > 0, 'A new Phase is created');

-- Who ------------------------------------------------------------------------------------------
select ok(not exists (select 1 from unnest(array[
  'valtrim.sequence_sheet_phase_state(bigint)', 'valtrim.production_activity_state(bigint)',
  'valtrim.save_production_activity_checked(bigint,bigint,bigint[],jsonb,text,text)',
  'valtrim.save_sequence_sheet_phase_checked(bigint,bigint,text,text,jsonb,text,boolean)']) f where has_function_privilege('anon', f, 'execute')), 'Not without signing in');
select set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
select throws_ok($$ select valtrim.sequence_sheet_phase_state((select id from model)) $$, '42501', null, 'Only Admin and Scheduling read the state');
select throws_ok($$ select pg_temp.checked((select id from model), '{12}', '{}', true) $$, '42501', null, 'And save');

select * from finish();
rollback;
