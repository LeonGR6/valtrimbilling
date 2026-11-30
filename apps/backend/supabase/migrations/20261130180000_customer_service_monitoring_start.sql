-- Monitoring started in two steps in the development project: the rows of
-- service_automation_runs were created on 27 Nov 2026 (part M1), but the functions only
-- began recording their runs on 30 Nov 2026 at 6:00 AM California time (part M2). A task
-- that has not recorded a run yet counts from its row's created_at, so the traffic check
-- (once a day, at 4 PM) showed as late although it ran every day: a false alarm.
-- Decided 30 Nov 2026: for the tasks with nothing recorded yet, monitoring counts from
-- when recording began. In a new project the rows are created with the functions, after
-- that time, so nothing changes there.
begin;

update valtrim.service_automation_runs
set created_at = timestamptz '2026-11-30 06:00:00 America/Los_Angeles'
where last_success_at is null
  and last_failure_at is null
  and created_at < timestamptz '2026-11-30 06:00:00 America/Los_Angeles';

commit;
