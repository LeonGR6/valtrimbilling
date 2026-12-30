-- The option of a Purchase Order line when its Plan repeats the code, against the real database, inside a transaction
-- that is rolled back. Run it after the migration 20270108137580; every row of the last result must have ok = true.
--
-- It takes a real line that matches, whose code its Plan has once, and repeats that code in the Plan.

begin;

set local lock_timeout = '5s';

create temporary table sq_results (step serial primary key, name text not null, ok boolean not null, detail text)
on commit drop;

create temporary table sq_before on commit drop as
select job.id as job_id, comparison.*
from (select distinct job_id as id from valtrim.purchase_order_analyses) job,
  lateral valtrim.compare_purchase_orders(job.id) comparison;

create temporary table sq_line on commit drop as
select line.job_id, line.line_id, line.lot_id, line.plan_id, line.plan_option_id, line.po_unit_price
from sq_before line
join valtrim.purchase_order_lines stored on stored.id = line.line_id and stored.plan_option_id is null
where line.status = 'MATCH' order by line.line_id limit 1;

insert into sq_results (name, ok) select 'There is a matched line to try with', count(*) = 1 from sq_line;

create function pg_temp.now_is() returns text language sql as $$
  select comparison.status || ':' || coalesce(comparison.plan_option_id::text, '-')
  from sq_line, lateral valtrim.compare_purchase_orders(sq_line.job_id) comparison
  where comparison.line_id = sq_line.line_id;
$$;

-- Only the comparison is under test here, not who may edit a Plan or a billed Lot.
set local session_replication_role = replica;

create temporary table sq_twin (id bigint) on commit drop;
with twin as (
  insert into valtrim.plan_options (plan_id, code, name)
  select option.plan_id, option.code, 'Validation: the same code in another style'
  from valtrim.plan_options option join sq_line on option.id = sq_line.plan_option_id
  returning id
)
insert into sq_twin select id from twin;

insert into sq_results (name, ok, detail)
select 'With the code twice in the Plan, the one the Lot has selected is taken',
  pg_temp.now_is() = 'MATCH:' || plan_option_id, pg_temp.now_is() from sq_line;

insert into valtrim.lot_options (lot_id, plan_id, option_id, quantity)
select sq_line.lot_id, sq_line.plan_id, sq_twin.id, 1 from sq_line, sq_twin;

insert into sq_results (name, ok, detail)
select 'With both selected on the Lot nothing is guessed', pg_temp.now_is() = 'AMBIGUOUS_OPTION:-', pg_temp.now_is();

delete from valtrim.lot_options where (lot_id, option_id) in (
  select lot_id, plan_option_id from sq_line union all select sq_line.lot_id, sq_twin.id from sq_line, sq_twin);

insert into sq_results (name, ok, detail)
select 'With none selected nothing is guessed', pg_temp.now_is() = 'AMBIGUOUS_OPTION:-', pg_temp.now_is();

update valtrim.purchase_order_lines set plan_option_id = (select id from sq_twin)
where id = (select line_id from sq_line);

insert into sq_results (name, ok, detail)
select 'The option the description chose still goes first', pg_temp.now_is() = 'NOT_IN_LOT:' || sq_twin.id, pg_temp.now_is()
from sq_twin;

insert into sq_results (name, ok)
select 'The same roles can read it', has_function_privilege('authenticated', oid, 'execute')
  and has_function_privilege('service_role', oid, 'execute') and not has_function_privilege('anon', oid, 'execute')
from pg_proc where oid = 'valtrim.compare_purchase_orders(bigint)'::regprocedure;

select step, name, ok, detail from sq_results order by step;

rollback;
