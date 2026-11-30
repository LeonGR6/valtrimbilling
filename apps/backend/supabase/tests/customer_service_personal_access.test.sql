-- Who works Customer Service (20270107131700 and 20270107131800). Everything rolls back.
begin;

create extension if not exists pgtap with schema extensions;

select plan(28);

create temporary table access_fixture as select gen_random_uuid() as user_id;
grant select on access_fixture to authenticated;

insert into auth.users (id, email, raw_user_meta_data)
select user_id, user_id::text || '@example.com', '{"name":"Access Test"}'::jsonb from access_fixture;

select col_default_is('valtrim', 'app_users', 'customer_service_access', 'false',
  'Nobody has the personal access by default');
select ok(not has_column_privilege('authenticated', 'valtrim.app_users', 'customer_service_access', 'update'),
  'Signed-in users cannot give themselves the access');
select ok(not has_function_privilege('authenticated', 'private.user_has_customer_service_access(uuid)', 'execute'),
  'Signed-in users cannot ask about another user');
select ok(not has_function_privilege('anon', 'private.has_customer_service_access()', 'execute'),
  'Anonymous callers cannot use the rule');

create function pg_temp.has_access(p_role text, p_access boolean, p_active boolean)
returns boolean language plpgsql as $$
begin
  execute format(
    'update valtrim.app_users set role = %L, customer_service_access = %L, is_active = %L where id = (select user_id from access_fixture)',
    p_role, p_access, p_active);
  return private.user_has_customer_service_access((select user_id from access_fixture));
end;
$$;

select is(pg_temp.has_access(role, access, active), expected,
  format('%s, personal access %s, active %s', role, access, active))
from (values
  ('ADMIN', false, true, true),
  ('CUSTOMER_SERVICE', false, true, true),
  ('SCHEDULING', false, true, false),
  ('SCHEDULING', true, true, true),
  ('SCHEDULING', true, false, false),
  ('ADMIN', false, false, false),
  ('PROJECT_MANAGEMENT', true, true, false),
  ('ACCOUNTING', true, true, false),
  ('DRAW_INVOICE', true, true, false),
  ('FIELD', true, true, false),
  ('READ_ONLY', true, true, false)
) as cases(role, access, active, expected);

-- The rule reaches what the browser uses.
select pg_temp.has_access('SCHEDULING', true, true);
select set_config('request.jwt.claims',
  json_build_object('sub', user_id, 'role', 'authenticated')::text, true) from access_fixture;
set local role authenticated;
select lives_ok('select valtrim.read_customer_service_request_intakes()',
  'Scheduling with the personal access reads the requests');
select is((select count(*) from valtrim.service_scheduling_settings), 1::bigint,
  'Scheduling with the personal access passes the policies');
reset role;

-- Technicians: everyone above sees and assigns them, only ADMIN changes them (20270107132300).
create temporary table technician_fixture (id bigint);
grant select, insert on technician_fixture to authenticated;

select pg_temp.has_access('ADMIN', false, true);
set local role authenticated;
select lives_ok($$insert into technician_fixture select valtrim.create_service_technician('pgTAP Technician', null, null)$$,
  'ADMIN can add a technician');
select lives_ok($$select valtrim.update_service_technician((select id from technician_fixture), 'pgTAP Edited', null, null, true)$$,
  'ADMIN can edit a technician');
reset role;

select pg_temp.has_access('CUSTOMER_SERVICE', false, true);
set local role authenticated;
select throws_ok($$select valtrim.create_service_technician('pgTAP Refused', null, null)$$, '42501',
  'Only an administrator can manage service technicians', 'Customer Service cannot add a technician');
select is((select count(*) from valtrim.service_technician_roster where id = (select id from technician_fixture)), 1::bigint,
  'Customer Service still sees the technicians to assign them');
reset role;

select pg_temp.has_access('SCHEDULING', true, true);
set local role authenticated;
select throws_ok($$select valtrim.update_service_technician((select id from technician_fixture), 'pgTAP Refused', null, null, true)$$, '42501',
  'Only an administrator can manage service technicians', 'Scheduling with the personal access cannot edit a technician');
select is_empty($$update valtrim.people set name = 'pgTAP Refused' where id = (select id from technician_fixture) returning id$$,
  'Nor change the technician row directly');
reset role;
select is((select name from valtrim.people where id = (select id from technician_fixture)), 'pgTAP Edited',
  'The technician keeps what ADMIN saved');

select pg_temp.has_access('SCHEDULING', false, true);
set local role authenticated;
select throws_ok('select valtrim.read_customer_service_request_intakes()', '42501', null,
  'Scheduling without it cannot read the requests');
select is((select count(*) from valtrim.service_scheduling_settings), 0::bigint,
  'Scheduling without it sees no rows');
reset role;

select is((select count(*) from pg_policies
  where concat(qual, with_check) like '%has_customer_service_access%'), 37::bigint,
  'Every policy of the module uses the shared rule');
select is((select count(*) from pg_policies
  where concat(qual, with_check) like '%''SCHEDULING''%'
    and policyname not like 'change\_order\_pos\_objects\_%'), 0::bigint,
  'Outside Change Order files, no policy opens the module to all of Scheduling');

select * from finish();

rollback;
