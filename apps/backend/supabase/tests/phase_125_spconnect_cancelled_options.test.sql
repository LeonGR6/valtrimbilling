-- Hyphen changes (20270108137590): the Options a builder cancelled, also without the original Order. It needs a Lot
-- with a billed Option it still has; the messages are made up and all is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create temp table sample as
select lot.id as lot_id, lot.job_id, option.code, package.package_number,
  (select id from valtrim.app_users where role = 'ADMIN' and is_active order by id limit 1) as admin,
  (select id from valtrim.app_users where role = 'PROJECT_MANAGEMENT' and is_active and coalesce(extra_roles, '{}')::text[] = '{}' order by id limit 1) as pm
from valtrim.lots lot
join valtrim.lot_options chosen on chosen.lot_id = lot.id
join valtrim.plan_options option on option.id = chosen.option_id and option.code !~ '[_:[:space:]]'
join valtrim.package_options billed on billed.lot_id = lot.id and billed.option_code = option.code
join valtrim.draw_packages package on package.id = billed.package_id and package.voided_at is null
order by lot.id, option.code limit 1;
select is((select count(*) from sample), 1::bigint, 'There is a Lot with a billed Option to try with');

create function pg_temp.line(p_num text, p_name text, p_quantity numeric, p_total numeric) returns jsonb language sql as $$
  select jsonb_build_object('builderLineItemNum', p_num, 'builderSupplierSKU', 'CONTRACT', 'itemDescription', p_name, 'total', p_total,
    'builderTotalQuantity', jsonb_build_object('quantityOrdered', p_quantity, 'unitOfMeasurement', 'EA')) $$;
create function pg_temp.receive(p_order bigint, p_kind text, p_type text, variadic p_lines jsonb[]) returns void language sql as $$
  insert into valtrim.spconnect_messages (environment, kind, order_id, purpose, body_sha256, payload)
  values ('UAT', p_kind, p_order, 'Original', encode(extensions.digest(gen_random_uuid()::text, 'sha256'), 'hex'), jsonb_build_object(
    'header', jsonb_build_object('id', p_order, 'builderOrderNumber', 'TEST-' || p_order, 'changeType', p_type, 'task', jsonb_build_object('name', 'Finish Carpentry')),
    'items', (select jsonb_agg(case when p_kind = 'ORDER' then line else jsonb_build_object('originalItemDetailWithChanges', line) end) from unnest(p_lines) line)));
  update valtrim.spconnect_orders set lot_id = (select lot_id from sample), job_id = (select job_id from sample) where environment = 'UAT' and order_id = p_order $$;

do $$
declare v_code text := (select code from sample);
  v_option text := v_code || '_' || v_code || ': Sample Option';
begin
  -- 1: no original Order, one Option cancelled and one that stays.
  perform pg_temp.receive(990001, 'CHANGE_ORDER', 'ChangeInDetailSection',
    pg_temp.line('1', v_option, 1, 50), pg_temp.line('2', 'Stays', 1, 916), pg_temp.line('3', v_option, -1, -50));
  -- 2: no original Order, only a new date.
  perform pg_temp.receive(990002, 'CHANGE_ORDER', 'Reschedule', pg_temp.line('4', 'Base', 1, 100));
  -- 3: the Order, then its Option cancelled.
  perform pg_temp.receive(990003, 'ORDER', null, pg_temp.line('5', 'Base', 1, 100), pg_temp.line('6', 'Plain name', 1, 20));
  perform pg_temp.receive(990003, 'CHANGE_ORDER', 'ChangeInDetailSection', pg_temp.line('7', 'Plain name', -1, -20));
  -- 4: an Order nobody changed, that already came with a line taken back.
  perform pg_temp.receive(990004, 'ORDER', null, pg_temp.line('8', 'Base', 1, 100), pg_temp.line('9', 'Base', -1, -100));
  -- 5: no original Order, two of an Option and one taken back: it is not cancelled whole.
  perform pg_temp.receive(990005, 'CHANGE_ORDER', 'ChangeInDetailSection', pg_temp.line('10', 'Pair', 2, 40), pg_temp.line('11', 'Pair', -1, -20));
end $$;

grant select on sample to authenticated;
create function pg_temp.become(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true) $$;
select pg_temp.become((select admin from sample));
set local role authenticated;
create temp table told as
select (row ->> 'order_id')::bigint as order_id, row from jsonb_array_elements(valtrim.spconnect_order_changes('UAT')) row where (row ->> 'order_id')::bigint between 990001 and 990005;

select is((select array_agg(order_id order by order_id) from told), array[990001, 990003, 990005]::bigint[], 'Changes are told with or without the original Order; a date or an untouched Order is not');
select is((select jsonb_array_length(row -> 'cancelled_options') from told where order_id = 990001), 1, 'Only the Option taken back is cancelled');
select is((select row #>> '{cancelled_options,0,code}' from told where order_id = 990001), (select code::text from sample), 'Its code is read');
select is((select row #>> '{cancelled_options,0,on_lot}' from told where order_id = 990001), 'true', 'The Lot still has it');
select ok((select row #> '{cancelled_options,0,packages}' @> jsonb_build_array(jsonb_build_object('number', (select package_number from sample))) from told where order_id = 990001), 'The Package that billed it is named');
select is((select row ->> 'original_total' from told where order_id = 990001), null, 'What it was worth is not known');
select is((select (row ->> 'order_total')::numeric from told where order_id = 990001), 916::numeric, 'What stays is known');
select is((select row -> 'cancelled_options' from told where order_id = 990003), '[{"code": null, "on_lot": false, "packages": [], "description": "Plain name"}]'::jsonb, 'A name without a code is told as it came');
select is((select (row ->> 'original_total')::numeric from told where order_id = 990003), 120::numeric, 'The original total is kept');
select is((select row -> 'cancelled_options' from told where order_id = 990005), '[]'::jsonb, 'One of two is a change, not a cancelled Option');

select pg_temp.become((select pm from sample));
select throws_ok($$select valtrim.spconnect_order_changes('UAT')$$, '42501', null, 'Project Management does not read them');

select * from finish();
rollback;
