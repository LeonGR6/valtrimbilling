-- The KB Home orders next to a Draw Package (20270107122500): who may read them, and what each case answers.
-- Needs a copy of production like phase_105. The orders are invented; all is rolled back.
begin;

create extension if not exists pgtap with schema extensions;

select plan(25);

create temp table who as
select
  (select id from valtrim.app_users u where u.is_active and u.role::text = 'ADMIN' limit 1) as admin_id,
  (select id from valtrim.app_users u where u.is_active and u.role::text <> 'ADMIN' and cardinality(u.extra_roles) = 0 limit 1) as other_id;
create function pg_temp.be(p_id uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_id, 'role', 'authenticated')::text, true)
$$;

delete from valtrim.kb_portal_notice_items;
delete from valtrim.kb_portal_notices;
delete from valtrim.kb_portal_rules;
delete from valtrim.kb_portal_lot_checks;
delete from valtrim.kb_portal_order_changes;
delete from valtrim.kb_portal_order_files;
delete from valtrim.kb_portal_file_runs;
delete from valtrim.kb_portal_orders;
delete from valtrim.kb_portal_communities;
delete from valtrim.kb_portal_runs;

create temp table picked as
select lot.id as lot_id, lot.job_id, private.spconnect_lot_key(lot.lot_number) as lot_key, price.base_price
from valtrim.lots lot
join valtrim.jobs job on job.id = lot.job_id and job.is_active
join valtrim.kb_portal_divisions division on division.builder_id = job.builder_id and division.code = '3022'
join valtrim.billing_setup_versions setup on setup.id = job.billing_setup_version_id
  and setup.options_billing_draw_number = 3 and not setup.separate_hardware_price
join valtrim.plan_prices price on price.id = lot.plan_price_id
where not lot.is_utility_building
  and not exists (select 1 from valtrim.lot_options lo where lo.lot_id = lot.id and lo.option_price_id is null)
  and (select string_agg(percentage::integer::text, '/' order by draw_number)
       from valtrim.billing_draws where setup_version_id = setup.id) = '60/20/20'
order by lot.id limit 1;

create function pg_temp.answer() returns jsonb language sql as $$ select valtrim.kb_portal_package_orders((select job_id from picked)) $$;
create function pg_temp.lot() returns jsonb language sql as $$
  select l from jsonb_array_elements(pg_temp.answer() -> 'lots') l where (l ->> 'lotId')::bigint = (select lot_id from picked)
$$;
create function pg_temp.an_order(p_number text) returns jsonb language sql as $$
  select o from jsonb_array_elements(pg_temp.lot() -> 'orders') o where o ->> 'orderNumber' = p_number
$$;

-- ---------------------------------------------------------------- Permissions

select ok(not has_function_privilege('anon', 'valtrim.kb_portal_package_orders(bigint)', 'execute'), 'Not without signing in');

create function pg_temp.allowed(p_role text) returns boolean language plpgsql as $$
begin
  update valtrim.app_users set role = p_role::valtrim.app_role where id = (select other_id from who);
  perform pg_temp.be((select other_id from who));
  perform valtrim.kb_portal_package_orders(1);
  return true;
exception when insufficient_privilege then return false;
end;
$$;
select ok(pg_temp.allowed('ACCOUNTING'), 'Accounting compares');
select ok(pg_temp.allowed('DRAW_INVOICE'), 'Draw & Invoice compares');
select ok(not pg_temp.allowed('SCHEDULING'), 'Scheduling does not');
select ok(not pg_temp.allowed('PROJECT_MANAGEMENT'), 'A Project Manager does not');

-- ------------------------------------------------------------------- The states

select pg_temp.be((select admin_id from who));
select is(pg_temp.answer(), null, 'Nothing while KB Home was never read');

insert into valtrim.kb_portal_communities (division, community_id, name, first_read_at, last_read_at)
values ('3022', '999002', 'Sample Pines - 998', now(), now());
select is(pg_temp.answer() ->> 'state', 'NOT_LINKED', 'No community is this Job');
select is(valtrim.kb_portal_package_orders((
  select min(j.id) from valtrim.jobs j where j.builder_id not in (select builder_id from valtrim.kb_portal_divisions where builder_id is not null)
)), null, 'Nothing for another Builder');

insert into valtrim.kb_portal_communities (division, community_id, name, job_id, job_chosen_by)
select '3022', '999001', 'Sample Oaks - 999', job_id, (select admin_id from who) from picked;
select is(pg_temp.answer() ->> 'state', 'NOT_READ', 'Linked, but never read');

update valtrim.kb_portal_communities set first_read_at = now(), last_read_at = now() - interval '1 hour' where community_id = '999001';
select is(pg_temp.answer() ->> 'state', 'READY', 'Read: it can be compared');
select is(pg_temp.lot() -> 'orders', '[]'::jsonb, 'A Lot without orders is there');

-- ------------------------------------------------------------------- The orders

insert into valtrim.kb_portal_orders (order_number, division, community_id, lot, lot_key, description, type, amount, pay_sequence, attention, gone_at)
select n, '3022', '999001', lot_key, lot_key, 'Sample ' || n, t, a, s, x, g
from picked cross join lateral (values
  ('990000001', 'Field PO', 250::numeric, '', 'NEW', null::timestamptz),
  ('990000002', 'Work Order', round(base_price * 0.6) - 40, '300', 'CHANGED', null),
  ('990000003', 'Work Order', round(base_price * 0.2), '500', 'GONE', now()),
  ('990000004', 'Work Order', 10, '777', null, null)
) as v(n, t, a, s, x, g);
insert into valtrim.kb_portal_order_changes (order_number, kind, fields) values
  ('990000002', 'CHANGED', '{"amount":{"from":111,"to":112}}'), ('990000002', 'CHANGED', '{"address":{"from":"a","to":"b"}}');

select is(jsonb_array_length(pg_temp.lot() -> 'orders'), 3, 'Work Orders only');
select is(pg_temp.an_order('990000002') ->> 'draw', '1', 'With their Draw');
select is(pg_temp.an_order('990000002') ->> 'changedFrom', '111', 'And the amount before');
select ok(pg_temp.an_order('990000003') ->> 'goneAt' is not null, 'An order taken back is told');
select is(pg_temp.an_order('990000004') ->> 'draw', null, 'An unknown Draw stays unknown');
select is((pg_temp.lot() #>> '{expected,0,amount}')::numeric, (select round(base_price * 0.6, 2) from picked), 'With what Valtrim expects');

select is(pg_temp.an_order('990000002') ->> 'reached', null, 'Without a stage nothing is said');
update valtrim.kb_portal_orders set current_sequence = '299' where order_number = '990000002';
select is(pg_temp.an_order('990000002') ->> 'reached', 'false', 'The house is not there yet');
update valtrim.kb_portal_orders set current_sequence = '300' where order_number = '990000002';
select is(pg_temp.an_order('990000002') ->> 'reached', 'true', 'The house reached the stage');

update valtrim.kb_portal_orders set reviewed_at = now(), attention = null where order_number = '990000002';
select is(pg_temp.an_order('990000002') ->> 'changedFrom', null, 'A reviewed change is not told again');

-- ------------------------------------------------------------- What was accepted

select is(pg_temp.lot() -> 'accepted', 'null'::jsonb, 'Nobody looked at it');
delete from valtrim.kb_portal_orders where order_number = '990000004';
select valtrim.check_kb_portal_lot('3022', '999001', (select lot_key from picked), true, 'Agreed');
select is(pg_temp.lot() #>> '{accepted,note}', 'Agreed', 'A checked difference comes with its note');
update valtrim.kb_portal_orders set amount = amount - 5 where order_number = '990000002';
select is(pg_temp.lot() -> 'accepted', 'null'::jsonb, 'Until the amount changes');

update valtrim.kb_portal_communities set last_error_code = 'PORTAL_UNAVAILABLE' where community_id = '999001';
select is(pg_temp.answer() ->> 'readFailed', 'true', 'A failed read is told');

select * from finish();
rollback;
