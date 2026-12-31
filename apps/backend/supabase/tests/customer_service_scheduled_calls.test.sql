begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- Plan v2 step 1.5 (30 Nov 2026): only pg_cron runs the five scheduled tasks.

-- A7: the tasks have their own project address, apart from the email import.
-- A new project has no address until an operator saves it, so the test brings its own.
insert into private.customer_service_scheduler (project_url) values ('https://aaaaaaaaaaaaaaaaaaaa.supabase.co')
on conflict (singleton) do nothing;
select has_table('private', 'customer_service_scheduler', 'The scheduled tasks have their own project address');
select ok(
  (select project_url from private.customer_service_scheduler where singleton) ~ '^https://[a-z0-9]{20}[.]supabase[.]co$',
  'The project address is set');
select is(
  (select count(*)::int from cron.job
   where jobname in ('customer-service-appointment-transitions', 'customer-service-email-photos',
     'customer-service-proposal-reminders', 'customer-service-visit-reminders', 'customer-service-travel-check')
     and command like '%private.call_customer_service_scheduled_task(%'
     and command not like '%customer_service_email_automation%'),
  5,
  'The five scheduled tasks call through a pass and no longer read the email import configuration');

-- A6: each call carries a single-use pass for its own task.
select isnt(private.call_customer_service_scheduled_task('TRAVEL_CHECK', 'customer-service-travel-check', 60000), null::bigint,
  'A call is queued');
create temporary table pass_fixture as
select pass from private.customer_service_scheduled_calls where job = 'TRAVEL_CHECK';
select ok(exists (
  select 1 from net.http_request_queue request
  where request.url like '%/functions/v1/customer-service-travel-check'
    and request.headers ->> 'x-valtrim-scheduled-call' = (select pass::text from pass_fixture)),
  'The request carries the pass');
select ok(valtrim.consume_customer_service_scheduled_call('TRAVEL_CHECK', (select pass from pass_fixture)),
  'The pass runs its task once');
select ok(not valtrim.consume_customer_service_scheduled_call('TRAVEL_CHECK', (select pass from pass_fixture)),
  'A used pass is refused');
select ok(not valtrim.consume_customer_service_scheduled_call('TRAVEL_CHECK', gen_random_uuid()),
  'A made-up pass is refused');

select private.call_customer_service_scheduled_task('VISIT_REMINDERS', 'customer-service-visit-reminders', 60000);
select ok(not valtrim.consume_customer_service_scheduled_call('PROPOSAL_REMINDERS',
  (select pass from private.customer_service_scheduled_calls where job = 'VISIT_REMINDERS')),
  'A pass only runs its own task');
create temporary table old_pass as select pass from private.customer_service_scheduled_calls where job = 'VISIT_REMINDERS';
select private.call_customer_service_scheduled_task('VISIT_REMINDERS', 'customer-service-visit-reminders', 60000);
select ok(not valtrim.consume_customer_service_scheduled_call('VISIT_REMINDERS', (select pass from old_pass)),
  'A newer call replaces the previous pass');
update private.customer_service_scheduled_calls set expires_at = clock_timestamp() - interval '1 second'
where job = 'VISIT_REMINDERS';
select ok(not valtrim.consume_customer_service_scheduled_call('VISIT_REMINDERS',
  (select pass from private.customer_service_scheduled_calls where job = 'VISIT_REMINDERS')),
  'An expired pass is refused');

-- Without a project address nothing is called.
delete from private.customer_service_scheduler;
select is(private.call_customer_service_scheduled_task('EMAIL_PHOTOS', 'customer-service-email-photos', 60000), null::bigint,
  'Without a project address no call is made');

-- Who can do what.
select ok(has_function_privilege('service_role', 'valtrim.consume_customer_service_scheduled_call(text,uuid)', 'execute'),
  'The functions consume passes');
select ok(not has_function_privilege('authenticated', 'valtrim.consume_customer_service_scheduled_call(text,uuid)', 'execute'),
  'Browsers cannot consume a pass');
select ok(not has_function_privilege('anon', 'valtrim.consume_customer_service_scheduled_call(text,uuid)', 'execute'),
  'Anonymous callers cannot consume a pass');
select ok(not has_function_privilege('service_role', 'private.call_customer_service_scheduled_task(text,text,integer)', 'execute'),
  'Only the scheduler issues passes');
select ok(not has_table_privilege('service_role', 'private.customer_service_scheduled_calls', 'select'),
  'Passes cannot be read through the API');

select * from finish();
rollback;
