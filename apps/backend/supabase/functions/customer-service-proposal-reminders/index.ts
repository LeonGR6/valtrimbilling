// Follow-ups of proposals still waiting for the customer (block B, step B7, and the
// review of 23 Nov 2026). pg_cron calls it every 15 minutes; emails go out only from
// 8:00 AM to 6:00 PM California time, except the retries of M1 below.
// - First, the invitations that did not go out when the proposal was sent (plan v2 step
//   1.4, 1 Dec 2026): the sending stopped (its claim expired) or Microsoft was busy (its
//   retry time came). One that fails for good closes its proposal and releases the days.
// - The 24-hour reminder to the customer, from the mailbox that sent the proposal.
// - The 48-hour email to that coordinator to call the Builder's superintendent.
// - The email to that coordinator when every offered day started without an answer.
// Each one is claimed, sent, and only then recorded as done (plan v2 step 1.3, 30 Nov
// 2026): a run that stops leaves its claims to the next run, a passing error is tried
// again 15 minutes later (up to 3 attempts, the next morning if the hours ended), and
// anything else fails and shows in Customer Service with Resend.
// - M1 (7 Dec 2026): the emails sent when someone acts (confirmation, visit moved, visit
//   cancelled, and the coordinator's notices when the customer answers) that met a passing
//   error or whose sending stopped, at any hour: they answer something that just happened.
// - M2 (7 Dec 2026): the notices to the coordinator about a day the customer picked that is
//   still not approved, the business day before it and when it starts.
// - 23 Dec 2026: a Resend that stopped halfway goes back to the failed list, and a step that
//   fails never keeps the next ones from running.
// Each run is recorded in service_automation_runs (monitoring, M2).
//
// Only pg_cron runs it (plan v2 step 1.5, 30 Nov 2026): each call carries a single-use pass
// for this task, valid for 3 minutes. A call without a valid one gets 401 and does nothing.
import { json } from "../_shared/cors.ts";
import { runAutomation, runSteps } from "../_shared/customerServiceAutomationRuns.ts";
import { refuseUnscheduledCall } from "../_shared/customerServiceScheduledCall.ts";
import { type AdminClient, customerEmailDeliveryFromEnv } from "../_shared/customerServiceCoordinator.ts";
import {
  dueCoordinatorNotices,
  duePickedDayNotices,
  type NoticeProposalRow,
  type PickedDayRow,
} from "../_shared/customerServiceCoordinatorNotices.ts";
import { loadCustomerServiceCalendarRules } from "../_shared/customerServiceHolidays.ts";
import { dueReminders, reminderCutoff, type ReminderProposalRow } from "../_shared/customerServiceProposalReminders.ts";
import {
  ACTION_EMAIL_KINDS,
  claimReminders,
  PROPOSAL_FOLLOW_UP_KINDS,
  sendClaimedReminders,
  settleStoppedEmails,
  tryEach,
  waitingDeliveries,
} from "../_shared/customerServiceReminderRetries.ts";
import {
  sendAnswerNotice,
  sendCoordinatorNotice,
  sendProposalInvitation,
  sendProposalReminder,
  sendReminder,
} from "../_shared/customerServiceReminderSenders.ts";
import { withinCustomerServiceEmailHours } from "../_shared/customerServiceScheduling.mjs";
import { serviceClient } from "../_shared/supabase.ts";

type Delivery = Awaited<ReturnType<typeof customerEmailDeliveryFromEnv>>;
type Counts = { sent: number; retrying: number; failed: number; skipped: number };
const OPTIONS = "service_proposal_options!service_proposal_options_proposal_id_fkey";
const none = (): Counts => ({ sent: 0, retrying: 0, failed: 0, skipped: 0 });
const add = (total: Counts, part: Counts) => {
  for (const key of Object.keys(total) as (keyof Counts)[]) total[key] += part[key];
  return total;
};

async function sendPendingInvitations(admin: AdminClient, delivery: Delivery, now: Date) {
  if (!withinCustomerServiceEmailHours(now)) return none();
  const due = (await waitingDeliveries(admin, ["PROPOSAL_INVITATION"], now)).get("PROPOSAL_INVITATION") ?? [];
  const claimed = await claimReminders(admin, "PROPOSAL_INVITATION", due);
  return await sendClaimedReminders({
    admin,
    kind: "PROPOSAL_INVITATION",
    claimed,
    now,
    send: (proposalId, mark) => sendProposalInvitation(admin, proposalId, { delivery, now, mark }),
  });
}

async function remindCustomers(admin: AdminClient, delivery: Delivery, now: Date) {
  const waiting = await admin.from("service_proposals")
    // Proposals and options are linked twice (an option's proposal, a proposal's
    // accepted option); the options of each proposal are the first link.
    .select(`id, public_id, request_id, status, sender_mailbox, sent_at, reminder_sent_at, created_by, ${OPTIONS}(option_number, window_starts_at)`)
    .eq("status", "SENT")
    .is("reminder_sent_at", null)
    .lte("sent_at", reminderCutoff(now).toISOString());
  if (waiting.error) throw waiting.error;
  const due = dueReminders((waiting.data ?? []) as unknown as ReminderProposalRow[], now);
  const claimed = await claimReminders(admin, "PROPOSAL_REMINDER", due.map((reminder) => reminder.proposalId));
  return await sendClaimedReminders({
    admin,
    kind: "PROPOSAL_REMINDER",
    claimed,
    now,
    send: (proposalId, mark) => sendProposalReminder(admin, proposalId, { delivery, now, mark }),
  });
}

// M1: the emails sent when someone acts that wait for another attempt, at any hour.
async function retryActionEmails(admin: AdminClient, delivery: Delivery, now: Date) {
  const counts = none();
  await tryEach(await waitingDeliveries(admin, ACTION_EMAIL_KINDS, now), async ([kind, due]) => {
    const claimed = await claimReminders(admin, kind, due);
    add(counts, await sendClaimedReminders({
      admin,
      kind,
      claimed,
      now,
      send: (targetId, mark) => sendReminder(admin, kind, targetId, { delivery, now, mark }),
    }));
  });
  return counts;
}

// M2: the days customers picked that are still held, whose notice is due.
async function noticePickedDays(admin: AdminClient, delivery: Delivery, now: Date) {
  const counts = none();
  const held = await admin.from("service_proposal_holds")
    .select("proposal_id, window_starts_at").eq("picked_by_customer", true);
  if (held.error) throw held.error;
  const holds = (held.data ?? []) as { proposal_id: number; window_starts_at: string }[];
  if (!holds.length) return counts;
  const answered = await admin.from("service_proposals").select("id, responded_at")
    .in("id", holds.map((row) => row.proposal_id));
  if (answered.error) throw answered.error;
  const respondedAt = new Map((answered.data ?? []).map((row) => [Number(row.id), row.responded_at as string | null]));
  // Holidays are not business days: the "soon" notice goes out the business day before
  // (the calendar rules are loaded before this step).
  const due = duePickedDayNotices(
    holds.map((row): PickedDayRow => ({ ...row, responded_at: respondedAt.get(Number(row.proposal_id)) ?? null })),
    now,
  );
  await tryEach([["PICKED_DAY_SOON", due.soon], ["PICKED_DAY_STARTED", due.started]] as const, async ([kind, ids]) => {
    const claimed = await claimReminders(admin, kind, ids);
    add(counts, await sendClaimedReminders({
      admin,
      kind,
      claimed,
      now,
      send: (proposalId, mark) => sendAnswerNotice(admin, kind, proposalId, { delivery, now, mark }),
    }));
  });
  return counts;
}

async function notifyCoordinators(admin: AdminClient, delivery: Delivery, now: Date) {
  const waiting = await admin.from("service_proposals")
    .select(`id, request_id, status, sender_mailbox, sent_at, builder_contacted_at, builder_call_notified_at, days_passed_notified_at, ${OPTIONS}(window_starts_at)`)
    .eq("status", "SENT")
    .or("builder_call_notified_at.is.null,days_passed_notified_at.is.null");
  if (waiting.error) throw waiting.error;
  const due = dueCoordinatorNotices((waiting.data ?? []) as unknown as NoticeProposalRow[], now);
  const counts = none();
  await tryEach([["BUILDER_CALL", due.builderCall], ["DAYS_PASSED", due.daysPassed]] as const, async ([kind, rows]) => {
    const claimed = await claimReminders(admin, kind, rows.map((row) => row.id));
    const result = await sendClaimedReminders({
      admin,
      kind,
      claimed,
      now,
      send: (proposalId, mark) => sendCoordinatorNotice(admin, kind, proposalId, { delivery, mark }),
    });
    add(counts, result);
  });
  return counts;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  const admin = serviceClient();
  const refused = await refuseUnscheduledCall(admin, "PROPOSAL_REMINDERS", req);
  if (refused) return refused;
  const run = await runAutomation({
    admin,
    job: "PROPOSAL_REMINDERS",
    failure: "The follow-ups could not be sent.",
    work: async (failed) => {
      const now = new Date();
      // Sends nothing, so it also runs while emails are off.
      const settled = await runSteps({ stopped: () => settleStoppedEmails(admin, PROPOSAL_FOLLOW_UP_KINDS, now) }, failed);
      const delivery = await customerEmailDeliveryFromEnv(admin);
      // Nothing is claimed while emails are off or blocked, so everything waits.
      if (delivery.mode === "OFF") return { status: "EMAILS_OFF", reason: delivery.reason ?? null, ...settled };

      // Holidays, workday and the reminder delay (M3, 7 Dec 2026), before a step that counts days or
      // hours picks anything. The invitations and what answers someone's action do not need them.
      let rules: Promise<void> | undefined;
      const withRules = async (step: () => Promise<Counts>) => {
        await (rules ??= loadCustomerServiceCalendarRules(admin));
        return await step();
      };
      const steps = await runSteps({
        // Invitations first: a proposal's reminder and notices wait until its invitation is sent.
        invitations: () => sendPendingInvitations(admin, delivery, now),
        reminders: () => withRules(() => remindCustomers(admin, delivery, now)),
        notices: () => withRules(() => notifyCoordinators(admin, delivery, now)),
        actionEmails: () => retryActionEmails(admin, delivery, now),
        pickedDays: () => withRules(() => noticePickedDays(admin, delivery, now)),
      }, failed);
      return { status: "DONE", ...settled, ...steps };
    },
  });
  return json(run.body, run.status);
});
