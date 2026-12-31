begin;

-- M3 (7 Dec 2026): Customer Service works only in California. Every date and clock
-- (due dates, proposals, reminders, the calendar and the Edge Functions) is computed in
-- America/Los_Angeles, so the setting cannot hold another zone: a different value would
-- change nothing and mislead whoever reads it.
alter table valtrim.service_scheduling_settings
  add constraint service_scheduling_settings_time_zone_fixed_check
    check (time_zone = 'America/Los_Angeles');

revoke update (time_zone) on valtrim.service_scheduling_settings from authenticated;

comment on column valtrim.service_scheduling_settings.time_zone is
  'Fixed to America/Los_Angeles (M3, 7 Dec 2026): the application computes every Customer Service date in California.';
comment on column valtrim.service_scheduling_settings.business_days_to_complete is
  'Fixed to 5 on purpose (service_scheduling_settings_five_day_check): the 5-business-day deadline is met to the letter (confirmed 7 Dec 2026).';
comment on column valtrim.service_scheduling_settings.workday_starts_at is
  'Read by the planner and the Edge Functions (M3, 7 Dec 2026): visits must fit within the workday.';
comment on column valtrim.service_scheduling_settings.workday_ends_at is
  'Read by the planner and the Edge Functions (M3, 7 Dec 2026): visits must fit within the workday.';
comment on column valtrim.service_scheduling_settings.reminder_after_hours is
  'Read by customer-service-proposal-reminders and the screen (M3, 7 Dec 2026): hours after sending a proposal before its reminder.';

-- The holidays were entered through 2028 (24 Nov 2026). The same six US holidays for
-- 2029-2032: a Saturday holiday is observed on the Friday before and a Sunday one on
-- the Monday after; the day after Thanksgiving is a work day. New Year's Day 2033 falls
-- on a Saturday, so it is observed on Friday 31 Dec 2032.
insert into valtrim.service_holidays (holiday_date, name) values
  ('2029-01-01', 'New Year''s Day'),
  ('2029-05-28', 'Memorial Day'),
  ('2029-07-04', 'Independence Day'),
  ('2029-09-03', 'Labor Day'),
  ('2029-11-22', 'Thanksgiving Day'),
  ('2029-12-25', 'Christmas Day'),
  ('2030-01-01', 'New Year''s Day'),
  ('2030-05-27', 'Memorial Day'),
  ('2030-07-04', 'Independence Day'),
  ('2030-09-02', 'Labor Day'),
  ('2030-11-28', 'Thanksgiving Day'),
  ('2030-12-25', 'Christmas Day'),
  ('2031-01-01', 'New Year''s Day'),
  ('2031-05-26', 'Memorial Day'),
  ('2031-07-04', 'Independence Day'),
  ('2031-09-01', 'Labor Day'),
  ('2031-11-27', 'Thanksgiving Day'),
  ('2031-12-25', 'Christmas Day'),
  ('2032-01-01', 'New Year''s Day'),
  ('2032-05-31', 'Memorial Day'),
  ('2032-07-05', 'Independence Day'),
  ('2032-09-06', 'Labor Day'),
  ('2032-11-25', 'Thanksgiving Day'),
  ('2032-12-24', 'Christmas Day'),
  ('2032-12-31', 'New Year''s Day')
on conflict do nothing;

commit;
