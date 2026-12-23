-- Customer Service: the scheduling settings' default duration accepts 15 to 120 minutes.
--
-- service_scheduling_settings.default_duration_minutes accepted up to 720 since phase 1a.
-- A visit has to fit a customer's two-hour arrival window, so the default now stops at
-- 120 (decided 7 Dec 2026). The only row holds 60, so the new check is validated on the
-- spot. No code reads this column today; requests keep their own cap of 110 minutes.
begin;

alter table valtrim.service_scheduling_settings
  drop constraint service_scheduling_settings_default_duration_minutes_check,
  add constraint service_scheduling_settings_default_duration_minutes_check
    check (default_duration_minutes between 15 and 120);

commit;
