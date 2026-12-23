// The reminder of a confirmed visit, the business day before from 3:00 PM California time
// (decided 23 Nov 2026). pg_cron calls it every 15 minutes. It picks the scheduled visits
// due for a reminder and emails each customer from the mailbox of the proposal that booked
// the visit, or of the coordinator who registered it, recorded in service_communications
// as a REMINDER with kind VISIT.
// Each one is claimed, sent, and only then recorded as done (plan v2 step 1.3, 30 Nov
// 2026): a run that stops leaves its claims to the next run, and a passing error is tried
// again 15 minutes later, up to 3 attempts. One that cannot be sent before 6:00 PM fails
// then, as anything else that fails, and shows in Customer Service with Resend.
// 23 Dec 2026: a Resend that stopped halfway goes back to the failed list, and what fails while
// closing yesterday's reminders never keeps today's from going out.
// Each run is recorded in service_automation_runs (monitoring, M2).
//
// Only pg_cron runs it (plan v2 step 1.5, 30 Nov 2026): each call carries a single-use pass
// for this task, valid for 3 minutes. A call without a valid one gets 401 and does nothing.
import { json } from "../_shared/cors.ts";
import { runAutomation, runSteps } from "../_shared/customerServiceAutomationRuns.ts";
import { refuseUnscheduledCall } from "../_shared/customerServiceScheduledCall.ts";
import { type AdminClient as Admin, customerEmailDeliveryFromEnv } from "../_shared/customerServiceCoordinator.ts";
import { loadCustomerServiceCalendarRules } from "../_shared/customerServiceHolidays.ts";
import {
  claimReminders,
  finishReminder,
  sendClaimedReminders,
  settleStoppedEmails,
  visitReminderClosesAt,
} from "../_shared/customerServiceReminderRetries.ts";
import { sendVisitReminder } from "../_shared/customerServiceReminderSenders.ts";
import { californiaClockAt } from "../_shared/customerServiceScheduling.mjs";
import {
  dueVisitReminders,
  lateVisitReminders,
  type OpenVisitReminder,
  type VisitReminderRow,
  visitReminderSearchEnd,
} from "../_shared/customerServiceVisitReminders.ts";
import { serviceClient } from "../_shared/supabase.ts";

// Reminders still waiting for a retry when their day ended at 6:00 PM fail then.
async function closeLateReminders(admin: Admin, now: Date) {
  const open = await admin.from("service_reminder_deliveries")
    .select("target_id, status, claimed_until, last_error")
    .eq("kind", "VISIT_REMINDER")
    .in("status", ["CLAIMED", "RETRY"]);
  if (open.error) throw open.error;
  const rows = (open.data ?? []) as OpenVisitReminder[];
  if (!rows.length) return 0;
  const appointments = await admin.from("service_appointments")
    .select("id, state, is_current, window_starts_at")
    .in("id", rows.map((row) => row.target_id));
  if (appointments.error) throw appointments.error;
  const late = lateVisitReminders(rows, appointments.data ?? [], now);
  for (const reminder of late) {
    await finishReminder(admin, "VISIT_REMINDER", reminder.appointmentId, { outcome: "FAILED", error: reminder.error });
  }
  return late.length;
}

async function sendVisitReminders(admin: Admin, failed: (error: unknown) => void) {
  const now = new Date();
  // Before the late ones are closed: one that may have gone out must say so, not "could not be
  // sent". It sends nothing, so it also runs while emails are off.
  const settled = await runSteps({ stopped: () => settleStoppedEmails(admin, ["VISIT_REMINDER"], now) }, failed);
  const delivery = await customerEmailDeliveryFromEnv(admin);
  // Nothing is claimed while customer emails are off or blocked, so the reminders wait.
  if (delivery.mode === "OFF") return { status: "EMAILS_OFF", reason: delivery.reason ?? null, ...settled };

  // The business day before a visit skips holidays.
  await loadCustomerServiceCalendarRules(admin);
  // Not when the step above failed: the late ones wait for the next run, unread.
  const { closedLate } = settled.stopped === "FAILED"
    ? { closedLate: 0 }
    : await runSteps({ closedLate: () => closeLateReminders(admin, now) }, failed);
  // Up to the end of the next business day, so holidays next to a weekend never hide a
  // visit (plan v2 step 1.8, 2 Dec 2026).
  const searchEnd = visitReminderSearchEnd(now);
  if (!searchEnd) throw new Error("The next business day could not be computed.");
  const upcoming = await admin.from("service_appointments")
    .select("id, request_id, state, is_current, window_starts_at, created_at, visit_reminder_sent_at")
    .eq("is_current", true)
    .eq("state", "SCHEDULED")
    .is("visit_reminder_sent_at", null)
    .gt("window_starts_at", now.toISOString())
    .lt("window_starts_at", searchEnd.toISOString());
  if (upcoming.error) throw upcoming.error;
  const due = dueVisitReminders((upcoming.data ?? []) as VisitReminderRow[], now);
  const claimed = await claimReminders(admin, "VISIT_REMINDER", due.map((reminder) => reminder.appointmentId));
  // Every due reminder is today's: it stops being useful at 6:00 PM today.
  const closesAt = visitReminderClosesAt(californiaClockAt(now).date);
  const counts = await sendClaimedReminders({
    admin,
    kind: "VISIT_REMINDER",
    claimed,
    now,
    closesAt: () => closesAt,
    send: (appointmentId, mark) => sendVisitReminder(admin, appointmentId, { delivery, now, mark }),
  });
  return { status: due.length || closedLate ? "DONE" : "NONE_DUE", ...counts, closedLate, ...settled };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  const admin = serviceClient();
  const refused = await refuseUnscheduledCall(admin, "VISIT_REMINDERS", req);
  if (refused) return refused;
  const run = await runAutomation({
    admin,
    job: "VISIT_REMINDERS",
    failure: "The visit reminders could not be sent.",
    work: (failed) => sendVisitReminders(admin, failed),
  });
  return json(run.body, run.status);
});
