-- Plan v2 step 1.5 (findings A6 and A7), 30 Nov 2026: only the scheduler can run the
-- five scheduled Customer Service tasks, and they no longer depend on the email import's
-- configuration.
--
-- A6. Until now pg_cron called each function with no credential, and the functions have
-- verify_jwt = false: anyone with the project address (it is in the app's bundle) could
-- run them, spend Microsoft 365 and Google quota, or run the traffic check early so the
-- 4 PM one is skipped. Now each call carries a single-use pass: a random value stored here
-- for that task, valid for 3 minutes. The function asks the database to consume it before
-- doing anything (consume_customer_service_scheduled_call); a missing, wrong, used or
-- expired pass gets 401. No key is stored in pg_net or in the functions: the pass is only
-- worth one call of one task.
--
-- A7. The five tasks read the project address from the email import's row
-- (private.customer_service_email_automation). Recreating that row stopped them without a
-- message. The address now lives in private.customer_service_scheduler. It is copied from
-- the email row when there is one; a new project sets it once (see CUSTOMER_SERVICE_LIVE.md).
--
-- Order: this migration first (the functions deployed today ignore the pass, so they keep
-- running), then the functions that require it.
begin;

create table private.customer_service_scheduler (
  singleton boolean primary key default true check (singleton),
  project_url text not null check (project_url ~ '^https://[a-z0-9]{20}[.]supabase[.]co$'),
  updated_at timestamptz not null default clock_timestamp()
);
comment on table private.customer_service_scheduler is
  'The project address the scheduled Customer Service tasks call, apart from the email import configuration.';

insert into private.customer_service_scheduler (project_url)
select automation.project_url
from private.customer_service_email_automation automation
where automation.singleton
on conflict (singleton) do nothing;

-- The last pass issued for each task. A new call replaces it, so at most one is valid.
create table private.customer_service_scheduled_calls (
  job text primary key
    check (job in ('APPOINTMENT_TRANSITIONS', 'EMAIL_PHOTOS', 'PROPOSAL_REMINDERS', 'VISIT_REMINDERS', 'TRAVEL_CHECK')),
  pass uuid not null,
  expires_at timestamptz not null,
  claimed_at timestamptz,
  issued_at timestamptz not null default clock_timestamp()
);

alter table private.customer_service_scheduler enable row level security;
alter table private.customer_service_scheduled_calls enable row level security;
revoke all on private.customer_service_scheduler, private.customer_service_scheduled_calls
  from public, anon, authenticated, service_role;

-- Called by pg_cron. Without a project address nothing is called: the task's last good
-- run ages and Customer Service shows it as late.
create function private.call_customer_service_scheduled_task(p_job text, p_function text, p_timeout_ms integer)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_pass uuid := gen_random_uuid();
begin
  select scheduler.project_url into v_url from private.customer_service_scheduler scheduler where scheduler.singleton;
  if v_url is null then
    raise warning 'Customer Service scheduler has no project address; % was not called', p_job;
    return null;
  end if;

  insert into private.customer_service_scheduled_calls (job, pass, expires_at)
  values (p_job, v_pass, clock_timestamp() + interval '3 minutes')
  on conflict (job) do update
  set pass = excluded.pass, expires_at = excluded.expires_at, claimed_at = null, issued_at = clock_timestamp();

  return net.http_post(
    url := v_url || '/functions/v1/' || p_function,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-valtrim-scheduled-call', v_pass),
    body := '{}'::jsonb,
    timeout_milliseconds := p_timeout_ms
  );
end;
$$;
revoke all on function private.call_customer_service_scheduled_task(text, text, integer)
  from public, anon, authenticated, service_role;

-- Called by the function before it does anything. True once per pass, while it is valid.
create function valtrim.consume_customer_service_scheduled_call(p_job text, p_pass uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update private.customer_service_scheduled_calls call
  set claimed_at = clock_timestamp()
  where call.job = p_job
    and call.pass = p_pass
    and call.claimed_at is null
    and call.expires_at > clock_timestamp();
  return found;
end;
$$;
revoke all on function valtrim.consume_customer_service_scheduled_call(text, uuid) from public, anon, authenticated;
grant execute on function valtrim.consume_customer_service_scheduled_call(text, uuid) to service_role;
comment on function valtrim.consume_customer_service_scheduled_call(text, uuid) is
  'Service role only. Consumes the single-use pass pg_cron sent with a scheduled Customer Service task call; true once, while valid.';

-- The same five jobs, schedules and run-detail cleanup, now calling through the pass.
-- cron.schedule with an existing name replaces that job.
select cron.schedule('customer-service-appointment-transitions', '* * * * *', $cron$
  select private.call_customer_service_scheduled_task(
    'APPOINTMENT_TRANSITIONS', 'customer-service-appointment-transitions', 30000);
  delete from cron.job_run_details
  where jobid = (select jobid from cron.job where jobname = 'customer-service-appointment-transitions')
    and end_time < now() - interval '1 day';
$cron$);

select cron.schedule('customer-service-email-photos', '* * * * *', $cron$
  select private.call_customer_service_scheduled_task('EMAIL_PHOTOS', 'customer-service-email-photos', 60000);
  delete from cron.job_run_details
  where jobid = (select jobid from cron.job where jobname = 'customer-service-email-photos')
    and end_time < now() - interval '7 days';
$cron$);

select cron.schedule('customer-service-proposal-reminders', '*/15 * * * *', $cron$
  select private.call_customer_service_scheduled_task(
    'PROPOSAL_REMINDERS', 'customer-service-proposal-reminders', 60000);
  delete from cron.job_run_details
  where jobid = (select jobid from cron.job where jobname = 'customer-service-proposal-reminders')
    and end_time < now() - interval '7 days';
$cron$);

select cron.schedule('customer-service-visit-reminders', '*/15 * * * *', $cron$
  select private.call_customer_service_scheduled_task('VISIT_REMINDERS', 'customer-service-visit-reminders', 60000);
  delete from cron.job_run_details
  where jobid = (select jobid from cron.job where jobname = 'customer-service-visit-reminders')
    and end_time < now() - interval '7 days';
$cron$);

select cron.schedule('customer-service-travel-check', '0 0 * * *', $cron$
  select private.call_customer_service_scheduled_task('TRAVEL_CHECK', 'customer-service-travel-check', 60000);
  delete from cron.job_run_details
  where jobid = (select jobid from cron.job where jobname = 'customer-service-travel-check')
    and end_time < now() - interval '7 days';
$cron$);

notify pgrst, 'reload schema';

commit;
