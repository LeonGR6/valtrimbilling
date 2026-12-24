-- Other lines of an Extra / CO marked as Past Lots, and what Draw & Invoice suggests from them.
-- Run it after migrations 20270106280000 and 20270106290000 (a Past Lot only marked while the CO is created); every row of the last result must have ok = true.
-- Everything happens in a transaction that is rolled back, and the CO number sequence is put back. It needs an active
-- Admin and an active Job with an active Phase and a Lot with an active Plan.

begin;

create temporary table pl_results (step serial primary key, name text not null, ok boolean not null, detail text) on commit drop;
create temporary table pl_out (name text primary key, outcome text) on commit drop;
create temporary table pl_ctx (admin_id uuid, job_id bigint, lot_id bigint, co_seq_last bigint, co_seq_called boolean) on commit drop;

create function pg_temp.check_that(p_name text, p_ok boolean, p_detail text default null)
returns void language sql as $$
  insert into pl_results (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail);
$$;

create function pg_temp.run_as(p_user uuid, p_sql text)
returns text language plpgsql as $$
declare v_result text;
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

create function pg_temp.create_co(p_lines jsonb, p_status text)
returns text language sql as $$
  select regexp_replace(pg_temp.run_as(admin_id, format(
    $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 121',
       p_lines => %L::jsonb, p_coverage => '{"mode": "lots"}'::jsonb, p_status => %L::valtrim.change_order_status)$q$,
    job_id, p_lines, p_status)), '^ok:', '')
  from pl_ctx;
$$;

create function pg_temp.co(p_name text)
returns bigint language sql as $$
  select case when outcome ~ '^[0-9]+$' then outcome::bigint end from pl_out where name = p_name;
$$;

create function pg_temp.line(p_co bigint, p_number int)
returns valtrim.change_order_lines language sql as $$
  select * from valtrim.change_order_lines where change_order_id = p_co and line_number = p_number;
$$;

insert into pl_ctx (admin_id, job_id, lot_id, co_seq_last, co_seq_called)
select
  (select id from valtrim.app_users where role = 'ADMIN' and is_active order by created_at limit 1),
  lot.job_id, lot.id,
  (select last_value from valtrim.change_order_number_seq), (select is_called from valtrim.change_order_number_seq)
from valtrim.lots lot
join valtrim.phases phase on phase.id = lot.phase_id and phase.is_active
join valtrim.plans plan on plan.id = lot.plan_id
join valtrim.jobs job on job.id = lot.job_id and job.is_active
where not lot.is_utility_building
order by lot.id limit 1;

select pg_temp.check_that('the validation has an Admin and a Lot of an active Job',
  (select admin_id is not null and lot_id is not null from pl_ctx));

-- Saving -------------------------------------------------------------------------------------------------------------

insert into pl_out select 'approved', pg_temp.create_co(jsonb_build_array(
  jsonb_build_object('lot_id', lot_id, 'scope_of_work', 'Door', 'amount', 30),
  jsonb_build_object('location', 'Lot 12', 'scope_of_work', 'Attic ladder', 'amount', 100.25, 'past_lot', true),
  jsonb_build_object('location', 'Lot 13', 'scope_of_work', 'Attic ladder', 'amount', 50, 'billing_event', 'EXT'),
  jsonb_build_object('location', 'Sales Office', 'scope_of_work', 'Locks', 'amount', 20, 'past_lot', false)), 'APPROVED')
from pl_ctx;

select pg_temp.check_that('an approved Extra / CO is saved with a Past Lot line',
  pg_temp.co('approved') is not null, (select outcome from pl_out where name = 'approved'));

select pg_temp.check_that('only the line saved as a Past Lot is one; a Lot line never is',
  (pg_temp.line(pg_temp.co('approved'), 2)).past_lot
  and not (pg_temp.line(pg_temp.co('approved'), 1)).past_lot
  and not (pg_temp.line(pg_temp.co('approved'), 3)).past_lot
  and not (pg_temp.line(pg_temp.co('approved'), 4)).past_lot);

insert into pl_out select 'lot line past', pg_temp.create_co(jsonb_build_array(
  jsonb_build_object('lot_id', lot_id, 'scope_of_work', 'Door', 'amount', 30, 'past_lot', true)), 'DRAFT') from pl_ctx;
select pg_temp.check_that('a Lot line cannot be a Past Lot',
  (select outcome from pl_out where name = 'lot line past') like 'err:23514:Only a line without a Lot and with no Calendar event%',
  (select outcome from pl_out where name = 'lot line past'));

insert into pl_out select 'past with event', pg_temp.create_co(jsonb_build_array(
  jsonb_build_object('location', 'Lot 14', 'scope_of_work', 'x', 'amount', 10, 'past_lot', true, 'billing_event', 'DM')), 'DRAFT');
select pg_temp.check_that('a Past Lot cannot go with EXT, DM or HW',
  (select outcome from pl_out where name = 'past with event') like 'err:23514:Only a line without a Lot and with no Calendar event%',
  (select outcome from pl_out where name = 'past with event'));

insert into pl_out select 'past not boolean', pg_temp.create_co(jsonb_build_array(
  jsonb_build_object('location', 'Lot 14', 'scope_of_work', 'x', 'amount', 10, 'past_lot', 'yes')), 'DRAFT');
select pg_temp.check_that('past_lot must be true or false',
  (select outcome from pl_out where name = 'past not boolean') like 'err:23514:%',
  (select outcome from pl_out where name = 'past not boolean'));

-- What waits for an event and what Draw & Invoice suggests -----------------------------------------------------------

select pg_temp.check_that('a Past Lot does not wait for an event; the other lines without one still do',
  (select line_count from valtrim.change_order_unscheduled where change_order_id = pg_temp.co('approved')) = 2
  and not exists (
    select 1 from valtrim.change_order_unscheduled waiting, jsonb_array_elements(waiting.lines) item
    where waiting.change_order_id = pg_temp.co('approved') and item->>'location' = 'Lot 12'
  ));

select pg_temp.check_that('Draw & Invoice suggests the approved Extra / CO with its Past Lot line',
  (select past_lot_count = 1 and past_lot_amount = 100.25 and total_amount = 200.25 and line_count = 4
     and lines->0->>'location' = 'Lot 12'
   from valtrim.change_order_past_lot_suggestions where change_order_id = pg_temp.co('approved')),
  (select row_to_json(suggestion)::text from valtrim.change_order_past_lot_suggestions suggestion
   where change_order_id = pg_temp.co('approved')));

-- Only the form marks it --------------------------------------------------------------------------------------------

select pg_temp.check_that('a created Extra / CO has no way to be marked apart from its form',
  to_regprocedure('valtrim.set_change_order_past_lots(bigint, bigint[], boolean)') is null
  and to_regprocedure('private.set_change_order_past_lots(bigint, bigint[], boolean)') is null
  and position('change_order_past_lot' in pg_get_functiondef('private.guard_change_order_line_change()'::regprocedure)) = 0);

-- As the database owner, so only the guard of the lines can stop it.
create function pg_temp.attempt(p_sql text)
returns text language plpgsql as $$
declare v_result text;
begin
  execute p_sql into v_result;
  return 'ok:' || coalesce(v_result, '');
exception when others then
  return 'err:' || sqlstate || ':' || sqlerrm;
end;
$$;
select set_config('valtrim.change_order_past_lot', 'on', true);
insert into pl_out select 'change approved', pg_temp.attempt(format(
  $q$update valtrim.change_order_lines set past_lot = true where change_order_id = %s and line_number = 4 returning 'changed'$q$,
  pg_temp.co('approved')));
select set_config('valtrim.change_order_past_lot', 'off', true);
select pg_temp.check_that('the lines of an approved Extra / CO cannot be marked, not even with the old switch on',
  (select outcome from pl_out where name = 'change approved') like 'err:23514:The lines of an approved or cancelled Change Order cannot change%',
  (select outcome from pl_out where name = 'change approved'));

select setval('valtrim.change_order_number_seq', co_seq_last, co_seq_called) from pl_ctx;
select pg_temp.check_that('the CO number sequence is back where it was',
  (select last_value from valtrim.change_order_number_seq) = (select co_seq_last from pl_ctx));

select step, name, ok, detail from pl_results order by step;

rollback;
