// Loads the calendar rules into the shared scheduling module, so date checks, business
// days, capacity and reminders use what the database holds: the holidays
// (service_holidays, decided 24 Nov 2026), the workday and the proposal reminder delay
// (service_scheduling_settings, M3 7 Dec 2026). Each Edge Function that validates a
// visit date, counts business days or sends reminders calls it first.
import { setCustomerServiceHolidays, setCustomerServiceSettings } from "./customerServiceScheduling.mjs";
import type { serviceClient } from "./supabase.ts";

export async function loadCustomerServiceCalendarRules(admin: ReturnType<typeof serviceClient>) {
  const [holidays, settings] = await Promise.all([
    admin.from("service_holidays").select("holiday_date, name"),
    admin.from("service_scheduling_settings")
      .select("workday_starts_at, workday_ends_at, reminder_after_hours").eq("id", 1).maybeSingle(),
  ]);
  if (holidays.error) throw holidays.error;
  if (settings.error) throw settings.error;
  setCustomerServiceHolidays((holidays.data ?? []).map((row) => ({ date: String(row.holiday_date), name: String(row.name) })));
  setCustomerServiceSettings(settings.data);
}
