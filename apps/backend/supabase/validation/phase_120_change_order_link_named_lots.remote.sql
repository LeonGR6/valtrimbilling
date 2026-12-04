-- A line without a Lot named "Lot N" is linked to Lot N once the Sequence Sheet has it.
-- Run it after migration 20270106260000; every row of the last result must have ok = true.
-- Everything happens in a transaction that is rolled back, and the CO number sequence is put back. It needs an active
-- Admin and an active Job with two active Phases and a Lot with an active Plan.

begin;

create temporary table pl_results (step serial primary key, name text not null, ok boolean not null, detail text) on commit drop;
create temporary table pl_out (name text primary key, outcome text) on commit drop;
create temporary table pl_ctx (admin_id uuid, job_id bigint, phase_a bigint, phase_b bigint, plan_id bigint, other_plan_id bigint,
  co_seq_last bigint, co_seq_called boolean) on commit drop;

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

create function pg_temp.create_co(p_lines jsonb, p_status text, p_coverage jsonb default '{"mode": "lots"}', p_rules jsonb default null)
returns bigint language sql as $$
  select nullif(regexp_replace(pg_temp.run_as(admin_id, format(
    $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 120',
       p_lines => %L::jsonb, p_coverage => %L::jsonb, p_status => %L::valtrim.change_order_status, p_plan_rules => %L::jsonb)$q$,
    job_id, p_lines, p_coverage, p_status, p_rules)), '^ok:', ''), '')::bigint
  from pl_ctx;
$$;

-- The Sequence Sheet adds Lots through its own screens; here they are added as the database owner, signed in as the
-- Admin for the columns that say who did it.
create function pg_temp.add_lots(p_values text)
returns text language plpgsql as $$
declare v_result text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', (select admin_id from pl_ctx)::text, 'role', 'authenticated')::text, true);
  execute format(
    $q$with added as (insert into valtrim.lots (phase_id, job_id, plan_id, lot_number) values %s returning id)
       select string_agg(id::text, ',') from added$q$, p_values) into v_result;
  return 'ok:' || coalesce(v_result, '');
exception when others then
  return 'err:' || sqlstate || ':' || sqlerrm;
end;
$$;

create function pg_temp.line(p_co bigint, p_number int default 1)
returns valtrim.change_order_lines language sql as $$
  select * from valtrim.change_order_lines where change_order_id = p_co and line_number = p_number;
$$;

insert into pl_ctx (admin_id, job_id, phase_a, phase_b, plan_id, other_plan_id, co_seq_last, co_seq_called)
select
  (select id from valtrim.app_users where role = 'ADMIN' and is_active order by created_at limit 1),
  picked.job_id, picked.phase_a, picked.phase_b, picked.plan_id,
  (select plan.id from valtrim.plans plan where plan.job_id = picked.job_id and plan.is_active and plan.id <> picked.plan_id order by plan.id limit 1),
  (select last_value from valtrim.change_order_number_seq), (select is_called from valtrim.change_order_number_seq)
from (
  select job.id as job_id,
    (select min(phase.id) from valtrim.phases phase where phase.job_id = job.id and phase.is_active) as phase_a,
    (select max(phase.id) from valtrim.phases phase where phase.job_id = job.id and phase.is_active) as phase_b,
    (select min(plan.id) from valtrim.plans plan where plan.job_id = job.id and plan.is_active) as plan_id
  from valtrim.jobs job
  where job.is_active
    and (select count(*) from valtrim.phases phase where phase.job_id = job.id and phase.is_active) >= 2
    and (select count(*) from valtrim.plans plan where plan.job_id = job.id and plan.is_active) >= 2
  order by job.id limit 1
) picked;

select pg_temp.check_that('the validation has an Admin, a Job with two active Phases and two Plans',
  (select admin_id is not null and phase_a is not null and phase_b <> phase_a and other_plan_id is not null from pl_ctx));

-- The Extras / COs, before the Lots exist.
insert into pl_out select 'approved', pg_temp.create_co(jsonb_build_array(
  jsonb_build_object('location', 'Lot 099901', 'scope_of_work', 'Attic ladder', 'amount', 100.25, 'billing_event', 'EXT',
    'phase_code', '11', 'plan_code', '3B-R'),
  jsonb_build_object('location', 'Lot 99902', 'scope_of_work', 'Attic ladder', 'amount', 50),
  jsonb_build_object('location', 'Sales Office', 'scope_of_work', 'Locks', 'amount', 20)), 'APPROVED')::text from pl_ctx;
insert into pl_out select 'draft by other plan', pg_temp.create_co(
  jsonb_build_array(jsonb_build_object('location', 'Lot 99901', 'scope_of_work', 'x', 'amount', 10)), 'DRAFT',
  jsonb_build_object('mode', 'plans', 'planIds', jsonb_build_array(other_plan_id::text)),
  jsonb_build_array(jsonb_build_object('plan_id', other_plan_id, 'scope_of_work', 'x', 'amount', 10)))::text from pl_ctx;
insert into pl_out select 'cancelled', pg_temp.create_co(
  jsonb_build_array(jsonb_build_object('location', 'Lot 99901', 'scope_of_work', 'x', 'amount', 10)), 'DRAFT')::text;
select pg_temp.run_as(admin_id, format($q$select valtrim.set_change_order_status(%s, 'CANCELLED', 'Validation 120')$q$,
  (select outcome from pl_out where name = 'cancelled'))) from pl_ctx;

select pg_temp.check_that('the Extras / COs were created',
  (select count(*) from pl_out where outcome ~ '^[0-9]+$') = 3,
  (select string_agg(name || '=' || coalesce(outcome, 'null'), ' / ') from pl_out));

-- The Sequence Sheet gets Lot 99901 (one Phase) and Lot 99902 (in both Phases, in the same change).
insert into pl_out select 'lot 99901', pg_temp.add_lots(format('(%s, %s, %s, %L)', phase_a, job_id, plan_id, '99901')) from pl_ctx;
insert into pl_out select 'lots 99902', pg_temp.add_lots(format('(%s, %s, %s, %L), (%s, %s, %s, %L)',
  phase_a, job_id, plan_id, '99902', phase_b, job_id, plan_id, '99902')) from pl_ctx;

select pg_temp.check_that('the Lots were added to the Sequence Sheet',
  (select outcome from pl_out where name = 'lot 99901') ~ '^ok:[0-9]+$'
  and (select outcome from pl_out where name = 'lots 99902') ~ '^ok:[0-9]+,[0-9]+$',
  (select string_agg(name || '=' || outcome, ' / ') from pl_out where name like 'lot%'));

select pg_temp.check_that('the approved line "Lot 099901" is now the line of Lot 99901, same Scope and Amount, PO Phase / Plan let go',
  line.lot_id = (select case when outcome ~ '^ok:[0-9]+$' then substr(outcome, 4)::bigint end from pl_out where name = 'lot 99901')
  and line.location is null and line.linked_from_location = 'Lot 099901' and line.linked_at is not null
  and line.amount = 100.25 and line.scope_of_work = 'Attic ladder' and line.plan_id is null
  and line.phase_id = ctx.phase_a and line.lot_number = '99901'
  and line.plan_code = (select code from valtrim.plans where id = ctx.plan_id),
  format('lot=%s location=%s linked=%s phase=%s plan=%s', line.lot_id, line.location, line.linked_from_location, line.phase_code, line.plan_code))
from pl_ctx ctx, pg_temp.line((select outcome from pl_out where name = 'approved')::bigint, 1) line;

select pg_temp.check_that('with no EXT of that Lot on the Calendar, the linked line needs an event of its own',
  line.billing_event is null and line.billing_event_date is null)
from pg_temp.line((select outcome from pl_out where name = 'approved')::bigint, 1) line;

select pg_temp.check_that('a number two Lots of the Job have ("Lot 99902") and a place stay lines without a Lot',
  (select lot_id is null and location = 'Lot 99902' from pg_temp.line((select outcome from pl_out where name = 'approved')::bigint, 2))
  and (select lot_id is null and location = 'Sales Office' from pg_temp.line((select outcome from pl_out where name = 'approved')::bigint, 3)));

select pg_temp.check_that('a Draft by another Plan and a cancelled Extra / CO are not linked',
  (select lot_id is null from pg_temp.line((select outcome from pl_out where name = 'draft by other plan')::bigint, 1))
  and (select lot_id is null from pg_temp.line((select outcome from pl_out where name = 'cancelled')::bigint, 1)));

select pg_temp.check_that('Create Package still tells that Lot 99901 has the approved Extra / CO, with the words it had',
  pg_temp.run_as(admin_id, format(
    $q$select string_agg(format('%%s|%%s|%%s', change_order_id, location, amount), ';') from valtrim.package_lot_change_orders(%s, array[%s]::bigint[])$q$,
    job_id, coalesce((select case when outcome ~ '^ok:[0-9]+$' then substr(outcome, 4) end from pl_out where name = 'lot 99901'), '0')))
  = format('ok:%s|Lot 099901|100.25', (select outcome from pl_out where name = 'approved')))
from pl_ctx;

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
insert into pl_out select 'change approved', pg_temp.attempt(format(
  $q$update valtrim.change_order_lines set amount = 1 where change_order_id = %s and line_number = 1 returning 'changed'$q$,
  (select outcome from pl_out where name = 'approved')));
select pg_temp.check_that('the lines of an approved Extra / CO still cannot be changed otherwise',
  (select outcome from pl_out where name = 'change approved') like 'err:23514:The lines of an approved or cancelled Change Order cannot change%',
  (select outcome from pl_out where name = 'change approved'));

select pg_temp.check_that('the link is off again after it ran',
  coalesce(current_setting('valtrim.change_order_lot_link', true), '') <> 'on');

select setval('valtrim.change_order_number_seq', co_seq_last, co_seq_called) from pl_ctx;
select pg_temp.check_that('the CO number sequence is back where it was',
  (select last_value from valtrim.change_order_number_seq) = (select co_seq_last from pl_ctx));

select step, name, ok, detail from pl_results order by step;

rollback;
