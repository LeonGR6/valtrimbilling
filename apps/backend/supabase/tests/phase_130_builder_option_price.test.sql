-- "Use the builder's price" of the page Options (20270108137640): the same as changing it by hand in Plan Pricing. The
-- Plan and the approved Lot take it, and the other Lots and what is invoiced stay as they were. Needs a copy of production. All is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(21);

create temp table who as select
  (select id from valtrim.app_users where role = 'SCHEDULING' and is_active and coalesce(extra_roles, '{}')::text[] = '{}' order by id limit 1) as scheduling,
  (select id from valtrim.app_users where role = 'CUSTOMER_SERVICE' and is_active and coalesce(extra_roles, '{}')::text[] = '{}' order by id limit 1) as other;
-- An Option two Lots of one Phase have, that nobody billed.
create temp table sample as
select one.lot_id, two.lot_id as other_lot, one.option_id, one.plan_id, price.price
from valtrim.lot_options one
join valtrim.lots lot on lot.id = one.lot_id
join valtrim.phases phase on phase.id = lot.phase_id and phase.is_active
join valtrim.jobs job on job.id = lot.job_id and job.is_active
join valtrim.option_prices price on price.id = one.option_price_id and price.effective_to is null and not price.is_not_applicable
join valtrim.lot_options two on two.option_id = one.option_id and two.lot_id <> one.lot_id and two.option_price_id = one.option_price_id
join valtrim.lots two_lot on two_lot.id = two.lot_id and two_lot.phase_id = lot.phase_id
where not exists (select 1 from valtrim.package_options unit where unit.lot_id in (one.lot_id, two.lot_id) and unit.option_id = one.option_id)
order by one.lot_id, two.lot_id, one.option_id limit 1;
create temp table billed as
select unit.lot_id, unit.option_id, unit.package_id, price.price from valtrim.package_options unit
join valtrim.draw_packages package on package.id = unit.package_id and package.voided_at is null and package.package_type = 'DRAW' and package.workflow_status = 'AWAITING_PAYMENT'
join valtrim.lot_options selected on selected.lot_id = unit.lot_id and selected.option_id = unit.option_id
join valtrim.lots lot on lot.id = unit.lot_id join valtrim.phases phase on phase.id = lot.phase_id and phase.is_active
join valtrim.jobs job on job.id = lot.job_id and job.is_active
join valtrim.option_prices price on price.id = selected.option_price_id and price.effective_to is null and not price.is_not_applicable
where not exists (select 1 from valtrim.package_price_differences owed where owed.package_id = package.id)
order by unit.package_id, unit.lot_id, unit.option_id limit 1;
create function pg_temp.be(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true) $$;
create function pg_temp.item(p_price numeric, p_from numeric default null) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('lot_id', lot_id, 'option_id', option_id, 'price', p_price, 'from', p_from))) from sample $$;
create function pg_temp.price_of(p_lot bigint) returns numeric language sql as $$
  select price.price from valtrim.lot_options selected join valtrim.option_prices price on price.id = selected.option_price_id
  where selected.lot_id = p_lot and selected.option_id = (select option_id from sample) $$;

select ok((select count(*) from sample) = 1 and (select count(*) from billed) = 1, 'The copy has what the tests need');
select ok(not has_function_privilege('anon', 'valtrim.use_builder_option_price(jsonb,text)', 'execute')
  and not has_function_privilege('authenticated', 'private.write_option_price(bigint,numeric,boolean)', 'execute'), 'Nothing without asking who');
select pg_temp.be((select other from who));
select throws_ok($$ select valtrim.use_builder_option_price(pg_temp.item(5), 'Sample') $$, '42501', null, 'Not for every role');

select pg_temp.be((select scheduling from who));
select throws_ok($$ select valtrim.set_option_price((select option_id from sample), 5, false) $$, '42501', null, 'Scheduling does not write prices by hand');
select throws_ok($$ select valtrim.use_builder_option_price((select jsonb_build_array(jsonb_build_object('lot_id', lot_id, 'option_id', option_id, 'price', 5), jsonb_build_object('lot_id', other_lot, 'option_id', option_id, 'price', 6)) from sample), 'Sample') $$, '23514', null, 'Not two prices for one Option');
select is(valtrim.use_builder_option_price(pg_temp.item((select price + 3 from sample), (select price from sample)), 'Sample reason'), '{"kept": [], "packages": [], "differences": []}'::jsonb, 'It takes the price of the builder');
select is((select price from valtrim.option_prices where option_id = (select option_id from sample) and effective_to is null), (select price + 3 from sample), 'The Plan has it');
select is(pg_temp.price_of((select lot_id from sample)), (select price + 3 from sample), 'and the Lot');
select is(pg_temp.price_of((select other_lot from sample)), (select price from sample), 'The other Lot keeps its own');
select is((select previous_amount || '>' || new_amount || '|' || recalculation.reason from valtrim.phase_price_recalculation_lines line
  join valtrim.phase_price_recalculations recalculation on recalculation.id = line.recalculation_id order by line.id desc limit 1),
  (select price || '>' || (price + 3) || '|Sample reason' from sample), 'It is recorded, with who and why');
select throws_ok($$ select valtrim.use_builder_option_price(pg_temp.item(5, (select price from sample)), 'Sample') $$, '40001', null, 'Not over a price nobody saw');
select lives_ok($$ select valtrim.use_builder_option_price(jsonb_set(pg_temp.item((select price + 3 from sample)), '{0,lot_id}', to_jsonb((select other_lot from sample))), 'Sample') $$, 'The other Lot can take it later');
select is(pg_temp.price_of((select other_lot from sample)), (select price + 3 from sample), 'and has it');

-- An invoiced Package does what it does when the price is changed by hand: it keeps its amount, and owes the difference.
create temp table before as select jsonb_agg(to_jsonb(unit) order by unit.option_id, unit.unit_no) as units, (select net_amount from valtrim.invoices i where i.package_id = (select package_id from billed)) as net
from valtrim.package_options unit where unit.package_id = (select package_id from billed);
create temp table answer as select valtrim.use_builder_option_price((select jsonb_build_array(jsonb_build_object('lot_id', lot_id, 'option_id', option_id, 'price', price + 7)) from billed), 'Sample') as said;
select is((select jsonb_agg(to_jsonb(unit) order by unit.option_id, unit.unit_no) from valtrim.package_options unit where unit.package_id = (select package_id from billed)), (select units from before), 'An invoiced Package keeps what it billed');
select is((select net_amount from valtrim.invoices where package_id = (select package_id from billed)), (select net from before), 'and its amount');
select is((select (said #>> '{differences,0,package_id}')::bigint from answer), (select package_id from billed), 'The difference is told');
select ok(exists (select 1 from valtrim.package_price_differences where package_id = (select package_id from billed) and status = 'PENDING' and delta_options <> 0), 'and is pending to collect');
select throws_ok($$ select valtrim.use_builder_option_price(pg_temp.item(5.555), 'Sample') $$, '23514', null, 'Not with half a cent');
select throws_ok($$ select valtrim.use_builder_option_price(jsonb_set(pg_temp.item(5), '{0,option_id}', '-1'), 'Sample') $$, '40001', null, 'Not an Option the Lot lacks');
select throws_ok($$ select valtrim.use_builder_option_price('[]', 'Sample') $$, '23514', null, 'Something has to be chosen');
select throws_ok($$ select valtrim.use_builder_option_price(pg_temp.item(5), '') $$, '23514', null, 'With a reason');

select * from finish();
rollback;
