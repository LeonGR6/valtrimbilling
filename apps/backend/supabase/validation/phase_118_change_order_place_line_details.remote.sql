-- A line without a Lot keeps the Phase, Building and Plan the builder's PO prints for the Lot it names, and a
-- "Specific Plan Types" Extra / CO does not charge again a Lot one of its own lines without a Lot names.
-- Run it after migration 20270106230000; every row of the last result must have ok = true.
-- Everything happens in a transaction that is rolled back, and the CO number sequence is put back (a sequence is not
-- rolled back). It needs an active Admin, an active Job with a Lot (with an active Plan) in an active Phase, and
-- another Job with a Plan.

begin;

create temporary table pd_results (step serial primary key, name text not null, ok boolean not null, detail text) on commit drop;
create temporary table pd_out (name text primary key, outcome text) on commit drop;
create temporary table pd_ctx (admin_id uuid, job_id bigint, lot_id bigint, lot_number text, plan_id bigint,
  plan_code text, plan_name text, other_plan_id bigint, co_seq_last bigint, co_seq_called boolean) on commit drop;

create function pg_temp.check_that(p_name text, p_ok boolean, p_detail text default null)
returns void language sql as $$
  insert into pd_results (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail);
$$;

-- p_sql as the signed-in p_user: 'ok:<result>' or 'err:<sqlstate>:<message>'.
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

create function pg_temp.create_co(p_lines jsonb, p_coverage jsonb default '{"mode": "lots"}', p_rules jsonb default null,
  p_status text default 'DRAFT')
returns text language sql as $$
  select pg_temp.run_as(admin_id, format(
    $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 118',
       p_lines => %L::jsonb, p_coverage => %L::jsonb, p_status => %L::valtrim.change_order_status,
       p_plan_rules => %L::jsonb)$q$,
    job_id, p_lines, p_coverage, p_status, p_rules))
  from pd_ctx;
$$;

create function pg_temp.id_of(p_name text)
returns bigint language sql as $$
  select nullif(regexp_replace((select outcome from pd_out where name = p_name), '^ok:', ''), '')::bigint;
$$;

insert into pd_ctx (admin_id, job_id, lot_id, lot_number, plan_id, plan_code, plan_name, other_plan_id, co_seq_last, co_seq_called)
select
  (select id from valtrim.app_users where role = 'ADMIN' and is_active order by created_at limit 1),
  lot.job_id,
  lot.id,
  lot.lot_number,
  lot.plan_id,
  lot.plan_code,
  lot.plan_name,
  (select plan.id from valtrim.plans plan where plan.job_id <> lot.job_id order by plan.id limit 1),
  (select last_value from valtrim.change_order_number_seq), (select is_called from valtrim.change_order_number_seq)
from (
  select a.job_id, a.id, a.lot_number, a.plan_id, plan.code as plan_code, plan.name as plan_name
  from valtrim.lots a
  join valtrim.plans plan on plan.id = a.plan_id and plan.is_active
  join valtrim.phases phase on phase.id = a.phase_id and phase.is_active
  join valtrim.jobs job on job.id = a.job_id and job.is_active
  where not a.is_utility_building and btrim(a.lot_number) ~ '^[0-9]+$'
  order by a.id limit 1
) lot;

select pg_temp.check_that('the validation has an Admin, a Job with a Lot and a Plan, and a Plan of another Job',
  (select admin_id is not null and lot_id is not null and plan_id is not null and other_plan_id is not null from pd_ctx));

-- 1. The table.
select pg_temp.check_that('change_order_lines has plan_id, tied to a Plan of the same Job',
  exists (select 1 from information_schema.columns
          where table_schema = 'valtrim' and table_name = 'change_order_lines' and column_name = 'plan_id')
  and exists (select 1 from pg_constraint
              where conname = 'change_order_lines_plan_id_job_id_fkey'
                and pg_get_constraintdef(oid) like '%REFERENCES valtrim.plans(id, job_id) ON DELETE SET NULL (plan_id)%'));

-- 2. A line without a Lot keeps its Phase, Building and Plan.
insert into pd_out select 'draft', pg_temp.create_co(jsonb_build_array(
  jsonb_build_object('location', 'Lot 90001', 'scope_of_work', 'Attic ladder', 'amount', 100,
    'phase_code', ' 11 ', 'building', 'B2', 'plan_id', plan_id, 'plan_code', 'printed'),
  jsonb_build_object('location', 'Lot 90002', 'scope_of_work', 'Attic ladder', 'amount', 100,
    'phase_code', '5', 'plan_code', '9Z-R'),
  jsonb_build_object('location', 'Sales Office', 'scope_of_work', 'Locks', 'amount', 20),
  jsonb_build_object('lot_id', lot_id, 'scope_of_work', 'Attic ladder', 'amount', 100)))
from pd_ctx;

select pg_temp.check_that('the lines without a Lot keep the Phase, Building and Plan sent (the Plan of the Job wins)',
  pg_temp.id_of('draft') is not null
  and (
    select string_agg(format('%s|%s|%s|%s|%s|%s', line.location, coalesce(line.phase_code, '-'),
      coalesce(line.building, '-'), coalesce(line.plan_id::text, '-'), coalesce(line.plan_code, '-'),
      coalesce(line.plan_name, '-')), '; ' order by line.line_number)
    from valtrim.change_order_lines line
    where line.change_order_id = pg_temp.id_of('draft') and line.lot_id is null
  ) = (
    select format('Lot 90001|11|B2|%s|%s|%s; Lot 90002|5|-|-|9Z-R|-; Sales Office|-|-|-|-|-', plan_id, plan_code, plan_name)
    from pd_ctx
  ),
  (select outcome from pd_out where name = 'draft'));

select pg_temp.check_that('a Lot line still takes the Plan of its Lot, with no plan_id',
  exists (
    select 1 from valtrim.change_order_lines line join pd_ctx ctx on ctx.lot_id = line.lot_id
    where line.change_order_id = pg_temp.id_of('draft')
      and line.plan_id is null and line.plan_code = ctx.plan_code and line.lot_number = ctx.lot_number));

-- 3. What is refused.
insert into pd_out select 'lot with plan', pg_temp.create_co(jsonb_build_array(
  jsonb_build_object('lot_id', lot_id, 'scope_of_work', 'x', 'amount', 10, 'plan_id', plan_id)))
from pd_ctx;
select pg_temp.check_that('a Lot line cannot name a Plan',
  (select outcome from pd_out where name = 'lot with plan') like 'err:23514:Only a line without a Lot can name%',
  (select outcome from pd_out where name = 'lot with plan'));

insert into pd_out select 'other plan', pg_temp.create_co(jsonb_build_array(
  jsonb_build_object('location', 'Lot 90003', 'scope_of_work', 'x', 'amount', 10, 'plan_id', other_plan_id)))
from pd_ctx;
select pg_temp.check_that('the Plan must be a Plan of the Job',
  (select outcome from pd_out where name = 'other plan') like 'err:23503:The Plan of a line without a Lot must be a Plan of the Job%',
  (select outcome from pd_out where name = 'other plan'));

insert into pd_out select 'long phase', pg_temp.create_co(jsonb_build_array(
  jsonb_build_object('location', 'Lot 90004', 'scope_of_work', 'x', 'amount', 10, 'phase_code', repeat('9', 41))))
from pd_ctx;
select pg_temp.check_that('a Phase longer than 40 characters is refused',
  (select outcome from pd_out where name = 'long phase') like 'err:23514:%',
  (select outcome from pd_out where name = 'long phase'));

-- 4. "Specific Plan Types": a Lot its own line without a Lot names is not charged again.
insert into pd_out select 'by plan with lot line', pg_temp.create_co(
  jsonb_build_array(jsonb_build_object('location', 'LOT #0' || lot_number, 'scope_of_work', 'Attic ladder', 'amount', 77,
    'plan_id', plan_id)),
  jsonb_build_object('mode', 'plans', 'planIds', jsonb_build_array(plan_id::text)),
  jsonb_build_array(jsonb_build_object('plan_id', plan_id, 'scope_of_work', 'Attic ladder', 'amount', 77)),
  'APPROVED')
from pd_ctx;
insert into pd_out select 'by plan alone', pg_temp.create_co(
  jsonb_build_array(jsonb_build_object('location', 'Sales Office', 'scope_of_work', 'Locks', 'amount', 5)),
  jsonb_build_object('mode', 'plans', 'planIds', jsonb_build_array(plan_id::text)),
  jsonb_build_array(jsonb_build_object('plan_id', plan_id, 'scope_of_work', 'Attic ladder', 'amount', 77)),
  'APPROVED')
from pd_ctx;

select pg_temp.check_that('the Plan rule of an Extra / CO that names the Lot on a line of its own does not reach it; another one does',
  pg_temp.id_of('by plan with lot line') is not null
  and pg_temp.id_of('by plan alone') is not null
  and not exists (
    select 1 from private.plan_change_order_candidates(ctx.job_id, array[ctx.lot_id], null) candidate
    where candidate.source_change_order_id = pg_temp.id_of('by plan with lot line'))
  and exists (
    select 1 from private.plan_change_order_candidates(ctx.job_id, array[ctx.lot_id], null) candidate
    where candidate.source_change_order_id = pg_temp.id_of('by plan alone')),
  (select string_agg(name || '=' || outcome, ' / ') from pd_out where name like 'by plan%'))
from pd_ctx ctx;

select setval('valtrim.change_order_number_seq', co_seq_last, co_seq_called) from pd_ctx;
select pg_temp.check_that('the CO number sequence is back where it was',
  (select last_value from valtrim.change_order_number_seq) = (select co_seq_last from pd_ctx));

select step, name, ok, detail from pd_results order by step;

rollback;
