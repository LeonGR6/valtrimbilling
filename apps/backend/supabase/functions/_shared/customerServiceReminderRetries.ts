// Plan v2 step 1.3 (decided 30 Nov 2026; migration 20270108132600): the reminders and
// coordinator notices sent on their own are claimed, sent, and only then recorded as done.
// - A run that stops leaves its claims to the next run (the claim lasts a few minutes).
// - A passing error (Microsoft busy, or the sign-in) is tried again 15 minutes later, up to
//   3 attempts, within the email hours. A visit reminder that cannot be tried again before
//   6:00 PM of its day fails then: the next day is the visit.
// - Anything else fails for good and shows in Customer Service with a Resend button. An
//   unknown result (no answer from Microsoft) is not retried, so the customer never gets it
//   twice.
// Plan v2 step 1.4 (1 Dec 2026; migration 20270108132700): a proposal's invitation follows the
// same rules. It is claimed when the proposal is sent; a function that stops leaves it to
// the next run, and one that fails for good closes the proposal (the database does that).
// M1 (7 Dec 2026; migration 20270108133900): the emails sent when someone acts (the
// confirmation, visit moved and visit cancelled emails, and the coordinator's notices when the
// customer answers) follow them too, with their retries at any hour. Their first attempt is
// claimed in the same step that saves what was done (saveWithEmail, finding 15). M2: the picked-day notices are claimed like
// the reminders.
// An email that no longer applies when its turn comes (the visit moved, emails are off) is
// SKIPPED: closed without sending and never listed as failed.
// Finding 2 (8 Dec 2026; migration 20270108134400): each attempt is marked as being sent right
// before Microsoft 365 is called (SendMark), and its record names the claimed email. A run that
// stops after the mark is never followed by the same email again: the next claim closes it as
// sent when its record says so, and otherwise fails it for good with Resend.
// 23 Dec 2026: a Resend that stopped comes back to the failed list (settleStoppedEmails), and one
// email or one kind that fails never keeps the next ones from going out (tryEach).
// The database keeps the record (service_reminder_deliveries); these rules live here.
import type { AdminClient } from "./customerServiceCoordinator.ts";
import { californiaInstant, customerServiceEmailHours } from "./customerServiceScheduling.mjs";

// Sent when the coordinator or the customer acts (M1); the rest are sent on their own.
export const ACTION_EMAIL_KINDS = [
  "CUSTOMER_CONFIRMATION",
  "VISIT_MOVED",
  "VISIT_CANCELLED",
  "CUSTOMER_PICKED_DAY",
  "CALL_CUSTOMER",
  "OFFERED_DAY_UNAVAILABLE",
] as const;
export type ActionEmailKind = (typeof ACTION_EMAIL_KINDS)[number];
export type ReminderKind =
  | "PROPOSAL_REMINDER"
  | "BUILDER_CALL"
  | "DAYS_PASSED"
  | "VISIT_REMINDER"
  | "PROPOSAL_INVITATION"
  | "PICKED_DAY_SOON"
  | "PICKED_DAY_STARTED"
  | ActionEmailKind;
export const REMINDER_ATTEMPTS = 3;
export const REMINDER_CLAIM_MINUTES = 10;
export const REMINDER_RETRY_MINUTES = 15;

// to and testMode: where it went, for the coordinator's message. skipped: it no longer
// applies, so it is closed without sending and is not a failure. unconfirmed: it counts as
// sent, but Microsoft 365 did not say so; what the coordinator who sends it again reads.
export type SendOutcome =
  | { sent: true; to?: string; testMode?: boolean; unconfirmed?: string }
  | { sent: false; retryable: boolean; message: string; skipped?: boolean };
export type ReminderSettlement =
  | { outcome: "SENT" }
  | { outcome: "RETRY"; retryAt: string; error: string }
  | { outcome: "FAILED"; error: string }
  | { outcome: "SKIPPED"; error: string };
type Rpc = Pick<AdminClient, "rpc">;

// The claimed email an attempt belongs to (finding 2): marked as being sent right before
// Microsoft 365 is called, and named in the attempt's record (service_communications).
// resentBy: a coordinator sends again an email that already went out (10 Dec 2026). Nothing
// is claimed for it: no run follows it up, and its record names who sent it.
export type SendMark = { kind: ReminderKind; targetId: number; resentBy?: string };

// True when the claim still holds and the mark was written: the email may go out now. An
// email sent again by a coordinator has no claim to mark.
export async function markSending(admin: Rpc, mark: SendMark, mailbox: string): Promise<boolean> {
  if (mark.resentBy !== undefined) return true;
  const { data, error } = await admin.rpc("mark_customer_service_email_sending", {
    p_kind: mark.kind,
    p_target_id: mark.targetId,
    p_mailbox: mailbox,
  });
  if (error) {
    console.error(`A ${mark.kind} email could not be marked as being sent.`, mark.targetId, error.message);
    return false;
  }
  return data === true;
}

// An invitation whose result is unknown (Microsoft did not answer) may have gone out: it
// counts as sent so the customer never gets it twice, and the 24-hour reminder carries the
// same buttons if it did not.
export function invitationOutcome(
  result: { sent: true } | { sent: false; certain: boolean; retryable: boolean; message: string },
): SendOutcome {
  if (result.sent || !result.certain) return { sent: true };
  return { sent: false, retryable: result.retryable, message: result.message };
}

// What to record after one attempt. closesAt: when the email stops being useful today.
export function reminderSettlement({ result, attempt, now, closesAt = null }: {
  result: SendOutcome;
  attempt: number;
  now: Date;
  closesAt?: Date | null;
}): ReminderSettlement {
  if (result.sent) return { outcome: "SENT" };
  if (result.skipped) return { outcome: "SKIPPED", error: result.message };
  if (!result.retryable) return { outcome: "FAILED", error: result.message };
  if (attempt >= REMINDER_ATTEMPTS) {
    return { outcome: "FAILED", error: `${result.message} It was tried ${attempt} times.` };
  }
  const retryAt = new Date(now.getTime() + REMINDER_RETRY_MINUTES * 60_000);
  if (closesAt && retryAt.getTime() >= closesAt.getTime()) {
    return { outcome: "FAILED", error: `${result.message} There was no time left to try again before 6:00 PM.` };
  }
  return { outcome: "RETRY", retryAt: retryAt.toISOString(), error: result.message };
}

// A visit reminder is useful until emails stop on its reminder day (6:00 PM, California).
export function visitReminderClosesAt(reminderDay: string): Date | null {
  return californiaInstant(reminderDay, customerServiceEmailHours.endsAt);
}

// Claims the due reminders that are free; returns each one's attempt number.
export async function claimReminders(admin: Rpc, kind: ReminderKind, targetIds: number[]): Promise<Map<number, number>> {
  if (!targetIds.length) return new Map();
  const { data, error } = await admin.rpc("claim_customer_service_reminders", {
    p_kind: kind,
    p_target_ids: targetIds,
    p_max_attempts: REMINDER_ATTEMPTS,
    p_lease_minutes: REMINDER_CLAIM_MINUTES,
  });
  if (error) throw error;
  return new Map(((data ?? []) as { target_id: number; attempt: number }[])
    .map((row) => [Number(row.target_id), Number(row.attempt)]));
}

export async function finishReminder(admin: Rpc, kind: ReminderKind, targetId: number, settlement: ReminderSettlement) {
  const { error } = await admin.rpc("finish_customer_service_reminder", {
    p_kind: kind,
    p_target_id: targetId,
    p_outcome: settlement.outcome,
    p_error: settlement.outcome === "SENT" ? null : settlement.error,
    p_retry_at: settlement.outcome === "RETRY" ? settlement.retryAt : null,
  });
  if (error) throw error;
}

// Does the work for every item, even when one fails, and then throws the first failure, so the run
// is still recorded as an error (23 Dec 2026).
export async function tryEach<T>(items: Iterable<T>, work: (item: T) => Promise<void>) {
  const failures: unknown[] = [];
  for (const item of items) {
    try {
      await work(item);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 1) console.error("More than one part of a run failed.", failures);
  if (failures.length) throw failures[0];
}

// Sends each claimed reminder and records how it ended. A send that throws (a read that
// failed before the email) sent nothing, so it counts as a passing error. send gets the mark
// its email must carry (finding 2). One whose result cannot be recorded keeps its claim, which
// the next run settles, and the rest are still sent.
export async function sendClaimedReminders({ admin, kind, claimed, send, now, closesAt = () => null }: {
  admin: Rpc;
  kind: ReminderKind;
  claimed: Map<number, number>;
  send: (targetId: number, mark: SendMark) => Promise<SendOutcome>;
  now: Date;
  closesAt?: (targetId: number) => Date | null;
}) {
  const counts = { sent: 0, retrying: 0, failed: 0, skipped: 0 };
  await tryEach(claimed, async ([targetId, attempt]) => {
    let result: SendOutcome;
    try {
      result = await send(targetId, { kind, targetId });
    } catch (error) {
      console.error(`A ${kind} could not be prepared.`, targetId, error);
      result = { sent: false, retryable: true, message: "The email could not be prepared." };
    }
    const settlement = reminderSettlement({ result, attempt, now, closesAt: closesAt(targetId) });
    await finishReminder(admin, kind, targetId, settlement);
    if (settlement.outcome === "SENT") counts.sent += 1;
    else if (settlement.outcome === "RETRY") counts.retrying += 1;
    else if (settlement.outcome === "SKIPPED") counts.skipped += 1;
    else counts.failed += 1;
  });
  return counts;
}

// The emails whose own run never looks at them again once they failed: only Resend claims them
// then. The rest (ACTION_EMAIL_KINDS and the picked-day notices) are taken again by their run.
export const PROPOSAL_FOLLOW_UP_KINDS = ["PROPOSAL_REMINDER", "BUILDER_CALL", "DAYS_PASSED"] as const;

// Closes the emails of these kinds left claimed by a sending that stopped and that no run takes
// again (23 Dec 2026). Before, a Resend cut halfway stayed claimed for good: it left the failed
// list, so nobody knew the customer had not been written to. Now it is closed as sent when its
// record says so, and otherwise goes back to the failed list with Resend. Nothing is sent here.
// A first attempt that stopped before its email was handed to Microsoft 365 is left to its run.
export async function settleStoppedEmails(
  admin: Pick<AdminClient, "from" | "rpc">,
  kinds: readonly ReminderKind[],
  now: Date,
) {
  const { data, error } = await admin.from("service_reminder_deliveries")
    .select("kind, target_id, request_id, sending_started_at, sending_mailbox")
    .in("kind", [...kinds])
    .eq("status", "CLAIMED")
    .lte("claimed_until", now.toISOString())
    .or("failed_at.not.is.null,sending_started_at.not.is.null");
  if (error) throw error;
  type Row = {
    kind: ReminderKind; target_id: number; request_id: number; sending_started_at: string | null; sending_mailbox: string | null;
  };
  const rows = (data ?? []) as unknown as Row[];
  await tryEach(rows, async (row) => {
    const targetId = Number(row.target_id);
    await finishReminder(admin, row.kind, targetId, await stoppedEmailWentOut(admin, row, targetId)
      ? { outcome: "SENT" }
      : { outcome: "FAILED", error: stoppedEmailMessage(row) });
  });
  return rows.length;
}

// Whether the attempt that stopped left its record of an email that went out.
async function stoppedEmailWentOut(
  admin: Pick<AdminClient, "from">,
  row: { kind: ReminderKind; request_id: number; sending_started_at: string | null },
  targetId: number,
) {
  if (!row.sending_started_at) return false;
  const { data, error } = await admin.from("service_communications").select("id")
    .eq("request_id", row.request_id)
    .eq("status", "SENT")
    .gte("occurred_at", row.sending_started_at)
    .contains("metadata", { delivery: { kind: row.kind, targetId } })
    .limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

function stoppedEmailMessage({ sending_started_at, sending_mailbox }: { sending_started_at: string | null; sending_mailbox: string | null }) {
  return sending_started_at
    ? "It is not known whether this email went out: the sending stopped before its result was recorded. " +
      `Check the Sent folder of ${sending_mailbox || "the mailbox it is sent from"} before resending it.`
    : "The sending stopped before this email went out. Resend it.";
}

// The emails of these kinds waiting for their next attempt, by kind: a retry whose time
// came, or a claim left by a run that stopped.
export async function waitingDeliveries(admin: Pick<AdminClient, "from">, kinds: readonly ReminderKind[], now: Date) {
  const { data, error } = await admin.from("service_reminder_deliveries")
    .select("kind, target_id, status, claimed_until, next_attempt_at")
    .in("kind", [...kinds])
    .in("status", ["CLAIMED", "RETRY"]);
  if (error) throw error;
  const due = new Map<ReminderKind, number[]>();
  type Row = { kind: ReminderKind; target_id: number; status: string; claimed_until: string | null; next_attempt_at: string | null };
  for (const row of (data ?? []) as Row[]) {
    if (!(Date.parse((row.status === "RETRY" ? row.next_attempt_at : row.claimed_until) ?? "") <= now.getTime())) continue;
    due.set(row.kind, [...(due.get(row.kind) ?? []), Number(row.target_id)]);
  }
  return due;
}

// What the coordinator reads about an email sent when they acted (M1), as the screens show it.
export type ActionEmailResult =
  | { status: "SENT"; to?: string; testMode?: boolean }
  | { status: "RETRY" | "FAILED" | "NOT_SENT"; message: string };

// Saves what someone did together with the email it sends (finding 15, 22 Dec 2026; migration
// 20270108135900): action is the RPC that saves it and email is claimed in the same
// transaction, with what a retry needs (payload). A function that stops right after leaves the
// email to the next run. Without an email, only the action runs. emailStarted: the email is
// this call's to send; false when it was already recorded or sent.
export async function saveWithEmail(
  admin: Rpc,
  action: string,
  args: Record<string, unknown>,
  email: { kind: ActionEmailKind; payload?: Record<string, unknown> | null } | null,
) {
  if (!email) return { ...await admin.rpc(action, args), emailStarted: false };
  const { data, error } = await admin.rpc("save_customer_service_action_with_email", {
    p_action: action,
    p_args: args,
    p_email_kind: email.kind,
    p_email_payload: email.payload ?? null,
    p_lease_minutes: REMINDER_CLAIM_MINUTES,
  });
  if (error) return { data, error, emailStarted: false };
  const { emailStarted, ...saved } = data;
  return { data: saved, error, emailStarted: emailStarted === true };
}

// The first attempt of an email sent when someone acts (M1, 7 Dec 2026), claimed by
// saveWithEmail: it is sent and recorded. A passing error is tried again on its own, at any
// hour; one that fails for good shows in the system status with Resend. Nothing is sent when
// it was already started. It never throws: what the person did is already saved.
// send gets the mark its email must carry (finding 2).
export async function sendActionEmail({ admin, kind, targetId, started, send, now = new Date() }: {
  admin: Rpc;
  kind: ActionEmailKind;
  targetId: number;
  started: boolean;
  send: (mark: SendMark) => Promise<SendOutcome>;
  now?: Date;
}): Promise<ActionEmailResult> {
  if (!started) return { status: "NOT_SENT", message: "This email was already sent." };

  let result: SendOutcome;
  try {
    result = await send({ kind, targetId });
  } catch (error) {
    console.error(`A ${kind} email could not be prepared.`, targetId, error);
    result = { sent: false, retryable: true, message: "The email could not be prepared." };
  }
  const settlement = reminderSettlement({ result, attempt: 1, now });
  try {
    await finishReminder(admin, kind, targetId, settlement);
  } catch (error) {
    // The claim expires and the next run settles it: it was marked as being sent, so it is
    // closed from its record instead of being sent again (finding 2).
    console.error(`A ${kind} email result was not recorded.`, targetId, error instanceof Error ? error.message : error);
  }
  return actionEmailResult(result, settlement);
}

export function actionEmailResult(result: SendOutcome, settlement: ReminderSettlement): ActionEmailResult {
  if (result.sent) return { status: "SENT", to: result.to, testMode: result.testMode };
  if (settlement.outcome === "SKIPPED") return { status: "NOT_SENT", message: settlement.error };
  if (settlement.outcome === "RETRY") {
    return {
      status: "RETRY",
      message: `The email did not go out yet: ${settlement.error} It is tried again on its own in about ${REMINDER_RETRY_MINUTES} minutes.`,
    };
  }
  return { status: "FAILED", message: `${result.message} You can resend it from the system status.` };
}
