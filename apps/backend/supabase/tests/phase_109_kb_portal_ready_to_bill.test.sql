-- Ready to bill at KB Home (20270108137100): which Lots and Draws are proposed, and to whom.
-- Needs a copy of production like phase_105. The orders are invented; all is rolled back.
begin;

create extension if not exists pgtap with schema extensions;

select plan(15);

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

-- The lines of the Lot go, so its Draws are not billed.
alter table valtrim.package_draws disable trigger user;
alter table valtrim.package_options disable trigger user;
create temp table old_line as select * from valtrim.package_draws where lot_id = (select lot_id from picked) order by draw_number limit 1;
delete from valtrim.package_options where billing_lot_id = (select lot_id from picked) or lot_id = (select lot_id from picked);
delete from valtrim.package_draws where lot_id = (select lot_id from picked);

create function pg_temp.answer() returns jsonb language sql as $$ select valtrim.kb_portal_ready_to_bill() $$;
create function pg_temp.draws() returns text language sql as $$
  select string_agg(r ->> 'draw', ',' order by r ->> 'draw') from jsonb_array_elements(pg_temp.answer() -> 'ready') r
$$;

select ok(not has_function_privilege('anon', 'valtrim.kb_portal_ready_to_bill()', 'execute'), 'Not without signing in');
create function pg_temp.allowed(p_role text) returns boolean language plpgsql as $$
begin
  update valtrim.app_users set role = p_role::valtrim.app_role where id = (select other_id from who);
  perform pg_temp.be((select other_id from who));
  perform valtrim.kb_portal_ready_to_bill();
  return true;
exception when insufficient_privilege then return false;
end;
$$;
select ok(pg_temp.allowed('ACCOUNTING') and pg_temp.allowed('DRAW_INVOICE'), 'Who invoices sees it');
select ok(not pg_temp.allowed('SCHEDULING') and not pg_temp.allowed('PROJECT_MANAGEMENT'), 'The others do not');

select pg_temp.be((select admin_id from who));
select is(pg_temp.answer(), '{"ready": [], "waiting": {"draws": 0, "amount": 0}}'::jsonb, 'Nothing without KB Home');

insert into valtrim.kb_portal_communities (division, community_id, name, job_id, job_chosen_by, first_read_at, last_read_at)
select '3022', '999001', 'Sample Oaks - 999', job_id, (select admin_id from who), now(), now() from picked;
insert into valtrim.kb_portal_orders (order_number, division, community_id, lot, lot_key, description, type, amount, pay_sequence, current_sequence)
select n, '3022', '999001', lot_key, lot_key, 'Sample ' || n, t, a, s, '500'
from picked cross join lateral (values
  ('990000001', 'Field PO', 250::numeric, '300'), ('990000002', 'Work Order', 600, '300'),
  ('990000003', 'Work Order', 200, '500'), ('990000004', 'Work Order', 210, '880'), ('990000005', 'Work Order', 10, '777')
) as v(n, t, a, s);

select is(pg_temp.draws(), '1,2', 'The Draws the house reached, not the next one nor an unknown one');
select is((pg_temp.answer() #>> '{ready,0,amount}')::numeric, 600::numeric, 'For the amount of the Work Orders');
select is(pg_temp.answer() -> 'waiting', '{"draws": 1, "amount": 210.00}'::jsonb, 'The rest waits');

update valtrim.kb_portal_orders set current_sequence = '' where order_number = '990000003';
select is(pg_temp.draws(), '1', 'An unknown stage is not a yes');
update valtrim.kb_portal_orders set current_sequence = '500', gone_at = now() where order_number = '990000003';
select is(pg_temp.draws(), '1', 'An order taken back is not billed');
update valtrim.kb_portal_orders set gone_at = null where order_number = '990000003';

insert into valtrim.kb_portal_orders (order_number, division, community_id, lot, lot_key, description, type, amount, pay_sequence, current_sequence)
select '990000006', '3022', '999001', lot_key, lot_key, 'Sample credit', 'Work Order', -600, '300', '500' from picked;
select is(pg_temp.draws(), '2', 'A Draw KB Home cancelled with a credit is not billed');
delete from valtrim.kb_portal_orders where order_number = '990000006';

select ok((select count(*) = 1 from old_line), 'The Lot had a billed Draw to try with');
insert into valtrim.package_draws select * from old_line;
select ok(position((select draw_number::text from old_line) in coalesce(pg_temp.draws(), '')) = 0, 'A Draw in a Package is not proposed again');
delete from valtrim.package_draws where lot_id = (select lot_id from picked);

update valtrim.kb_portal_communities set last_error_code = 'PORTAL_UNAVAILABLE' where community_id = '999001';
select is(pg_temp.answer() #>> '{ready,0,readFailed}', 'true', 'A failed read is told');
update valtrim.kb_portal_communities set job_id = null where community_id = '999001';
select is(pg_temp.draws(), null, 'Nothing without the Job');
select ok(has_function_privilege('authenticated', 'valtrim.kb_portal_ready_to_bill()', 'execute')
  and not has_function_privilege('authenticated', 'private.kb_portal_stage_reached(text, text)', 'execute'), 'Only the function of the page is open');

select * from finish();
rollback;
