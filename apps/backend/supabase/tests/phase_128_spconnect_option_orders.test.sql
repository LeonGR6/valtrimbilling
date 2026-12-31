-- The orders of Hyphen for the page Options (20270108137620): Scheduling gets the ones of a Lot and approves them, and
-- nothing else. The messages are made up and all is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(14);

create temp table who as select
  (select id from valtrim.app_users where role = 'ADMIN' and is_active order by id limit 1) as admin,
  (select id from valtrim.app_users where role = 'SCHEDULING' and is_active and coalesce(extra_roles, '{}')::text[] = '{}' order by id limit 1) as scheduling,
  (select id from valtrim.app_users where role = 'PROJECT_MANAGEMENT' and is_active and coalesce(extra_roles, '{}')::text[] = '{}' order by id limit 1) as planning;
create function pg_temp.be(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true) $$;

insert into valtrim.spconnect_messages (environment, kind, order_id, purpose, body_sha256, payload)
select 'UAT', 'GOODS_RECEIPT', number, 'Other', encode(extensions.digest(gen_random_uuid()::text, 'sha256'), 'hex'),
  jsonb_build_object('header', jsonb_build_object('buyerOrderNumber', 'TEST-' || number), 'items', '[]'::jsonb)
from (values (990201), (990202)) sample (number);
update valtrim.spconnect_orders set lot = '0044', lot_id = null where environment = 'UAT' and order_id = 990201;
update valtrim.spconnect_orders set lot = null, lot_id = null where environment = 'UAT' and order_id = 990202;
create temp table sent as select id, order_id from valtrim.spconnect_messages where environment = 'UAT' and order_id in (990201, 990202);
grant select on sent to authenticated;
create function pg_temp.has(p_list jsonb, p_order bigint) returns boolean language sql as $$
  select exists (select 1 from jsonb_array_elements(p_list) item where (item ->> 'order_id')::bigint = p_order) $$;

select ok(not has_function_privilege('anon', 'valtrim.spconnect_option_orders(text)', 'execute')
  and not has_function_privilege('anon', 'valtrim.spconnect_option_orders_approve(bigint[])', 'execute'), 'Nothing without signing in');
select ok(not has_function_privilege('authenticated', 'private.spconnect_activity_of(text,boolean)', 'execute'), 'What asks nothing is closed');

select pg_temp.be((select planning from who));
select throws_ok($$ select valtrim.spconnect_option_orders('UAT') $$, '42501', null, 'Not for every role');
select throws_ok($$ select valtrim.spconnect_option_orders_approve(array[1]) $$, '42501', null, 'Nor to approve');

select pg_temp.be((select scheduling from who));
select ok(pg_temp.has(valtrim.spconnect_option_orders('UAT') -> 'orders', 990201), 'Scheduling reads the orders of a Lot');
select ok(pg_temp.has(valtrim.spconnect_option_orders('UAT') -> 'messages', 990201), 'and their messages');
select ok(not pg_temp.has(valtrim.spconnect_option_orders('UAT') -> 'orders', 990202), 'An order without a Lot is not told');
select ok(not pg_temp.has(valtrim.spconnect_option_orders('UAT') -> 'messages', 990202), 'nor its messages');
select throws_ok($$ select valtrim.spconnect_activity('UAT') $$, '42501', null, 'The rest of Hyphen stays closed');
select throws_ok($$ select valtrim.spconnect_messages_approve(array[1]) $$, '42501', null, 'also to approve');
select throws_ok($$ select valtrim.spconnect_option_orders_approve((select array_agg(id) from sent)) $$, '42501', null, 'One without a Lot stops them all');
select is(valtrim.spconnect_option_orders_approve((select array_agg(id) from sent where order_id = 990201)), 1, 'The one of a Lot is approved');
select is((select reviewed_by from valtrim.spconnect_messages where id = (select id from sent where order_id = 990201)), (select scheduling from who), 'with who did it');

select pg_temp.be((select admin from who));
select ok(pg_temp.has(valtrim.spconnect_activity('UAT') -> 'messages', 990202), 'Admins still read everything');

select * from finish();
rollback;
