-- A "Specific Plan Types" Extra / CO does not charge the Lots it leaves out (coverage.excludedLotIds).
-- Run it after migration 20270106250000; every row of the last result must have ok = true.
-- Everything happens in a transaction that is rolled back, and the CO number sequence is put back.

begin;

create temporary table px_results (step serial primary key, name text not null, ok boolean not null, detail text) on commit drop;
create temporary table px_ctx (admin_id uuid, job_id bigint, lot_id bigint, plan_id bigint, left_out bigint, charged bigint,
  co_seq_last bigint, co_seq_called boolean) on commit drop;

create function pg_temp.check_that(p_name text, p_ok boolean, p_detail text default null)
returns void language sql as $$
  insert into px_results (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail);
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

create function pg_temp.plan_co(p_excluded jsonb)
returns bigint language sql as $$
  select nullif(regexp_replace(pg_temp.run_as(admin_id, format(
    $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 119',
       p_lines => %L::jsonb, p_coverage => %L::jsonb, p_status => 'APPROVED', p_plan_rules => %L::jsonb)$q$,
    job_id,
    jsonb_build_array(jsonb_build_object('location', 'Sales Office', 'scope_of_work', 'Locks', 'amount', 5)),
    jsonb_build_object('mode', 'plans', 'planIds', jsonb_build_array(plan_id::text), 'excludedLotIds', p_excluded),
    jsonb_build_array(jsonb_build_object('plan_id', plan_id, 'scope_of_work', 'Attic ladder', 'amount', 77)))), '^ok:', ''), '')::bigint
  from px_ctx;
$$;

insert into px_ctx (admin_id, job_id, lot_id, plan_id, co_seq_last, co_seq_called)
select
  (select id from valtrim.app_users where role = 'ADMIN' and is_active order by created_at limit 1),
  a.job_id, a.id, a.plan_id,
  (select last_value from valtrim.change_order_number_seq), (select is_called from valtrim.change_order_number_seq)
from valtrim.lots a
join valtrim.plans plan on plan.id = a.plan_id and plan.is_active
join valtrim.phases phase on phase.id = a.phase_id and phase.is_active
join valtrim.jobs job on job.id = a.job_id and job.is_active
where not a.is_utility_building
order by a.id limit 1;

update px_ctx set left_out = pg_temp.plan_co(jsonb_build_array(lot_id::text)), charged = pg_temp.plan_co('[]'::jsonb);

select pg_temp.check_that('both Specific Plan Types Extras / COs were created', (select left_out is not null and charged is not null from px_ctx));

select pg_temp.check_that('the one that leaves the Lot out does not reach it; the other one does',
  not exists (select 1 from private.plan_change_order_candidates(ctx.job_id, array[ctx.lot_id], null) c where c.source_change_order_id = ctx.left_out)
  and exists (select 1 from private.plan_change_order_candidates(ctx.job_id, array[ctx.lot_id], null) c where c.source_change_order_id = ctx.charged))
from px_ctx ctx;

select setval('valtrim.change_order_number_seq', co_seq_last, co_seq_called) from px_ctx;
select pg_temp.check_that('the CO number sequence is back where it was',
  (select last_value from valtrim.change_order_number_seq) = (select co_seq_last from px_ctx));

select step, name, ok, detail from px_results order by step;

rollback;
