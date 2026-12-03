-- Valtrim Billing Assistant. Run it after migration 20270106210000; every row of the last result must have
-- ok = true. Everything happens in a transaction that is rolled back, and nothing in it writes to an app table.
-- It needs an active Admin and an active user who is not an Admin.
--
-- Once the first query of the assistant runs, the transaction is read only (that is the point of the function), so
-- every helper below is created before it.

begin;

create temporary table ba_results (step serial primary key, name text not null, ok boolean not null, detail text) on commit drop;
create temporary table ba_out (name text primary key, outcome text) on commit drop;
create temporary table ba_ctx (admin_id uuid, other_id uuid, job_count bigint, lot_count bigint) on commit drop;

create function pg_temp.check_that(p_name text, p_ok boolean, p_detail text default null)
returns void language sql as $$
  insert into ba_results (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail);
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

-- A function that writes, the way a function called from a query could: it must be refused.
create function pg_temp.try_write()
returns integer language plpgsql as $$
begin
  update valtrim.jobs set updated_at = updated_at where false;
  return 1;
end;
$$;
grant execute on function pg_temp.try_write() to authenticated;

-- The JSON a query of the assistant answered, or null when the call failed.
create function pg_temp.answer(p_outcome text)
returns jsonb language sql as $$
  select case when p_outcome like 'ok:%' then substr(p_outcome, 4)::jsonb end;
$$;

insert into ba_ctx
select
  (select id from valtrim.app_users where is_active and role = 'ADMIN' order by created_at limit 1),
  (select id from valtrim.app_users where is_active and role <> 'ADMIN' order by created_at limit 1),
  (select count(*) from valtrim.jobs),
  (select count(*) from valtrim.lots);

select pg_temp.check_that('there is an active Admin and an active user who is not an Admin',
  admin_id is not null and other_id is not null) from ba_ctx;

-- What the model is told about the database.
insert into ba_out select 'schema', pg_temp.run_as(admin_id, 'select valtrim.assistant_schema()') from ba_ctx;
select pg_temp.check_that('an Admin reads the schema: tables, foreign keys, comments and enum values',
  outcome like 'ok:TABLES AND VIEWS (schema valtrim)%'
  and outcome like '%table jobs: Jobs are identified by code%'
  and outcome like '%builder_id bigint -> builders%'
  and outcome like '%package_workflow_status: DRAFT, READY_TO_SUBMIT, AWAITING_PAYMENT, PAID_CLOSED%'
  and outcome not like '%google_oauth_states%',
  'length ' || length(outcome))
from ba_out where name = 'schema';

insert into ba_out select 'schema other', pg_temp.run_as(other_id, 'select valtrim.assistant_schema()') from ba_ctx;
select pg_temp.check_that('a user who is not an Admin cannot read it', outcome like 'err:42501:%', outcome)
from ba_out where name = 'schema other';

-- A plain question. From here on the transaction is read only.
insert into ba_out select 'count', pg_temp.run_as(admin_id,
  $q$select valtrim.assistant_query('select count(*) as jobs from jobs')::text$q$) from ba_ctx;
select pg_temp.check_that('an Admin counts the Jobs with a query of the assistant',
  pg_temp.answer(outcome) = jsonb_build_object('rows', jsonb_build_array(jsonb_build_object('jobs', job_count)),
    'row_count', 1, 'truncated', false),
  outcome)
from ba_out, ba_ctx where name = 'count';

insert into ba_out select 'other query', pg_temp.run_as(other_id,
  $q$select valtrim.assistant_query('select 1')::text$q$) from ba_ctx;
select pg_temp.check_that('a user who is not an Admin cannot run a query', outcome like 'err:42501:%', outcome)
from ba_out where name = 'other query';

insert into ba_out select 'order', pg_temp.run_as(admin_id,
  $q$select (valtrim.assistant_query('select 1 as b, 2 as a') -> 'rows' -> 0)::text$q$) from ba_ctx;
select pg_temp.check_that('the columns keep the order of the query', outcome = 'ok:{"b":1,"a":2}', outcome)
from ba_out where name = 'order';

insert into ba_out select 'limit', pg_temp.run_as(admin_id,
  $q$select valtrim.assistant_query('select id from lots order by id', 5)::text$q$) from ba_ctx;
select pg_temp.check_that('rows past the limit are cut and the answer says so',
  pg_temp.answer(outcome) ->> 'row_count' = '5' and pg_temp.answer(outcome) ->> 'truncated' = 'true'
  and jsonb_array_length(pg_temp.answer(outcome) -> 'rows') = 5, outcome)
from ba_out where name = 'limit';

insert into ba_out select 'wrong column', pg_temp.run_as(admin_id,
  $q$select valtrim.assistant_query('select no_such_column from jobs')::text$q$) from ba_ctx;
select pg_temp.check_that('a wrong query comes back as an error for the model, not as a failed call',
  pg_temp.answer(outcome) ->> 'code' = '42703'
  and pg_temp.answer(outcome) ->> 'error' = 'column "no_such_column" does not exist', outcome)
from ba_out where name = 'wrong column';

-- What it refuses.
insert into ba_out select 'delete', pg_temp.run_as(admin_id,
  $q$select valtrim.assistant_query('delete from lots')::text$q$) from ba_ctx;
insert into ba_out select 'two statements', pg_temp.run_as(admin_id,
  $q$select valtrim.assistant_query('select 1; delete from lots')::text$q$) from ba_ctx;
insert into ba_out select 'writing with', pg_temp.run_as(admin_id,
  $q$select valtrim.assistant_query('with gone as (delete from lots returning id) select count(*) from gone')::text$q$) from ba_ctx;
insert into ba_out select 'writing function', pg_temp.run_as(admin_id,
  $q$select valtrim.assistant_query('select pg_temp.try_write()')::text$q$) from ba_ctx;
insert into ba_out select 'set_config', pg_temp.run_as(admin_id,
  $q$select valtrim.assistant_query('select set_config(''request.jwt.claims'', ''{}'', true)')::text$q$) from ba_ctx;
insert into ba_out select 'other schema', pg_temp.run_as(admin_id,
  $q$select valtrim.assistant_query('select * from auth.users')::text$q$) from ba_ctx;
insert into ba_out select 'quoted schema', pg_temp.run_as(admin_id,
  $q$select valtrim.assistant_query('select * from "vault" . "decrypted_secrets"')::text$q$) from ba_ctx;
insert into ba_out select 'unicode name', pg_temp.run_as(admin_id,
  $q$select valtrim.assistant_query('select U&"set\005fconfig"(''a.b'', ''c'', true)')::text$q$) from ba_ctx;
insert into ba_out select 'sql in a string', pg_temp.run_as(admin_id,
  $q$select valtrim.assistant_query('select query_to_xml(''delete from lots'', true, true, '''')')::text$q$) from ba_ctx;
insert into ba_out select 'sleep', pg_temp.run_as(admin_id,
  $q$select valtrim.assistant_query('select pg_sleep(30)')::text$q$) from ba_ctx;

select pg_temp.check_that('only a SELECT is run',
  pg_temp.answer((select outcome from ba_out where name = 'delete')) ->> 'error' like 'Only SELECT queries%'
  and pg_temp.answer((select outcome from ba_out where name = 'two statements')) ->> 'error' like 'Send one statement only%',
  (select string_agg(name || '=' || outcome, '; ') from ba_out where name in ('delete', 'two statements')));

select pg_temp.check_that('a WITH that deletes is refused by Postgres and deletes nothing',
  pg_temp.answer((select outcome from ba_out where name = 'writing with')) ? 'error'
  and (select count(*) from valtrim.lots) = (select lot_count from ba_ctx),
  (select outcome from ba_out where name = 'writing with'));

select pg_temp.check_that('a function called by the query cannot write: the transaction is read only',
  pg_temp.answer((select outcome from ba_out where name = 'writing function')) ->> 'code' = '25006',
  (select outcome from ba_out where name = 'writing function'));

select pg_temp.check_that('set_config, other schemas, unicode names, SQL inside a string and pg_sleep are refused by name',
  (select count(*) from ba_out
   where name in ('set_config', 'other schema', 'quoted schema', 'unicode name', 'sql in a string', 'sleep')
     and pg_temp.answer(outcome) ? 'error' and not pg_temp.answer(outcome) ? 'code') = 6,
  (select string_agg(name || '=' || outcome, '; ' order by name) from ba_out
   where name in ('set_config', 'other schema', 'quoted schema', 'unicode name', 'sql in a string', 'sleep')));

select pg_temp.check_that('nothing was changed: same Jobs and Lots',
  (select count(*) from valtrim.jobs) = (select job_count from ba_ctx)
  and (select count(*) from valtrim.lots) = (select lot_count from ba_ctx));

select step, name, ok, detail from ba_results order by step;

rollback;
