-- The page Options for KB Home (20270108137610): who may use it, what KB Home took back, what is already billed, and what a
-- person left as it is. Needs a copy of production like phase_105. The orders are invented; all is rolled back.
begin;

create extension if not exists pgtap with schema extensions;

select plan(20);

create temp table who as
select
  (select id from valtrim.app_users u where u.is_active and u.role::text = 'ADMIN' limit 1) as admin_id,
  (select id from valtrim.app_users u where u.is_active and u.role::text <> 'ADMIN' and cardinality(u.extra_roles) = 0 limit 1) as other_id;
create function pg_temp.be(p_id uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_id, 'role', 'authenticated')::text, true)
$$;

delete from valtrim.kb_portal_order_changes;
delete from valtrim.kb_portal_order_files;

-- A Lot of Inland Empire with one priced Option, on Draw 3, that nobody billed.
create temp table picked as
select lot.id as lot_id, lot.job_id, private.spconnect_lot_key(lot.lot_number) as lot_key, upper(o.code) as code
from valtrim.lots lot
join valtrim.jobs job on job.id = lot.job_id
join valtrim.kb_portal_divisions division on division.builder_id = job.builder_id and division.code = '3022'
join valtrim.billing_setup_versions setup on setup.id = job.billing_setup_version_id
  and setup.options_billing_draw_number = 3 and not setup.separate_hardware_price
join valtrim.lot_options lo on lo.lot_id = lot.id
join valtrim.plan_options o on o.id = lo.option_id
join valtrim.option_prices price on price.id = lo.option_price_id and price.price > 1
where not lot.is_utility_building
  and not exists (select 1 from valtrim.package_draws cell where cell.lot_id = lot.id)
  and not exists (select 1 from valtrim.package_options unit where unit.lot_id = lot.id)
  and (select count(*) from valtrim.lots other where other.job_id = lot.job_id and private.spconnect_lot_key(other.lot_number) = private.spconnect_lot_key(lot.lot_number)) = 1
order by lot.id, o.code limit 1;
select is((select count(*)::integer from picked), 1, 'The copy has what the tests need');

delete from valtrim.kb_portal_orders o using picked where o.lot_key = picked.lot_key
  and (o.division, o.community_id) in (select division, community_id from valtrim.kb_portal_communities c where c.job_id = picked.job_id);
insert into valtrim.kb_portal_communities (division, community_id, name, job_id, first_read_at, last_read_at)
select '3022', '999001', 'Sample Oaks - 177', job_id, now(), now() from picked;

create function pg_temp.place_order(p_number text) returns void language sql as $$
  insert into valtrim.kb_portal_orders (order_number, division, community_id, lot, lot_key, tract, address, description, type, amount, date_sent, current_sequence, pay_sequence)
  select p_number, '3022', '999001', lot_key, lot_key, '1', '1 Sample Way', 'Sample Draw', 'Work Order', 100, '2026-12-01', '880', '880' from picked
$$;
create function pg_temp.pdf(p_number text, p_options jsonb, p_at timestamptz default now()) returns void language sql as $$
  insert into valtrim.kb_portal_order_files (order_number, storage_path, content_sha256, size_bytes, page_count, status, content, fetched_at, checked_at)
  values (p_number, '3022/' || p_number || '/' || gen_random_uuid() || '.pdf', repeat('a', 64), 1, 1, 'READ',
    jsonb_build_object('orderNumber', p_number, 'baseCents', 10000, 'totalCents', 10000, 'options', p_options), p_at, now())
$$;
create function pg_temp.item(p_code text, p_cents integer) returns jsonb language sql as $$
  select jsonb_build_object('code', p_code, 'name', 'Sample ' || p_code, 'quantity', 1, 'amountCents', p_cents)
$$;
create function pg_temp.lot() returns jsonb language sql as $$
  select entry from jsonb_array_elements(valtrim.kb_portal_option_review()) entry where entry ->> 'communityId' = '999001'
$$;
create function pg_temp.codes(p_list jsonb) returns text language sql as $$
  select string_agg(item ->> 'code', ',' order by item ->> 'code') from jsonb_array_elements(p_list) item
$$;

-- ---------------------------------------------------------------- Who may do what

select ok(not has_function_privilege('anon', 'valtrim.kb_portal_option_review()', 'execute')
  and not has_function_privilege('anon', 'valtrim.set_kb_portal_options_seen(jsonb,boolean)', 'execute'), 'Nothing without signing in');
select ok(not has_table_privilege('authenticated', 'valtrim.kb_portal_option_seen', 'select'), 'The table is closed');
update valtrim.app_users set role = 'PROJECT_MANAGEMENT' where id = (select other_id from who);
select pg_temp.be((select other_id from who));
select throws_ok($$ select valtrim.kb_portal_option_review() $$, '42501', null, 'Not for every role');
select throws_ok($$ select valtrim.set_kb_portal_options_seen('[{}]') $$, '42501', null, 'Nor to decide');
update valtrim.app_users set role = 'SCHEDULING' where id = (select other_id from who);
select lives_ok($$ select valtrim.kb_portal_option_review() $$, 'Scheduling sees the Options');
select throws_ok($$ select valtrim.kb_portal_lot_list() $$, '42501', null, 'And nothing else of KB Orders');
select pg_temp.be((select admin_id from who));

-- ---------------------------------------------------------------- What KB Home took back

select pg_temp.place_order('900000003');
select is(pg_temp.lot() ->> 'state', 'PENDING', 'Without its PDF nothing is said');
select pg_temp.pdf('900000003', jsonb_build_array(pg_temp.item((select code from picked), 5000), pg_temp.item('SAMPLE-1', 700)), now() - interval '2 days');
select is(pg_temp.lot() ->> 'state', 'READY', 'With its PDF both sides are compared');
select is(pg_temp.lot() -> 'before', '[]'::jsonb, 'Nothing was taken back yet');

select pg_temp.pdf('900000003', jsonb_build_array(pg_temp.item('SAMPLE-1', 700)));
select is(pg_temp.codes(pg_temp.lot() -> 'before'), (select code from picked), 'The newer PDF does not have it: it was taken back');
select is(pg_temp.lot() #>> '{before,0,orderGone}', 'false', 'Its order is still there');

update valtrim.kb_portal_orders set gone_at = now() where order_number = '900000003';
select is(pg_temp.lot() ->> 'state', 'GONE', 'The whole order was taken back');
select is(pg_temp.codes(pg_temp.lot() -> 'before'), (select string_agg(code, ',' order by code) from (select code from picked union select 'SAMPLE-1') both_sides), 'And everything it had with it');

select pg_temp.place_order('900000004');
select is(pg_temp.lot() -> 'before', '[]'::jsonb, 'A new order without its PDF: not known yet');
select pg_temp.pdf('900000004', jsonb_build_array(pg_temp.item((select code from picked), 5000)));
select is(pg_temp.codes(pg_temp.lot() -> 'before'), 'SAMPLE-1', 'What the new order brings again was not taken back');

-- ---------------------------------------------------------------- What a person decides

create temp table choice as select jsonb_build_array(jsonb_build_object('division', '3022', 'communityId', '999001', 'lotKey', lot_key, 'code', 'sample-1', 'said', 'first')) as items from picked;
select is(valtrim.set_kb_portal_options_seen((select items from choice)), 1, 'One is left as it is');
select is(pg_temp.lot() #>> '{seen,0,said}', 'first', 'With what the person saw');
select valtrim.set_kb_portal_options_seen((select jsonb_set(items, '{0,said}', '"second"') from choice));
select is(pg_temp.lot() #>> '{seen,0,said}', 'second', 'Seen again, the last one counts');
select valtrim.set_kb_portal_options_seen((select items from choice), false);
select is(pg_temp.lot() -> 'seen', '[]'::jsonb, 'It can ask again');

select * from finish();
rollback;
