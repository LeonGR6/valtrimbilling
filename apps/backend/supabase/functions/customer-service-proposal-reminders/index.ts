// Follow-ups of proposals still waiting for the customer (block B, step B7, and the
// review of 23 Nov 2026). pg_cron calls it every 15 minutes; emails go out only from
// 8:00 AM to 6:00 PM California time.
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
// Each run is recorded in service_automation_runs (monitoring, M2).
//
// Only pg_cron runs it (plan v2 step 1.5, 30 Nov 2026): each call carries a single-use pass
// for this task, valid for 3 minutes. A call without a valid one gets 401 and does nothing.
import { json } from "../_shared/cors.ts";
import { runAutomation } from "../_shared/customerServiceAutomationRuns.ts";
import { refuseUnscheduledCall } from "../_shared/customerServiceScheduledCall.ts";
import { type AdminClient, customerEmailDeliveryFromEnv } from "../_shared/customerServiceCoordinator.ts";
import { dueCoordinatorNotices, type NoticeProposalRow } from "../_shared/customerServiceCoordinatorNotices.ts";
import { dueReminders, reminderCutoff, type ReminderProposalRow } from "../_shared/customerServiceProposalReminders.ts";
import { claimReminders, sendClaimedReminders } from "../_shared/customerServiceReminderRetries.ts";
import {
  sendCoordinatorNotice,
  sendProposalInvitation,
  sendProposalReminder,
} from "../_shared/customerServiceReminderSenders.ts";
import { withinCustomerServiceEmailHours } from "../_shared/customerServiceScheduling.mjs";
import { serviceClient } from "../_shared/supabase.ts";

type Delivery = Awaited<ReturnType<typeof customerEmailDeliveryFromEnv>>;
const OPTIONS = "service_proposal_options!service_proposal_options_proposal_id_fkey";

async function sendPendingInvitations(admin: AdminClient, delivery: Delivery, now: Date) {
  if (!withinCustomerServiceEmailHours(now)) return { sent: 0, retrying: 0, failed: 0 };
  const pending = await admin.from("service_reminder_deliveries")
    .select("target_id, status, claimed_until, next_attempt_at")
    .eq("kind", "PROPOSAL_INVITATION")
    .in("status", ["CLAIMED", "RETRY"]);
  if (pending.error) throw pending.error;
  const due = ((pending.data ?? []) as { target_id: number; status: string; claimed_until: string | null; next_attempt_at: string | null }[])
    .filter((row) => Date.parse((row.status === "RETRY" ? row.next_attempt_at : row.claimed_until) ?? "") <= now.getTime())
    .map((row) => Number(row.target_id));
  const claimed = await claimReminders(admin, "PROPOSAL_INVITATION", due);
  return await sendClaimedReminders({
    admin,
    kind: "PROPOSAL_INVITATION",
    claimed,
    now,
    send: (proposalId) => sendProposalInvitation(admin, proposalId, { delivery, now }),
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
    send: (proposalId) => sendProposalReminder(admin, proposalId, { delivery, now }),
  });
}

async function notifyCoordinators(admin: AdminClient, now: Date) {
  const waiting = await admin.from("service_proposals")
    .select(`id, request_id, status, sender_mailbox, sent_at, builder_contacted_at, builder_call_notified_at, days_passed_notified_at, ${OPTIONS}(window_starts_at)`)
    .eq("status", "SENT")
    .or("builder_call_notified_at.is.null,days_passed_notified_at.is.null");
  if (waiting.error) throw waiting.error;
  const due = dueCoordinatorNotices((waiting.data ?? []) as unknown as NoticeProposalRow[], now);
  const counts = { sent: 0, retrying: 0, failed: 0 };
  for (const [kind, rows] of [["BUILDER_CALL", due.builderCall], ["DAYS_PASSED", due.daysPassed]] as const) {
    const claimed = await claimReminders(admin, kind, rows.map((row) => row.id));
    const result = await sendClaimedReminders({
      admin,
      kind,
      claimed,
      now,
      send: (proposalId) => sendCoordinatorNotice(admin, kind, proposalId),
    });
    counts.sent += result.sent;
    counts.retrying += result.retrying;
    counts.failed += result.failed;
  }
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
    work: async () => {
      const delivery = await customerEmailDeliveryFromEnv(admin);
      // Nothing is claimed while emails are off or blocked, so everything waits.
      if (delivery.mode === "OFF") return { status: "EMAILS_OFF", reason: delivery.reason ?? null };

      const now = new Date();
      // Invitations first: a proposal's reminder and notices wait until its invitation is sent.
      const invitations = await sendPendingInvitations(admin, delivery, now);
      const reminders = await remindCustomers(admin, delivery, now);
      const notices = await notifyCoordinators(admin, now);
      return { status: "DONE", invitations, reminders, notices };
    },
  });
  return json(run.body, run.status);
});
