-- Plan v2 step 1.8 (2 Dec 2026): adding, changing or removing a holiday gives the open
-- requests the due date the new days give, as the migrations of 24 and 25 Nov did by hand.
-- An admin edits service_holidays directly, so nobody has to remember this step. It only
-- refreshes the derived due_on with calculate_business_due_date, the rule that already
-- lives here; the requests' own triggers (updated_at, audit) run as on any other write.
-- Completed and closed requests keep the due date they had.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create function private.recalculate_open_service_due_dates()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business_days integer := coalesce(
    (select settings.business_days_to_complete from valtrim.service_scheduling_settings settings where settings.id = 1), 5);
begin
  update valtrim.service_requests request
  set due_on = valtrim.calculate_business_due_date(request.reported_on, v_business_days)
  where request.closed_at is null
    and request.workflow_stage <> 'COMPLETED'
    and request.reported_on is not null
    and request.due_on is distinct from valtrim.calculate_business_due_date(request.reported_on, v_business_days);
  return null;
end;
$$;

revoke all on function private.recalculate_open_service_due_dates() from public, anon, authenticated;

-- Once per statement, however many days it changed.
create trigger service_holidays_recalculate_due_dates
after insert or update or delete or truncate on valtrim.service_holidays
for each statement execute function private.recalculate_open_service_due_dates();

commit;
