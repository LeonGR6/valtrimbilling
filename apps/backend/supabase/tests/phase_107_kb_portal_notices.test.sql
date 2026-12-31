-- KB Orders by email (20270108136900): what is told, only once, to whom, and what happens when an email fails.
-- Needs a copy of production like phase_105. The orders are invented; all is rolled back and nothing is sent.
begin;

create extension if not exists pgtap with schema extensions;

select plan(37);

-- ---------------------------------------------------------------- Permissions

select ok(
  not exists (
    select 1 from pg_proc p
    where p.proname in ('begin_kb_portal_notice', 'finish_kb_portal_notice', 'kb_portal_matters', 'kb_portal_notice_content', 'close_stale_kb_portal_notices')
      and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))
  ),
  'Browser clients cannot send a notice'
);
select ok(not (select notices_enabled from valtrim.kb_portal_settings), 'The emails start off');

-- --------------------------------------------------------------------- Set up

create temp table who as
select
  (select id from valtrim.app_users u where u.is_active and u.role::text = 'ADMIN' limit 1) as admin_id,
  (select id from valtrim.app_users u where u.is_active and u.role::text <> 'ADMIN'
     and not 'ADMIN' = any (u.extra_roles::text[]) limit 1) as other_id;

create function pg_temp.be_service() returns void language sql as $$
  select set_config('request.jwt.claims', '{"role":"service_role"}', true)
$$;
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
select lot.job_id, private.spconnect_lot_key(lot.lot_number) as lot_key, price.base_price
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

insert into valtrim.kb_portal_communities (division, community_id, name, job_id, job_chosen_by, first_read_at, last_read_at)
select '3022', '999001', 'Sample Oaks - 999', job_id, (select admin_id from who), now(), now() from picked;

-- A Field PO to review, and a Draw 1 that is $40 short.
insert into valtrim.kb_portal_orders (order_number, division, community_id, lot, lot_key, description, type, amount, pay_sequence, attention, attention_at)
select '990000001', '3022', '999001', lot_key, lot_key, 'Sample Field PO', 'Field PO', 250, '', 'NEW', now() from picked
union all
select '990000002', '3022', '999001', lot_key, lot_key, 'Sample Draw 1', 'Work Order', round(base_price * 0.6, 2) - 40, '300', null, null from picked;

create function pg_temp.a_run(p_trigger text default 'SCHEDULED', p_status text default 'SUCCESS', p_left integer default 0, p_code text default null, p_division text default '3022')
returns bigint language sql as $$
  insert into valtrim.kb_portal_runs (division, trigger, status, finished_at, communities_left, error_code, error)
  values (p_division, p_trigger, p_status, case when p_status <> 'RUNNING' then now() end, p_left, p_code, p_code)
  returning id
$$;
create function pg_temp.notice(p_run bigint) returns jsonb language sql as $$ select valtrim.begin_kb_portal_notice(p_run) $$;
create function pg_temp.counts(p_notice jsonb) returns text language sql as $$
  select concat_ws('/', p_notice #>> '{content,counts,problems}', p_notice #>> '{content,counts,orders}', p_notice #>> '{content,counts,lots}')
$$;

-- ------------------------------------------------------------- What an Admin decides

select pg_temp.be((select other_id from who));
select throws_ok($$ select valtrim.set_kb_portal_notices(true, array['ana@example.com']) $$, '42501', null, 'Only an Admin turns them on');
select throws_ok($$ select valtrim.kb_portal_notice_settings() $$, '42501', null, 'Only an Admin sees the recipients');
select throws_ok($$ select valtrim.kb_portal_notice_preview() $$, '42501', null, 'Only an Admin sees the preview');
select throws_ok($$ select valtrim.begin_kb_portal_notice_test() $$, '42501', null, 'Only an Admin sends a test');

select pg_temp.be((select admin_id from who));
select throws_ok($$ select valtrim.set_kb_portal_notices(true, '{}') $$, '22023', 'Add who receives the emails first.', 'They need a recipient');
select throws_ok($$ select valtrim.set_kb_portal_notices(true, array['ana@example.com, leo@example.com']) $$, '22023', null, 'One address each');
select throws_ok($$ select valtrim.set_kb_portal_notices(true, (select array_agg('p' || n || '@example.com') from generate_series(1, 11) n)) $$, '22023', 'At most 10 recipients.', 'Ten at most');
select throws_ok($$ select valtrim.begin_kb_portal_notice(1) $$, '42501', null, 'An Admin cannot send the real one');
select lives_ok($$ select valtrim.set_kb_portal_notices(false, array[' Ana@example.com ', 'ana@example.com', '', 'leo@example.com']) $$, 'The recipients can be saved with the emails off');
select is(valtrim.kb_portal_notice_settings() ->> 'recipients', '["ana@example.com", "leo@example.com"]', 'They are kept clean, once each');

-- ------------------------------------------------------------------- When it goes

select pg_temp.be_service();
select is(pg_temp.notice(pg_temp.a_run()), null, 'Off: nothing goes');
update valtrim.kb_portal_settings set notices_enabled = true;
select is(pg_temp.notice(pg_temp.a_run('MANUAL')), null, 'A read by hand sends nothing');
select is(pg_temp.notice(pg_temp.a_run(p_left => 3)), null, 'It waits for the end of the round');
create temp table other as select pg_temp.a_run(p_status => 'RUNNING', p_division => '3020') as id;
select is(pg_temp.notice(pg_temp.a_run()), null, 'It waits for the other division');
update valtrim.kb_portal_runs set status = 'SUCCESS', finished_at = now() where id = (select id from other);

create temp table sent as select pg_temp.notice(pg_temp.a_run()) as n;
select is(pg_temp.counts(n), '0/1/1', 'The order to review and the Lot that differs go') from sent;
select is(n ->> 'recipients', '["ana@example.com", "leo@example.com"]', 'To the saved recipients') from sent;
select is((n #>> '{content,lots,0,difference}')::numeric, -40::numeric, 'With the difference') from sent;
select ok(not n -> 'content' ? 'keys', 'The keys stay inside') from sent;
select is(pg_temp.notice(pg_temp.a_run()), null, 'Nothing is told twice, even while it is being sent');

-- ------------------------------------------------------------------- How it ends

select throws_ok($$ select valtrim.finish_kb_portal_notice((select (n ->> 'noticeId')::bigint from sent), 'DONE', 'x') $$, '22023', null, 'It ends as sent, failed or uncertain');
select lives_ok($$ select valtrim.finish_kb_portal_notice((select (n ->> 'noticeId')::bigint from sent), 'FAILED', 'Subject', 'Microsoft is busy') $$, 'A failed send is recorded');
create temp table again as select pg_temp.notice(pg_temp.a_run()) as n;
select is(pg_temp.counts(n), '0/1/1', 'What a failed email carried goes with the next one') from again;
update valtrim.kb_portal_notices set created_at = now() - interval '20 minutes' where status = 'SENDING';
create temp table third as select pg_temp.notice(pg_temp.a_run()) as n;
select is(pg_temp.counts(n), '0/1/1', 'And so does what a cut off one carried') from third;
select lives_ok($$ select valtrim.finish_kb_portal_notice((select (n ->> 'noticeId')::bigint from third), 'UNCERTAIN', 'Subject') $$, 'Microsoft may not confirm it');
select is(pg_temp.notice(pg_temp.a_run()), null, 'One that may have gone out is not repeated');

-- --------------------------------------------------------------------- What is new

update valtrim.kb_portal_orders set amount = amount - 5 where order_number = '990000002';
select is(pg_temp.counts(pg_temp.notice(pg_temp.a_run())), '0/0/1', 'Another difference in the same Lot is told');
update valtrim.kb_portal_orders set attention = 'CHANGED', attention_at = now() + interval '1 second' where order_number = '990000001';
insert into valtrim.kb_portal_rules (instruction, rule) values ('Sample', '{"kind":"NO_REVIEW","division":null,"communityId":null,"lots":[],"types":[],"contains":null,"minAmount":null,"maxAmount":null,"events":["CHANGED"],"onlyFields":[]}');
select is(pg_temp.notice(pg_temp.a_run()), null, 'What a rule takes care of is not told');
update valtrim.kb_portal_rules set stopped_at = now();
select is(pg_temp.counts(pg_temp.notice(pg_temp.a_run())), '0/1/0', 'Without the rule it is');

-- ----------------------------------------------------------- When KB Home cannot be read

select is(pg_temp.counts(pg_temp.notice(pg_temp.a_run(p_status => 'FAILED', p_code => 'LOGIN_FAILED'))), '1/0/0', 'A refused sign-in is told at once');
select is(pg_temp.notice(pg_temp.a_run(p_status => 'FAILED', p_code => 'LOGIN_FAILED')), null, 'Once, until it works again');
select is(pg_temp.counts(jsonb_build_object('content', private.kb_portal_notice_content(true))), '0/0/0', 'Nothing is left to tell');
do $$ begin perform pg_temp.a_run(); for i in 1..3 loop perform pg_temp.a_run(p_status => 'FAILED', p_code => 'PORTAL_UNAVAILABLE'); end loop; end $$;
select is(pg_temp.counts(jsonb_build_object('content', private.kb_portal_notice_content(true))), '0/0/0', 'A portal that does not answer for a while is not told');
select is(pg_temp.counts(pg_temp.notice(pg_temp.a_run(p_status => 'FAILED', p_code => 'PORTAL_UNAVAILABLE'))), '1/0/0', 'After an hour it is');

-- ------------------------------------------------------------------------- The test copy

select pg_temp.be((select admin_id from who));
create temp table test_copy as select valtrim.begin_kb_portal_notice_test() as n;
select is(
  (select n -> 'recipients' from test_copy),
  (select jsonb_build_array(lower(email)) from valtrim.app_users where id = (select admin_id from who)),
  'A test goes to the Admin who asks for it, alone'
);
select is(pg_temp.counts(n), '1/1/1', 'With everything open now, told or not') from test_copy;

select * from finish();
rollback;
