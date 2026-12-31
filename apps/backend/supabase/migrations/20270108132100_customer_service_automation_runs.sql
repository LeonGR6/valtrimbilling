-- Customer Service monitoring, part M1 (27 Nov 2026; plan in
-- docs/customer-service-monitoring-plan.md, plan v2 point 0.5).
-- pg_cron fires each scheduled Edge Function and reads no answer, so a failing task went
-- unnoticed. Each function now records here, when it ends, its last good run or its last
-- error (part M2). Customer Service shows a notice when a task has gone longer than its
-- margin without a good run (part M3). A task whose function never starts records nothing,
-- so its last good run ages and the notice appears too.
-- Only the record lives here; the margins and the notice live in the frontend.
begin;

create table valtrim.service_automation_runs (
  job text primary key
    check (job in ('APPOINTMENT_TRANSITIONS', 'EMAIL_PHOTOS', 'PROPOSAL_REMINDERS', 'VISIT_REMINDERS', 'TRAVEL_CHECK')),
  last_success_at timestamptz,
  last_result jsonb,
  last_failure_at timestamptz,
  last_error varchar(500),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  constraint service_automation_runs_result_check check (last_result is null or jsonb_typeof(last_result) = 'object'),
  constraint service_automation_runs_error_check check ((last_failure_at is null) = (last_error is null))
);
comment on table valtrim.service_automation_runs is
  'One row per scheduled Customer Service Edge Function: its last good run (with a summary) and its last error. Written by the functions (service role); read by whoever works Customer Service.';

create trigger service_automation_runs_set_updated_at
before update on valtrim.service_automation_runs
for each row execute function valtrim.set_updated_at();

alter table valtrim.service_automation_runs enable row level security;
revoke all on valtrim.service_automation_runs from public, anon, authenticated;
grant select on valtrim.service_automation_runs to authenticated;
grant select, insert, update on valtrim.service_automation_runs to service_role;

create policy service_automation_runs_select
on valtrim.service_automation_runs for select to authenticated
using ((select private.has_customer_service_access()));

-- A task that has never run shows as never run.
insert into valtrim.service_automation_runs (job) values
  ('APPOINTMENT_TRANSITIONS'), ('EMAIL_PHOTOS'), ('PROPOSAL_REMINDERS'), ('VISIT_REMINDERS'), ('TRAVEL_CHECK')
on conflict (job) do nothing;

notify pgrst, 'reload schema';

commit;
