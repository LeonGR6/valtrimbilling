-- A Plan can take the code of a deleted one, and a deleted one that is added again comes back
-- (20270108137440). It needs a database with an active Admin and an active Job; all is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create temp table who as select id from valtrim.app_users where is_active and role::text = 'ADMIN' order by id limit 1;
create temp table picked as select id as job_id from valtrim.jobs where is_active order by id limit 1;
select set_config('request.jwt.claims', jsonb_build_object('sub', id, 'role', 'authenticated')::text, true) from who;
create function pg_temp.change(p_changes jsonb) returns jsonb language sql as $$
  select valtrim.apply_plan_option_changes((select job_id from picked), p_changes)
$$;
create function pg_temp.id(p_code text) returns bigint language sql as $$
  select id from valtrim.plans where job_id = (select job_id from picked) and code = p_code
$$;
create function pg_temp.plan(p_id bigint) returns text language sql as $$
  select code || case when is_active then '' else ' off' end from valtrim.plans where id = p_id
$$;

select pg_temp.change('{"new_plans":[{"code":"T114A"},{"code":"T114B"},{"code":"T114C"}]}');
create temp table ids as select pg_temp.id('T114A') as a, pg_temp.id('T114B') as b, pg_temp.id('T114C') as c;
select valtrim.set_plan_price((select a from ids), 6971, null);
select valtrim.deactivate_job_plan((select a from ids));

-- Renaming ---------------------------------------------------------------------------------------
select lives_ok($$ update valtrim.plans set code = 'T114A', name = 'T114A' where id = (select b from ids) $$, 'A Plan takes the code of a deleted one (the form)');
select is((select pg_temp.plan(b) || ' / ' || pg_temp.plan(a) from ids), (select 'T114A / T114A (DELETED ' || a || ') off' from ids), 'The deleted one gives it up and stays deleted');
select throws_ok($$ update valtrim.plans set code = 'T114A' where id = (select c from ids) $$, '23505', null, 'An active Plan does not give up its code');

select valtrim.deactivate_job_plan((select b from ids));
select lives_ok($$ select pg_temp.change(jsonb_build_object('plan_updates', jsonb_build_array(jsonb_build_object('id', (select c from ids), 'code', 't114a', 'name', '')))) $$, 'Also in the bulk edit');
select is((select pg_temp.plan(c) from ids), 'T114A', 'With its code');
select is((select count(*) from valtrim.plans where job_id = (select job_id from picked) and code like 'T114A (DELETED %)'), 2::bigint, 'Two deleted ones with that code do not clash');

select pg_temp.change('{"new_plans":[{"code":"T114D"}]}');
select lives_ok($$ select pg_temp.change(jsonb_build_object('deleted_plans', jsonb_build_array(pg_temp.id('T114A')),
  'plan_updates', jsonb_build_array(jsonb_build_object('id', pg_temp.id('T114D'), 'code', 'T114A', 'name', '')))) $$, 'One is deleted and another takes its code in the same save');

select pg_temp.change('{"new_plans":[{"code":"T114-0123456789012345678901234567890123"}]}');
create temp table long as select pg_temp.id('T114-0123456789012345678901234567890123') as id;
select valtrim.deactivate_job_plan((select id from long));
select lives_ok($$ update valtrim.plans set code = 'T114-0123456789012345678901234567890123' where id = pg_temp.id('T114A') $$, 'A long code fits');
select ok((select length(code) <= 40 and code like '% (DELETED ' || id || ')' from valtrim.plans where id = (select id from long)), 'And says it is deleted');

-- Adding ------------------------------------------------------------------------------------------
select pg_temp.change('{"new_plans":[{"code":"T114E"}]}');
create temp table back as select pg_temp.id('T114E') as id;
select valtrim.set_plan_price((select id from back), 6971, null);
select valtrim.deactivate_job_plan((select id from back));
select is(pg_temp.change('{"new_plans":[{"code":"T114E"}]}') ->> 'plans_restored', '1', 'Adding a deleted code brings that Plan back');
select is((select pg_temp.plan(id) from back), 'T114E', 'The same Plan');

select valtrim.deactivate_job_plan((select id from back));
insert into valtrim.price_list_imports (id, job_id, status, method, files, result, created_by)
select '00000000-0000-4000-8000-000000000114', (select job_id from picked), 'needs_review', 'code', '[]',
  '{"rows":[{"kind":"plan","plan":"T114E","price":"7100.00"},{"kind":"option","plan":"T114E","option":"AA1","description":"Sample","price":"12.00"}]}', id from who;
select lives_ok($$ select valtrim.apply_price_list_import('00000000-0000-4000-8000-000000000114', '{}', false) $$, 'The import of a price list with a deleted code goes in');
select is((select pg_temp.plan(id) from back) || ' ' || (select base_price from valtrim.plan_prices where plan_id = (select id from back) and effective_to is null), 'T114E 7100.00', 'With the price of the documents, not the old one');

select ok(not has_function_privilege('authenticated', 'private.release_deleted_plan_code()', 'execute'), 'The trigger is not called on its own');
select * from finish();
rollback;
