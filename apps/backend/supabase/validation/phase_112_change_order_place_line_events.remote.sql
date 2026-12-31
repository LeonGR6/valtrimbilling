-- Extra / Change Orders: the Calendar event of a line without a Lot and its events of their own, against the
-- real database, inside a transaction that is rolled back. Run it after migration 20270106150000; every row
-- of the last result must have ok = true. It works on a Job that has an ACTIVE Calendar activity with a DM
-- stage, moves the DM date of that Phase inside the transaction, makes its own Change Orders and puts the CO
-- number sequence back as it was found.

begin;

create temporary table pl_results (step serial primary key, name text not null, ok boolean not null, detail text) on commit drop;
create temporary table pl_out (name text primary key, outcome text) on commit drop;
create temporary table pl_ctx (admin_id uuid, other_id uuid, job_id bigint, phase_id bigint, foreign_phase_id bigint,
  activity_id bigint, stage_id bigint, lots bigint[], schedule_id bigint, draft_id bigint, approved_id bigint,
  tied_id bigint, event_id bigint, co_seq_last bigint, co_seq_called boolean) on commit drop;

create function pg_temp.check_that(p_name text, p_ok boolean, p_detail text default null)
returns void
language sql
as $$
  insert into pl_results (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail);
$$;

create function pg_temp.run_as(p_user uuid, p_sql text)
returns text
language plpgsql
as $$
declare
  v_result text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user::text, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    execute p_sql into v_result;
    reset role;
    return 'ok:' || coalesce(v_result, '');
  exception when others then
    reset role;
    return 'err:' || sqlstate || ':' || sqlerrm;
  end;
end;
$$;

-- The same as the table owner, so only the triggers and constraints stand in the way.
create function pg_temp.run_sql(p_sql text)
returns text
language plpgsql
as $$
begin
  execute p_sql;
  return 'ok:';
exception when others then
  return 'err:' || sqlstate || ':' || sqlerrm;
end;
$$;

create function pg_temp.id_of(p_name text)
returns bigint
language sql
as $$
  select nullif(regexp_replace((select outcome from pl_out where name = p_name), '^ok:', ''), '')::bigint;
$$;

-- The lines of a Change Order as text, for the detail of a check that fails.
create function pg_temp.lines_of(p_change_order_id bigint)
returns text
language sql
as $$
  select string_agg(
    format('%s:%s %s %s phase %s', line.line_number, coalesce(line.location, 'lot ' || line.lot_number),
      coalesce(line.billing_event, 'none'), coalesce(line.billing_event_date::text, '-'),
      coalesce(line.billing_phase_id::text, '-')),
    ' | ' order by line.line_number)
  from valtrim.change_order_lines line
  where line.change_order_id = p_change_order_id;
$$;

-- A Job with an ACTIVE activity that has a DM stage, and three Lots of that activity's Phase.
insert into pl_ctx (admin_id, other_id, job_id, phase_id, activity_id, stage_id, co_seq_last, co_seq_called)
select
  (select id from valtrim.app_users where role = 'ADMIN' and is_active order by created_at limit 1),
  (select id from valtrim.app_users where role = 'DRAW_INVOICE' and is_active order by created_at limit 1),
  activity.job_id, activity.phase_id, activity.id, stage.id,
  (select last_value from valtrim.change_order_number_seq), (select is_called from valtrim.change_order_number_seq)
from valtrim.production_activities activity
join valtrim.production_stages stage on stage.activity_id = activity.id and stage.stage_type = 'DM' and stage.is_enabled
join valtrim.phases phase on phase.id = activity.phase_id and phase.is_active
where activity.status = 'ACTIVE'
  and (select count(*) from valtrim.production_activity_lots activity_lot
       join valtrim.lots lot on lot.id = activity_lot.lot_id and not lot.is_utility_building and lot.phase_id = activity.phase_id
       where activity_lot.activity_id = activity.id) >= 3
order by activity.id desc
limit 1;

update pl_ctx set lots = (
  select array_agg(lot_id order by lot_id) from (
    select activity_lot.lot_id from valtrim.production_activity_lots activity_lot
    join valtrim.lots lot on lot.id = activity_lot.lot_id and not lot.is_utility_building and lot.phase_id = pl_ctx.phase_id
    where activity_lot.activity_id = pl_ctx.activity_id order by activity_lot.lot_id limit 3) chosen);
update pl_ctx set foreign_phase_id = (select id from valtrim.phases where job_id <> pl_ctx.job_id order by id limit 1);

select pg_temp.check_that('there is a Job with an active DM activity and 3 Lots of its Phase',
  (select admin_id is not null and other_id is not null and cardinality(lots) = 3 and foreign_phase_id is not null from pl_ctx),
  (select format('job %s phase %s activity %s lots %s', job_id, phase_id, activity_id, lots) from pl_ctx));

select pg_temp.check_that('the line has the Phase of its event, and a line without a Lot may have an event',
  exists (select 1 from information_schema.columns where table_schema = 'valtrim' and table_name = 'change_order_lines'
          and column_name = 'billing_phase_id' and is_nullable = 'YES')
  and not exists (select 1 from pg_constraint where conname = 'change_order_lines_billing_event_on_lot')
  and exists (select 1 from pg_constraint where conname = 'change_order_lines_billing_phase_on_place')
  and exists (select 1 from pg_constraint where conname = 'change_order_lines_billing_phase_id_fkey' and confdeltype = 'n'));
select pg_temp.check_that('an event of its own can hold a line without a Lot',
  exists (select 1 from information_schema.columns where table_schema = 'valtrim' and table_name = 'change_order_event_lots'
          and column_name = 'lot_id' and is_nullable = 'YES'));

-- The DM of the Phase: one date only, 30 days away, on its first Lot (the earliest date of the Phase counts).
update valtrim.production_schedules schedule set is_active = false
from valtrim.production_stages stage
where stage.id = schedule.stage_id and stage.stage_type = 'DM' and schedule.is_active
  and exists (select 1 from valtrim.production_schedule_lots schedule_lot
              join valtrim.lots lot on lot.id = schedule_lot.lot_id
              where schedule_lot.schedule_id = schedule.id and lot.phase_id = (select phase_id from pl_ctx));
with made as (
  insert into valtrim.production_schedules (stage_id, activity_id, variant, scheduled_date)
  select stage_id, activity_id,
    (select variant from valtrim.production_schedules
     where stage_id = pl_ctx.stage_id and variant not in ('BASEBOARD_INSTALL', 'WEATHERSTRIPPING') limit 1),
    current_date + 30
  from pl_ctx
  returning id
), tied as (
  insert into valtrim.production_schedule_lots (schedule_id, lot_id)
  select made.id, (select lots[1] from pl_ctx) from made
  returning schedule_id
)
update pl_ctx set schedule_id = (select schedule_id from tied);

select pg_temp.check_that('the DM of the Phase is the earliest DM of its Lots',
  (select scheduled_date = current_date + 30 from private.phase_event_dates(array[(select phase_id from pl_ctx)]) where event_type = 'DM'),
  (select string_agg(event_type || ' ' || scheduled_date, ', ') from private.phase_event_dates(array[(select phase_id from pl_ctx)])));

-- A Draft with a Lot charged with its DM and a line without a Lot charged with the DM of the Phase.
insert into pl_out select 'draft', pg_temp.run_as(admin_id, format(
  $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 112',
       p_lines => %L::jsonb, p_coverage => %L::jsonb)$q$,
  job_id,
  jsonb_build_array(
    jsonb_build_object('lot_id', lots[1], 'scope_of_work', 'x', 'amount', 10, 'billing_event', 'DM'),
    jsonb_build_object('location', '  Sales Office  ', 'scope_of_work', 'x', 'amount', 20, 'billing_event', 'DM', 'billing_phase_id', phase_id),
    jsonb_build_object('location', 'Restroom', 'scope_of_work', 'x', 'amount', 30)),
  jsonb_build_object('mode', 'lots'))) from pl_ctx;
update pl_ctx set draft_id = pg_temp.id_of('draft');
select pg_temp.check_that('a line without a Lot is charged with the DM of a Phase, with its date and Phase',
  (select count(*) = 1 from valtrim.change_order_lines line, pl_ctx
   where line.change_order_id = pl_ctx.draft_id and line.location = 'Sales Office' and line.lot_id is null and line.phase_id is null
     and line.billing_event = 'DM' and line.billing_event_date = current_date + 30 and line.billing_phase_id = pl_ctx.phase_id),
  coalesce((select outcome from pl_out where name = 'draft') || ' ', '') || coalesce(pg_temp.lines_of((select draft_id from pl_ctx)), ''));
select pg_temp.check_that('the Lot keeps its own DM, and the line with no event stays without one',
  (select count(*) = 1 from valtrim.change_order_lines line, pl_ctx
   where line.change_order_id = pl_ctx.draft_id and line.lot_id = pl_ctx.lots[1]
     and line.billing_event = 'DM' and line.billing_event_date = current_date + 30 and line.billing_phase_id is null)
  and (select count(*) = 1 from valtrim.change_order_lines line, pl_ctx
       where line.change_order_id = pl_ctx.draft_id and line.location = 'Restroom'
         and line.billing_event is null and line.billing_event_date is null and line.billing_phase_id is null),
  pg_temp.lines_of((select draft_id from pl_ctx)));

-- What is refused.
select pg_temp.check_that('an event on a line without a Lot needs its Phase',
  pg_temp.run_as((select admin_id from pl_ctx), format(
    $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 112', p_lines => %L::jsonb, p_coverage => %L::jsonb)$q$,
    (select job_id from pl_ctx),
    jsonb_build_array(jsonb_build_object('location', 'Sales Office', 'scope_of_work', 'x', 'amount', 20, 'billing_event', 'DM')),
    jsonb_build_object('mode', 'lots'))) like 'err:23514:%needs the Phase / Building%');
select pg_temp.check_that('a Phase with no event is refused',
  pg_temp.run_as((select admin_id from pl_ctx), format(
    $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 112', p_lines => %L::jsonb, p_coverage => %L::jsonb)$q$,
    (select job_id from pl_ctx),
    (select jsonb_build_array(jsonb_build_object('location', 'Sales Office', 'scope_of_work', 'x', 'amount', 20, 'billing_phase_id', phase_id)) from pl_ctx),
    jsonb_build_object('mode', 'lots'))) like 'err:23514:%needs the Phase / Building%');
select pg_temp.check_that('a Lot line never names a Phase',
  pg_temp.run_as((select admin_id from pl_ctx), format(
    $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 112', p_lines => %L::jsonb, p_coverage => %L::jsonb)$q$,
    (select job_id from pl_ctx),
    (select jsonb_build_array(jsonb_build_object('lot_id', lots[1], 'scope_of_work', 'x', 'amount', 10, 'billing_event', 'DM', 'billing_phase_id', phase_id)) from pl_ctx),
    jsonb_build_object('mode', 'lots'))) like 'err:23514:%needs the Phase / Building%');
select pg_temp.check_that('a Phase of another Job is refused',
  pg_temp.run_as((select admin_id from pl_ctx), format(
    $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 112', p_lines => %L::jsonb, p_coverage => %L::jsonb)$q$,
    (select job_id from pl_ctx),
    (select jsonb_build_array(jsonb_build_object('location', 'Sales Office', 'scope_of_work', 'x', 'amount', 20, 'billing_event', 'DM', 'billing_phase_id', foreign_phase_id)) from pl_ctx),
    jsonb_build_object('mode', 'lots'))) like 'err:23503:%must belong to the Job%');
select pg_temp.check_that('an event other than EXT, DM or HW is refused',
  pg_temp.run_as((select admin_id from pl_ctx), format(
    $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 112', p_lines => %L::jsonb, p_coverage => %L::jsonb)$q$,
    (select job_id from pl_ctx),
    (select jsonb_build_array(jsonb_build_object('location', 'Sales Office', 'scope_of_work', 'x', 'amount', 20, 'billing_event', 'XX', 'billing_phase_id', phase_id)) from pl_ctx),
    jsonb_build_object('mode', 'lots'))) like 'err:23514:%EXT, DM or HW%');

-- The DM moves to tomorrow: too close for a new tie, but the ties already saved are kept.
update valtrim.production_schedules set scheduled_date = current_date + 1 where id = (select schedule_id from pl_ctx);

select pg_temp.check_that('a new tie to an event that is too close is refused, and says which line',
  pg_temp.run_as((select admin_id from pl_ctx), format(
    $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 112', p_lines => %L::jsonb, p_coverage => %L::jsonb)$q$,
    (select job_id from pl_ctx),
    (select jsonb_build_array(jsonb_build_object('location', 'Design Center', 'scope_of_work', 'x', 'amount', 20, 'billing_event', 'DM', 'billing_phase_id', phase_id)) from pl_ctx),
    jsonb_build_object('mode', 'lots'))) like 'err:23514:%lines without a Lot cannot be charged%Design Center (DM of that Phase is too close)%');

insert into pl_out select 'keep', pg_temp.run_as(admin_id, format(
  $q$select valtrim.update_change_order(p_change_order_id => %s, p_job_id => %s, p_title => null, p_requested_by => 'Validation 112',
       p_lines => %L::jsonb, p_coverage => %L::jsonb)$q$,
  draft_id, job_id,
  jsonb_build_array(
    jsonb_build_object('lot_id', lots[1], 'scope_of_work', 'x', 'amount', 10, 'billing_event', 'DM'),
    jsonb_build_object('location', 'Sales Office', 'scope_of_work', 'x', 'amount', 20, 'billing_event', 'DM', 'billing_phase_id', phase_id),
    jsonb_build_object('location', 'Restroom', 'scope_of_work', 'x', 'amount', 30, 'billing_event', 'DM', 'billing_phase_id', phase_id)),
  jsonb_build_object('mode', 'lots'))) from pl_ctx;
select pg_temp.check_that('editing keeps the ties already saved (Lot and Phase), with the date the Calendar has now',
  (select outcome from pl_out where name = 'keep') like 'ok:%'
  and (select count(*) = 3 from valtrim.change_order_lines line
       where line.change_order_id = (select draft_id from pl_ctx)
         and line.billing_event = 'DM' and line.billing_event_date = current_date + 1),
  coalesce((select outcome from pl_out where name = 'keep') || ' ', '') || coalesce(pg_temp.lines_of((select draft_id from pl_ctx)), ''));

insert into pl_out select 'untie', pg_temp.run_as(admin_id, format(
  $q$select valtrim.update_change_order(p_change_order_id => %s, p_job_id => %s, p_title => null, p_requested_by => 'Validation 112',
       p_lines => %L::jsonb, p_coverage => %L::jsonb)$q$,
  draft_id, job_id,
  jsonb_build_array(
    jsonb_build_object('lot_id', lots[1], 'scope_of_work', 'x', 'amount', 10),
    jsonb_build_object('location', 'Sales Office', 'scope_of_work', 'x', 'amount', 20)),
  jsonb_build_object('mode', 'lots'))) from pl_ctx;
select pg_temp.check_that('taking the event off leaves the lines for an event of their own',
  (select outcome from pl_out where name = 'untie') like 'ok:%'
  and (select count(*) = 2 and count(*) filter (where line.billing_event is null and line.billing_phase_id is null) = 2
       from valtrim.change_order_lines line where line.change_order_id = (select draft_id from pl_ctx)),
  pg_temp.lines_of((select draft_id from pl_ctx)));
select pg_temp.check_that('once let go, the same tie is a new one again: too close is refused',
  pg_temp.run_as((select admin_id from pl_ctx), format(
    $q$select valtrim.update_change_order(p_change_order_id => %s, p_job_id => %s, p_title => null, p_requested_by => 'Validation 112',
         p_lines => %L::jsonb, p_coverage => %L::jsonb)$q$,
    (select draft_id from pl_ctx), (select job_id from pl_ctx),
    (select jsonb_build_array(jsonb_build_object('location', 'Sales Office', 'scope_of_work', 'x', 'amount', 20, 'billing_event', 'DM', 'billing_phase_id', phase_id)) from pl_ctx),
    jsonb_build_object('mode', 'lots'))) like 'err:23514:%lines without a Lot cannot be charged%');

-- Events of their own: an approved Change Order with a Lot and two lines without a Lot, none charged with an event.
insert into pl_out select 'approved', pg_temp.run_as(admin_id, format(
  $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 112',
       p_lines => %L::jsonb, p_coverage => %L::jsonb, p_status => 'APPROVED')$q$,
  job_id,
  jsonb_build_array(
    jsonb_build_object('lot_id', lots[2], 'scope_of_work', 'x', 'amount', 10),
    jsonb_build_object('location', 'Sales Office', 'scope_of_work', 'Baseboards', 'amount', 20),
    jsonb_build_object('location', 'Lot 999', 'scope_of_work', 'x', 'amount', 30)),
  jsonb_build_object('mode', 'lots'))) from pl_ctx;
update pl_ctx set approved_id = pg_temp.id_of('approved');

insert into pl_out select 'event', pg_temp.run_as(admin_id, format(
  $q$select valtrim.create_change_order_event(%s, current_date + 10, %L::bigint[], 'Validation 112')$q$,
  approved_id,
  (select array_agg(id order by line_number) from valtrim.change_order_lines
   where change_order_id = pl_ctx.approved_id and coalesce(location, '') <> 'Lot 999'))) from pl_ctx;
update pl_ctx set event_id = pg_temp.id_of('event');
select pg_temp.check_that('an event of its own takes a Lot and a line without a Lot together',
  (select event_id is not null from pl_ctx)
  and (select count(*) = 2 and count(*) filter (where lot_id is null) = 1
       from valtrim.change_order_event_lots where event_id = (select event_id from pl_ctx)),
  (select outcome from pl_out where name = 'event'));
select pg_temp.check_that('the overview gives the place of the line without a Lot',
  exists (select 1 from valtrim.change_order_event_overview overview, pl_ctx
          where overview.id = pl_ctx.event_id and overview.lot_count = 2
            and exists (select 1 from jsonb_array_elements(overview.lots) item
                        where item->>'location' = 'Sales Office' and item->>'lot_id' is null and item->>'scope_of_work' = 'Baseboards')
            and exists (select 1 from jsonb_array_elements(overview.lots) item
                        where item->>'location' is null and (item->>'lot_id')::bigint = pl_ctx.lots[2])));
select pg_temp.check_that('a line already in an event is refused',
  pg_temp.run_as((select admin_id from pl_ctx), format(
    $q$select valtrim.create_change_order_event(%s, current_date + 12, %L::bigint[])$q$,
    (select approved_id from pl_ctx),
    (select array_agg(id) from valtrim.change_order_lines where change_order_id = (select approved_id from pl_ctx) and location = 'Sales Office')))
    like 'err:23505:%already has an event%');
select pg_temp.check_that('a line of another Change Order is refused',
  pg_temp.run_as((select admin_id from pl_ctx), format(
    $q$select valtrim.create_change_order_event(%s, current_date + 12, %L::bigint[])$q$,
    (select approved_id from pl_ctx),
    (select array_agg(id) from valtrim.change_order_lines where change_order_id = (select draft_id from pl_ctx) and location = 'Sales Office')))
    like 'err:23514:%line of this Change Order%');
select pg_temp.check_that('no lines is refused',
  pg_temp.run_as((select admin_id from pl_ctx), format(
    $q$select valtrim.create_change_order_event(%s, current_date + 12, '{}'::bigint[])$q$,
    (select approved_id from pl_ctx))) like 'err:23514:%at least one line%');
select pg_temp.check_that('the Draw & Invoice role cannot schedule a line without a Lot',
  pg_temp.run_as((select other_id from pl_ctx), format(
    $q$select valtrim.create_change_order_event(%s, current_date + 12, %L::bigint[])$q$,
    (select approved_id from pl_ctx),
    (select array_agg(id) from valtrim.change_order_lines where change_order_id = (select approved_id from pl_ctx) and location = 'Lot 999')))
    like 'err:42501:%');
insert into pl_out select 'second event', pg_temp.run_as(admin_id, format(
  $q$select valtrim.create_change_order_event(%s, current_date, %L::bigint[])$q$,
  approved_id,
  (select array_agg(id) from valtrim.change_order_lines where change_order_id = pl_ctx.approved_id and location = 'Lot 999'))) from pl_ctx;
select pg_temp.check_that('a line without a Lot can have an event alone, today included',
  (select outcome from pl_out where name = 'second event') like 'ok:%', (select outcome from pl_out where name = 'second event'));
insert into pl_out select 'remove', pg_temp.run_as(admin_id, format(
  $q$select valtrim.delete_change_order_event(%s)$q$, event_id)) from pl_ctx;
select pg_temp.check_that('removing an event frees its lines',
  (select outcome from pl_out where name = 'remove') like 'ok:%'
  and (select count(*) = 1 from valtrim.change_order_event_lots where change_order_id = (select approved_id from pl_ctx)),
  (select outcome from pl_out where name = 'remove'));

-- A line charged with an event does not need one of its own, and an approved Change Order keeps its lines.
update valtrim.production_schedules set scheduled_date = current_date + 30 where id = (select schedule_id from pl_ctx);
insert into pl_out select 'tied', pg_temp.run_as(admin_id, format(
  $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 112',
       p_lines => %L::jsonb, p_coverage => %L::jsonb, p_status => 'APPROVED')$q$,
  job_id,
  jsonb_build_array(jsonb_build_object('location', 'Sales Office', 'scope_of_work', 'x', 'amount', 20, 'billing_event', 'DM', 'billing_phase_id', phase_id)),
  jsonb_build_object('mode', 'lots'))) from pl_ctx;
update pl_ctx set tied_id = pg_temp.id_of('tied');
select pg_temp.check_that('a line without a Lot charged with DM does not get an event of its own',
  pg_temp.run_as((select admin_id from pl_ctx), format(
    $q$select valtrim.create_change_order_event(%s, current_date + 12, %L::bigint[])$q$,
    (select tied_id from pl_ctx),
    (select array_agg(id) from valtrim.change_order_lines where change_order_id = (select tied_id from pl_ctx))))
    like 'err:23514:%does not need an event of its own%',
  (select outcome from pl_out where name = 'tied'));
select pg_temp.check_that('the lines of an approved Change Order still cannot change',
  pg_temp.run_sql(format($q$update valtrim.change_order_lines set scope_of_work = 'y' where change_order_id = %s$q$,
    (select tied_id from pl_ctx))) like 'err:23514:%cannot change%');
insert into pl_out select 'forget', pg_temp.run_sql(format(
  $q$update valtrim.change_order_lines set billing_phase_id = null where change_order_id = %s$q$, tied_id)) from pl_ctx;
select pg_temp.check_that('a Phase that goes away is only forgotten: the line keeps its event and date',
  (select outcome from pl_out where name = 'forget') like 'ok:%'
  and (select count(*) = 1 from valtrim.change_order_lines line
       where line.change_order_id = (select tied_id from pl_ctx) and line.billing_phase_id is null
         and line.billing_event = 'DM' and line.billing_event_date = current_date + 30),
  coalesce((select outcome from pl_out where name = 'forget') || ' ', '') || coalesce(pg_temp.lines_of((select tied_id from pl_ctx)), ''));
select pg_temp.check_that('a Phase without an event is refused by the table itself',
  pg_temp.run_sql(format(
    $q$update valtrim.change_order_lines set billing_phase_id = %s where change_order_id = %s and location = 'Sales Office'$q$,
    (select phase_id from pl_ctx), (select draft_id from pl_ctx))) like 'err:23514:%change_order_lines_billing_phase_on_place%');

select setval('valtrim.change_order_number_seq', co_seq_last, co_seq_called) from pl_ctx;
select pg_temp.check_that('the CO number sequence is back where it was',
  (select last_value from valtrim.change_order_number_seq) = (select co_seq_last from pl_ctx));

select step, name, ok, detail from pl_results order by step;

rollback;
