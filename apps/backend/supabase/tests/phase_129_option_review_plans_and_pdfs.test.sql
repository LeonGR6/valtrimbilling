-- Scheduling in the page Options (20270108137630): it adds to a Plan the Option it lacks, opens the PDFs of the orders
-- with Options, and edits nothing else of a Plan. Needs a copy of production with KB PDFs. All is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(18);

create temp table who as select
  (select id from valtrim.app_users where role = 'SCHEDULING' and is_active and coalesce(extra_roles, '{}')::text[] = '{}' order by id limit 1) as scheduling,
  (select id from valtrim.app_users where role = 'CUSTOMER_SERVICE' and is_active and coalesce(extra_roles, '{}')::text[] = '{}' order by id limit 1) as other;
create temp table sample as
select plan.id as plan_id, option.id as option_id, option.code from valtrim.plans plan
join valtrim.jobs job on job.id = plan.job_id and job.is_active
join valtrim.plan_options option on option.plan_id = plan.id and option.is_active where plan.is_active order by plan.id, option.id limit 1;
create temp table orders as select
  (select version.order_number from private.kb_portal_option_versions() version order by 1 limit 1) as with_options,
  (select o.order_number from valtrim.kb_portal_orders o where not private.kb_portal_order_has_options(o.order_number) order by 1 limit 1) as without;
create temp table files as select (select storage_path from valtrim.kb_portal_order_files f, orders where f.order_number = orders.with_options limit 1) as path;
insert into storage.objects (bucket_id, name) select 'kb-portal-orders', path from files
where not exists (select 1 from storage.objects o where o.bucket_id = 'kb-portal-orders' and o.name = files.path);
insert into storage.objects (bucket_id, name) values ('kb-portal-orders', '3022/0/sample.pdf');
grant select on sample, orders, files to authenticated;
create function pg_temp.be(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true) $$;

select ok((select option_id from sample) is not null and (select with_options is not null and without is not null from orders), 'The copy has what the tests need');
select ok(not has_function_privilege('anon', 'valtrim.add_reviewed_plan_option(bigint,text,text,numeric)', 'execute'), 'Nothing without signing in');

select pg_temp.be((select other from who));
set local role authenticated;
select throws_ok($$ select valtrim.add_reviewed_plan_option((select plan_id from sample), 'SAMPLE-1', 'Sample', 5) $$, '42501', null, 'Not for every role');
select throws_ok($$ select valtrim.kb_portal_order_file((select with_options from orders)) $$, '42501', null, 'Nor the orders');
select is((select count(*)::integer from storage.objects where bucket_id = 'kb-portal-orders'), 0, 'nor their files');
reset role;

select pg_temp.be((select scheduling from who));
set local role authenticated;
select lives_ok($$ select valtrim.add_reviewed_plan_option((select plan_id from sample), ' sample-1 ', 'Sample Option', -12.50) $$, 'Scheduling adds an Option, also a credit');
select is((select code || '|' || name || '|' || is_active from valtrim.plan_options where plan_id = (select plan_id from sample) and code = 'SAMPLE-1'), 'SAMPLE-1|Sample Option|true', 'with its code and name');
select is((select created_by from valtrim.plan_options where plan_id = (select plan_id from sample) and code = 'SAMPLE-1'), (select auth.uid()), 'and who added it');
select is((select price.price from valtrim.option_prices price join valtrim.plan_options o on o.id = price.option_id where o.plan_id = (select plan_id from sample) and o.code = 'SAMPLE-1' and price.effective_to is null), -12.50, 'and its price');
select throws_ok($$ select valtrim.add_reviewed_plan_option((select plan_id from sample), 'Sample-1', 'Again', 5) $$, '23505', null, 'Not twice');
select throws_ok($$ select valtrim.add_reviewed_plan_option((select plan_id from sample), 'SAMPLE-2', 'Sample', 5.555) $$, '23514', null, 'Not with half a cent');
select throws_ok($$ select valtrim.add_reviewed_plan_option(-1, 'SAMPLE-2', 'Sample', 5) $$, '23503', null, 'Not without a Plan');
select throws_ok($$ select valtrim.set_option_price((select option_id from sample), 5, false) $$, '42501', null, 'The price of the others is not of Scheduling');
select throws_ok($$ insert into valtrim.plan_options (plan_id, code, name) select plan_id, 'SAMPLE-3', 'Sample' from sample $$, '42501', null, 'nor to write in a Plan by another way');

select is(valtrim.kb_portal_order_file((select with_options from orders)) ->> 'canDownload', 'false', 'It opens an order with Options, and does not ask KB Home');
select throws_ok($$ select valtrim.kb_portal_order_file((select without from orders)) $$, '42501', null, 'Not the other orders');
select is((select count(*)::integer from storage.objects where bucket_id = 'kb-portal-orders' and name = (select path from files)), 1, 'It opens its PDF');
select is((select count(*)::integer from storage.objects where bucket_id = 'kb-portal-orders' and name = '3022/0/sample.pdf'), 0, 'and not the others');

select * from finish();
rollback;
