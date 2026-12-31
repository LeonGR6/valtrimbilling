-- KB Orders (20270108136700). Needs a copy of production: an active Admin, an active user who is not one, and
-- the KB Home Builder of Inland Empire with a priced Lot. The orders are invented. Everything is rolled back and
-- pg_net only sends what is committed, so no call ever leaves.
begin;

create extension if not exists pgtap with schema extensions;

select plan(49);

-- ---------------------------------------------------------------- Permissions

select ok(
  not exists (
    select 1
    from pg_class t, unnest(array['anon', 'authenticated']) as r(name), unnest(array['select', 'insert', 'update', 'delete']) as p(name)
    where t.relnamespace = 'valtrim'::regnamespace and t.relkind = 'r' and t.relname like 'kb\_portal%'
      and has_table_privilege(r.name, t.oid, p.name)
  ),
  'Browser clients cannot reach any KB Orders table'
);
select ok(
  (select bool_and(relrowsecurity) and count(*) = 15 from pg_class
   where relnamespace = 'valtrim'::regnamespace and relkind = 'r' and relname like 'kb\_portal%'),
  'Every KB Orders table has row level security'
);
select ok(
  not exists (
    select 1 from pg_proc p
    where p.pronamespace in ('valtrim'::regnamespace, 'private'::regnamespace) and p.proname like '%kb\_portal%'
      and has_function_privilege('anon', p.oid, 'execute')
  ),
  'Nobody signed out can call a KB Orders function'
);
select ok(
  not exists (
    select 1 from pg_proc p
    where p.proname in ('save_kb_portal_communities', 'save_kb_portal_orders', 'fail_kb_portal_community', 'finish_kb_portal_run', 'save_kb_portal_page_sample')
      and has_function_privilege('authenticated', p.oid, 'execute')
  ),
  'Browser clients cannot save orders'
);
select is(
  (select schedule || ' ' || command from cron.job where jobname = 'kb-portal-read-schedule'),
  '*/5 * * * * select private.dispatch_kb_portal_reads()',
  'The schedule looks for work every 5 minutes, with no secret in its command'
);

-- --------------------------------------------------------------------- Set up

create temp table who as
select
  (select id from valtrim.app_users u where u.is_active and u.role::text = 'ADMIN' limit 1) as admin_id,
  (select id from valtrim.app_users u where u.is_active and u.role::text <> 'ADMIN'
     and not 'ADMIN' = any (u.extra_roles::text[]) limit 1) as other_id;
grant select on who to public;

create function pg_temp.be_service() returns void language sql as $$
  select set_config('request.jwt.claims', '{"role":"service_role"}', true)
$$;
create function pg_temp.be(p_id uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_id, 'role', 'authenticated')::text, true)
$$;

-- One priced Lot of Inland Empire and what each of its Draws should cost.
create temp table picked as
select lot.id as lot_id, lot.job_id, private.spconnect_lot_key(lot.lot_number) as lot_key, price.base_price,
  coalesce((select sum(op.price * lo.quantity) from valtrim.lot_options lo
            join valtrim.option_prices op on op.id = lo.option_price_id where lo.lot_id = lot.id), 0) as options
from valtrim.lots lot
join valtrim.jobs job on job.id = lot.job_id and job.is_active
join valtrim.kb_portal_divisions division on division.builder_id = job.builder_id and division.code = '3022'
join valtrim.billing_setup_versions setup on setup.id = job.billing_setup_version_id
  and setup.options_billing_draw_number = 3 and not setup.separate_hardware_price
join valtrim.plan_prices price on price.id = lot.plan_price_id
where not lot.is_utility_building
  and exists (select 1 from valtrim.lot_options lo where lo.lot_id = lot.id)
  and (select string_agg(percentage::integer::text, '/' order by draw_number)
       from valtrim.billing_draws where setup_version_id = setup.id) = '60/20/20'
order by lot.id limit 1;

create function pg_temp.draw_cents(p_draw integer) returns bigint language sql as $$
  select (round(base_price * case p_draw when 1 then 0.6 else 0.2 end + case when p_draw = 3 then options else 0 end) * 100)::bigint
  from picked
$$;
-- An order of the picked Lot, the way the reader sends it.
create function pg_temp.an_order(p_number text, p_pay text, p_cents bigint, p_more jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object(
    'orderNumber', p_number, 'lot', '00' || (select lot_key from picked), 'tract', '12345', 'address', '1 Sample Way',
    'description', 'Sample Draw', 'type', 'Work Order', 'amountCents', p_cents, 'dateSent', '2026-12-01',
    'dateViewed', null, 'currentSequence', '100', 'paySequence', p_pay
  ) || p_more
$$;
create function pg_temp.lot_status() returns text language sql as $$
  select status from private.kb_portal_lots('3022', '999001', (select lot_key from picked))
$$;
create temp table run (id bigint);

delete from valtrim.kb_portal_lot_checks;
delete from valtrim.kb_portal_order_changes;
delete from valtrim.kb_portal_order_files;
delete from valtrim.kb_portal_file_runs;
delete from valtrim.kb_portal_orders;
delete from valtrim.kb_portal_communities;
delete from valtrim.kb_portal_runs;

select ok((select admin_id is not null and other_id is not null from who) and exists (select 1 from picked), 'The copy has what the tests need');

-- ---------------------------------------------------------------- Who may do what

select pg_temp.be((select other_id from who));
select throws_ok($$ select valtrim.kb_portal_overview() $$, '42501', null, 'Only an Admin sees the overview');
select throws_ok($$ select valtrim.kb_portal_order_list() $$, '42501', null, 'Only an Admin sees the orders');
select throws_ok($$ select valtrim.kb_portal_lot_list() $$, '42501', null, 'Only an Admin sees the Lots');
select throws_ok($$ select valtrim.begin_kb_portal_run('3022') $$, '42501', null, 'Only an Admin starts a read');
select throws_ok($$ select valtrim.set_kb_portal_schedule(true) $$, '42501', null, 'Only an Admin turns the schedule on');

select pg_temp.be((select admin_id from who));
insert into run select (valtrim.begin_kb_portal_run('3022') ->> 'runId')::bigint;
select throws_ok(
  $$ select valtrim.save_kb_portal_communities((select id from run), '[{"id":"999001","name":"Sample"}]') $$,
  '42501', null, 'Not even an Admin can save communities by hand'
);
select throws_ok($$ select valtrim.begin_kb_portal_run('3022') $$, '55P03', null, 'A division is read once at a time');
select throws_ok($$ select valtrim.begin_kb_portal_run('9999') $$, '22023', null, 'An unknown division is refused');

-- --------------------------------------------------------------- The first read

select pg_temp.be_service();
select is(
  valtrim.save_kb_portal_communities((select id from run), jsonb_build_array(
    jsonb_build_object('id', '999001', 'name', 'Zzyzx Sample - 901'), jsonb_build_object('id', '999002', 'name', 'Qwfp Sample - 902')
  )),
  '[{"id":"999001","name":"Zzyzx Sample - 901"},{"id":"999002","name":"Qwfp Sample - 902"}]'::jsonb,
  'Communities never read are due'
);
select is((select count(*) from valtrim.kb_portal_communities where job_id is not null), 0::bigint, 'A name that fits no Job is not guessed');

select is(
  valtrim.save_kb_portal_orders((select id from run), '999001', jsonb_build_array(
    pg_temp.an_order('900000001', '300', pg_temp.draw_cents(1)), pg_temp.an_order('900000002', '500', pg_temp.draw_cents(2))
  )),
  '{"new":0,"gone":0,"changed":0}'::jsonb, 'The first read is the starting point: nothing is new'
);
select is((select count(*) from valtrim.kb_portal_orders where attention is null), 2::bigint, 'and nothing waits for review');
select valtrim.fail_kb_portal_community((select id from run), '999002', 'PORTAL_CHANGED', 'The page is not as expected.');
select valtrim.finish_kb_portal_run((select id from run));
select is(
  (select format('%s %s/%s/%s %s', status, communities_read, communities_failed, communities_left, orders_read) from valtrim.kb_portal_runs where id = (select id from run)),
  'SUCCESS 1/1/0 2', 'The run counts what it did'
);
select is((select last_error_code from valtrim.kb_portal_communities where community_id = '999002'), 'PORTAL_CHANGED', 'A community that failed says why');

-- -------------------------------------------------------------- The comparison

select pg_temp.be((select admin_id from who));
select throws_ok(
  $$ select valtrim.set_kb_portal_community_job('3022', '999001', (select j.id from valtrim.jobs j
     where j.builder_id <> (select builder_id from valtrim.kb_portal_divisions where code = '3022') limit 1)) $$,
  '22023', null, 'A Job of another Builder is refused'
);
select valtrim.set_kb_portal_community_job('3022', '999001', (select job_id from picked));
select is(pg_temp.lot_status(), 'WAITING', 'Two right Draws of three: waiting for the last one');
select is(
  (select difference < 1 and difference > -1 from private.kb_portal_lots('3022', '999001', (select lot_key from picked))),
  true, 'A Draw still to come is not a difference'
);
select ok(
  (select count(*) from private.kb_portal_lots('3022', '999001') where status = 'NOT_ORDERED')
    = (select count(*) - 1 from valtrim.lots where job_id = (select job_id from picked) and not is_utility_building),
  'The other Lots of the Job have no order'
);

-- ----------------------------------------------- New, changed, gone and back

create function pg_temp.read(p_orders jsonb, p_only text default null) returns jsonb language plpgsql as $$
declare
  v_run bigint;
  v_answer jsonb;
begin
  perform pg_temp.be_service();
  update valtrim.kb_portal_runs set status = 'SUCCESS', finished_at = now() where status = 'RUNNING';
  v_run := valtrim.begin_kb_portal_run('3022', p_only) ->> 'runId';
  v_answer := valtrim.save_kb_portal_orders(v_run, '999001', p_orders);
  perform valtrim.finish_kb_portal_run(v_run);
  return v_answer;
end;
$$;

select is(
  pg_temp.read(jsonb_build_array(
    pg_temp.an_order('900000001', '300', pg_temp.draw_cents(1), '{"dateViewed":"2026-12-02","currentSequence":"400"}'),
    pg_temp.an_order('900000002', '500', pg_temp.draw_cents(2)), pg_temp.an_order('900000003', '880', pg_temp.draw_cents(3) - 1300)
  )),
  '{"new":1,"gone":0,"changed":0}'::jsonb, 'A new order is new; a viewed date or current sequence alone is not a change'
);
select is(pg_temp.lot_status(), 'DIFFERENT', 'An amount $13 lower is a difference');
select is(
  pg_temp.read(jsonb_build_array(
    pg_temp.an_order('900000001', '300', pg_temp.draw_cents(1)), pg_temp.an_order('900000002', '500', pg_temp.draw_cents(2)),
    pg_temp.an_order('900000003', '880', pg_temp.draw_cents(3))
  )),
  '{"new":0,"gone":0,"changed":1}'::jsonb, 'Another amount is a change'
);
select is(pg_temp.lot_status(), 'MATCHES', 'Every Draw for its amount: matches');
select is((select attention from valtrim.kb_portal_orders where order_number = '900000003'), 'NEW', 'A new order nobody looked at stays new when it changes');
select is(
  (select (fields -> 'amount' ->> 'to')::numeric - (fields -> 'amount' ->> 'from')::numeric from valtrim.kb_portal_order_changes where order_number = '900000003'),
  13.00, 'The change keeps both amounts'
);
select is(
  pg_temp.read(jsonb_build_array(pg_temp.an_order('900000001', '300', pg_temp.draw_cents(1)), pg_temp.an_order('900000003', '880', pg_temp.draw_cents(3)))),
  '{"new":0,"gone":1,"changed":0}'::jsonb, 'An order that left the list is gone'
);
select is((select count(*) from valtrim.kb_portal_orders), 3::bigint, 'and is never deleted');
select is(pg_temp.lot_status(), 'WAITING', 'A gone order no longer counts');
select is(
  pg_temp.read(jsonb_build_array(
    pg_temp.an_order('900000001', '300', pg_temp.draw_cents(1)), pg_temp.an_order('900000002', '500', pg_temp.draw_cents(2)),
    pg_temp.an_order('900000003', '880', pg_temp.draw_cents(3)), pg_temp.an_order('900000004', '999', 5000),
    pg_temp.an_order('900000005', '', 7500, '{"type":"Field PO","description":"Field Purchase Order - ON"}')
  )),
  '{"new":2,"gone":0,"changed":1}'::jsonb, 'It can come back'
);
select is(pg_temp.lot_status(), 'UNKNOWN_ORDER', 'A Work Order with an unknown Pay Seq is flagged; a Field PO is not');

select throws_like(
  $$ select pg_temp.read('[]') $$, '5 of 5 orders are no longer in the KB Home list%', 'Every order gone at once is not believed'
);
select is((select count(*) from valtrim.kb_portal_orders where gone_at is null), 5::bigint, 'and nothing changes');
select is(pg_temp.read('[]', '999001') ->> 'gone', '5', 'Read by hand, it is accepted');

-- ------------------------------------------------------------- What an Admin does

select pg_temp.read(jsonb_build_array(
  pg_temp.an_order('900000001', '300', pg_temp.draw_cents(1)), pg_temp.an_order('900000002', '500', pg_temp.draw_cents(2)),
  pg_temp.an_order('900000003', '880', pg_temp.draw_cents(3) - 1300)
)) is not null as read_again;
select pg_temp.be((select admin_id from who));
select is((valtrim.kb_portal_order_list('REVIEW') ->> 'total')::integer, 5, 'What changed waits for review');
select is(valtrim.review_kb_portal_orders(array['900000001', '900000002']), 2, 'An Admin reviews several at once');
select is((valtrim.kb_portal_order_list('ALL', 'lot ' || (select lot_key from picked) || ' 900000003') ->> 'total')::integer, 1, 'Every word of the search has to fit');

select valtrim.check_kb_portal_lot('3022', '999001', (select lot_key from picked), true, 'Asked KB');
create function pg_temp.is_checked() returns boolean language sql as $$
  select (item ->> 'checkedAt') is not null from jsonb_array_elements(valtrim.kb_portal_lot_list()) item
  where item ->> 'communityId' = '999001' and item ->> 'lotKey' = (select lot_key from picked)
$$;
select is(pg_temp.is_checked(), true, 'A difference can be marked as checked');
select pg_temp.read(jsonb_build_array(
  pg_temp.an_order('900000001', '300', pg_temp.draw_cents(1)), pg_temp.an_order('900000002', '500', pg_temp.draw_cents(2)),
  pg_temp.an_order('900000003', '880', pg_temp.draw_cents(3) - 2000)
)) is not null as read_again;
select pg_temp.be((select admin_id from who));
select is(pg_temp.is_checked(), false, 'and comes back when the difference changes');

-- ------------------------------------------------------------------ The schedule

-- Tuesday 2026-12-15, 10:30 AM in California; every community was tried today at 9:15.
create function pg_temp.at_1030() returns timestamptz language sql immutable as $$ select '2026-12-15 10:30-08'::timestamptz $$;
update valtrim.kb_portal_communities set last_tried_at = '2026-12-15 09:15-08';
delete from valtrim.kb_portal_order_changes;
delete from valtrim.kb_portal_runs;

select ok(not private.kb_portal_schedule_due('3022', pg_temp.at_1030()), 'Off by default');
select valtrim.set_kb_portal_schedule(true);
select is(
  (select array_agg(community_id) from private.kb_portal_due_communities('3022', 'SCHEDULED', pg_temp.at_1030(), pg_temp.at_1030())),
  array['999001'], 'Every hour only the communities with a Job; the others once a day'
);
select is(
  array[
    private.kb_portal_schedule_due('3022', pg_temp.at_1030()),
    private.kb_portal_schedule_due('3022', '2026-12-15 06:30-08'),
    private.kb_portal_schedule_due('3022', '2026-12-15 18:05-08'),
    private.kb_portal_schedule_due('3022', '2026-12-19 10:30-08'),
    private.kb_portal_schedule_due('3022', '2026-12-25 10:30-08')
  ],
  array[true, false, false, false, false], 'Business days, 7 AM to 6 PM, no holidays'
);
insert into valtrim.kb_portal_runs (division, trigger, status, started_at, finished_at, error_code)
values ('3022', 'SCHEDULED', 'FAILED', '2026-12-15 08:00-08', '2026-12-15 08:01-08', 'LOGIN_FAILED');
select ok(not private.kb_portal_schedule_due('3022', pg_temp.at_1030()), 'A refused sign-in is not tried again by the schedule');

update valtrim.kb_portal_communities set last_error_code = 'PORTAL_CHANGED', last_error = 'Sample' where job_id is null;
select ok((select count(*) from private.kb_portal_due_communities('3022', 'MANUAL', pg_temp.at_1030(), pg_temp.at_1030()) due
  join valtrim.kb_portal_communities c on c.division = '3022' and c.community_id = due.community_id where c.job_id is null) > 0,
  'A read by hand tries again the ones that failed');
update valtrim.kb_portal_communities set last_error_code = null, last_error = null;

-- An order of the whole community has no Lot: it is kept, and compared with none.
insert into valtrim.kb_portal_orders (order_number, division, community_id, lot, lot_key, description, type, amount, pay_sequence)
values ('900000099', '3022', '999001', '', '', 'Sample order', 'Work Order', 10, '300');
select is((select count(*)::integer from private.kb_portal_lots('3022') where coalesce(lot_key, '') = ''), 0, 'An order without a Lot makes no Lot');

select * from finish();
rollback;
