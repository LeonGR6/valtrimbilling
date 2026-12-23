begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- Monitoring, part M1 (27 Nov 2026): one row per scheduled Customer Service task.
select has_table('valtrim', 'service_automation_runs', 'Scheduled tasks record their runs');
select is((select array_agg(job order by job) from valtrim.service_automation_runs),
  array['APPOINTMENT_TRANSITIONS', 'EMAIL_IMPORTS', 'EMAIL_PHOTOS', 'EMAIL_SYNC', 'FILE_CLEANUP', 'PROPOSAL_REMINDERS',
    'TRAVEL_CHECK', 'VISIT_REMINDERS'],
  'Every scheduled task has its row (the Outlook sync and the email import since M6, 7 Dec 2026; the file cleanup since 8 Dec 2026)');
select ok(not has_table_privilege('authenticated', 'valtrim.service_automation_runs', 'insert'), 'Browsers cannot record a run');
select ok(not has_table_privilege('authenticated', 'valtrim.service_automation_runs', 'update'), 'Browsers cannot change a run');
select ok(has_table_privilege('service_role', 'valtrim.service_automation_runs', 'update'), 'The Edge Functions record runs');

-- The functions record a good run and an error with upserts of their own columns.
insert into valtrim.service_automation_runs (job, last_success_at, last_result)
values ('VISIT_REMINDERS', now(), '{"status":"DONE","sent":2}')
on conflict (job) do update set last_success_at = excluded.last_success_at, last_result = excluded.last_result;
insert into valtrim.service_automation_runs (job, last_failure_at, last_error)
values ('VISIT_REMINDERS', now(), 'Microsoft 365 rejected the sign-in.')
on conflict (job) do update set last_failure_at = excluded.last_failure_at, last_error = excluded.last_error;
select ok(exists (select 1 from valtrim.service_automation_runs
  where job = 'VISIT_REMINDERS' and last_success_at is not null and last_result ->> 'sent' = '2'
    and last_failure_at is not null and last_error = 'Microsoft 365 rejected the sign-in.'),
  'A run keeps its last good run and its last error side by side');
select throws_ok($$insert into valtrim.service_automation_runs (job) values ('UNKNOWN_TASK')$$,
  '23514', null, 'Only known tasks are recorded');
select throws_ok($$update valtrim.service_automation_runs set last_error = 'x' where job = 'EMAIL_PHOTOS'$$,
  '23514', null, 'An error needs its time');

-- Coordinators read the runs; field users do not.
create temporary table runs_fixture as select gen_random_uuid() as admin_id, gen_random_uuid() as field_id;
insert into auth.users(id, email, raw_user_meta_data)
select admin_id, admin_id::text || '@example.com', '{"name":"Runs Admin Test"}'::jsonb from runs_fixture
union all select field_id, field_id::text || '@example.com', '{"name":"Runs Field Test"}'::jsonb from runs_fixture;
update valtrim.app_users set role = 'CUSTOMER_SERVICE', is_active = true where id = (select admin_id from runs_fixture);
update valtrim.app_users set role = 'FIELD', is_active = true where id = (select field_id from runs_fixture);
grant select on runs_fixture to authenticated;
select set_config('request.jwt.claim.sub', field_id::text, true) from runs_fixture;
set local role authenticated;
select is((select count(*) from valtrim.service_automation_runs), 0::bigint, 'Field users do not see the runs');
reset role;
select set_config('request.jwt.claim.sub', admin_id::text, true) from runs_fixture;
set local role authenticated;
select is((select count(*) from valtrim.service_automation_runs), 8::bigint, 'Customer Service sees every task');
select throws_ok($$update valtrim.service_automation_runs set last_result = '{}' where job = 'EMAIL_PHOTOS'$$,
  '42501', null, 'Customer Service cannot change a run');
reset role;

select * from finish();
rollback;
