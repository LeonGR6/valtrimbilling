-- Hyphen activity (20270108137600): what each message said, and the receipts tied to a Lot by its address. It needs a
-- Lot of an active Phase; the messages are made up and all is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create temp table sample as
select lot.id as lot_id, lot.job_id,
  (select id from valtrim.app_users where role = 'ADMIN' and is_active order by id limit 1) as admin,
  (select id from valtrim.app_users where role = 'SCHEDULING' and is_active and coalesce(extra_roles, '{}')::text[] = '{}' order by id limit 1) as scheduling
from valtrim.lots lot
join valtrim.phases phase on phase.id = lot.phase_id and phase.is_active
join valtrim.jobs job on job.id = lot.job_id and job.is_active
where not coalesce(lot.is_utility_building, false)
order by lot.id limit 1;
create temp table other as
select lot.id as lot_id from valtrim.lots lot join sample on sample.job_id = lot.job_id
join valtrim.phases phase on phase.id = lot.phase_id and phase.is_active where lot.id <> sample.lot_id order by lot.id limit 1;

update valtrim.lots set address = null, address_source = null where id in (select lot_id from sample union select lot_id from other);
update valtrim.lots set address = '77 Sample Test Way, Townsville, CA 90000', address_source = 'MANUAL' where id = (select lot_id from sample);

create function pg_temp.receipt(p_order bigint, p_street text, p_city text) returns void language sql as $$
  insert into valtrim.spconnect_messages (environment, kind, order_id, purpose, body_sha256, payload)
  values ('UAT', 'GOODS_RECEIPT', p_order, 'Other', encode(extensions.digest(gen_random_uuid()::text, 'sha256'), 'hex'), jsonb_build_object(
    'header', jsonb_build_object('buyerOrderNumber', 'TEST-' || p_order, 'deliveryComplete', 'true',
      'shippingInformation', jsonb_build_object('address', jsonb_build_object('name', 'Sample Person', 'street', p_street, 'city', p_city, 'stateCode', 'USCA'))),
    'items', jsonb_build_array(jsonb_build_object('builderLineItemNumber', '1', 'quantities', jsonb_build_object('received', 1))))) $$;

select pg_temp.receipt(990101, '77 SAMPLE  TEST WAY', 'TOWNSVILLE');
select pg_temp.receipt(990102, '7 Sample Test Way', 'Townsville');
select pg_temp.receipt(990103, '77 Sample Test Way', 'Other City');

create function pg_temp.tied(p_order bigint) returns text language sql as $$
  select link_status || ' ' || coalesce((lot_id = (select lot_id from sample) and job_id = (select job_id from sample))::text, 'none')
  from valtrim.spconnect_orders where environment = 'UAT' and order_id = p_order $$;
select is(pg_temp.tied(990101), 'LINKED true', 'A receipt is tied to the Lot with its address');
select is(pg_temp.tied(990102), 'NO_DATA none', 'Another number on the street is another house');
select is(pg_temp.tied(990103), 'NO_DATA none', 'The same street in another city is another house');
select is((select address from valtrim.spconnect_orders where environment = 'UAT' and order_id = 990103), '77 Sample Test Way, Other City, CA', 'A receipt without a Lot keeps its address');
select is((select address || '|' || address_source from valtrim.lots where id = (select lot_id from sample)), '77 Sample Test Way, Townsville, CA 90000|MANUAL', 'The Lot is not changed');

update valtrim.lots set address = '77 Sample Test Way, Townsville, CA 90000', address_source = 'MANUAL' where id = (select lot_id from other);
select private.spconnect_link_order('UAT', 990101);
select is(pg_temp.tied(990101), 'NO_DATA none', 'Two Lots with the address: nobody guesses');
update valtrim.lots set address = '7 Sample Test Way, Townsville', address_source = 'MANUAL' where id = (select lot_id from other);

grant select on sample, other to authenticated;
create function pg_temp.become(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true) $$;
select pg_temp.become((select scheduling from sample));
set local role authenticated;
select lives_ok($$select valtrim.spconnect_sheet_relink(null)$$, 'Looking again is for Scheduling too');
select throws_ok($$select valtrim.spconnect_activity('UAT')$$, '42501', null, 'Scheduling does not read the activity');
reset role;
select is(pg_temp.tied(990101), 'LINKED true', 'Looking again ties it');
select is((select lot_id from valtrim.spconnect_orders where environment = 'UAT' and order_id = 990102), (select lot_id from other), 'A Lot that got its address later takes its receipt');

insert into valtrim.spconnect_messages (environment, kind, order_id, purpose, body_sha256, payload)
values ('UAT', 'CHANGE_ORDER', 990104, 'Original', encode(extensions.digest('sample-990104', 'sha256'), 'hex'), jsonb_build_object(
  'header', jsonb_build_object('id', 990104, 'changeType', 'ChangeInDetailSection', 'startDate', '2027-02-01', 'homeowner', jsonb_build_object('name', 'Sample Person')),
  'items', jsonb_build_array(jsonb_build_object('originalItemDetailWithChanges', jsonb_build_object('builderLineItemNum', '5', 'itemDescription', 'Sample Option', 'total', -20,
    'builderTotalQuantity', jsonb_build_object('quantityOrdered', -1)))))) ;

select pg_temp.become((select admin from sample));
set local role authenticated;
create temp table told as select row from jsonb_array_elements(valtrim.spconnect_activity('UAT') -> 'messages') row where (row ->> 'order_id')::bigint between 990101 and 990104;
select is((select count(*) from told), 4::bigint, 'Every message is there');
select is((select row -> 'lines' from told where (row ->> 'order_id')::bigint = 990104),
  '[{"line_num": "5", "description": "Sample Option", "quantity": -1, "total": -20}]'::jsonb, 'A change is read line by line');
select is((select row ->> 'start_date' from told where (row ->> 'order_id')::bigint = 990104), '2027-02-01', 'With its date');
select ok(not exists (select 1 from told where row::text ilike '%Sample Person%'), 'Never the homeowner');

select is(valtrim.spconnect_messages_approve((select array_agg((row ->> 'id')::bigint) from told)), 4, 'Several are approved at once');
select is(valtrim.spconnect_messages_approve((select array_agg((row ->> 'id')::bigint) from told)), 0, 'Approving again changes nothing');
select is((select count(*) from jsonb_array_elements(valtrim.spconnect_activity('UAT') -> 'messages') row
  where (row ->> 'order_id')::bigint between 990101 and 990104 and row ->> 'approved_at' is not null and row ->> 'approved_by' is not null), 4::bigint, 'It says who approved it');
reset role;
select pg_temp.become((select scheduling from sample));
set local role authenticated;
select throws_ok($$select valtrim.spconnect_messages_approve(array[1])$$, '42501', null, 'Only Admins approve');

select * from finish();
rollback;
