// Plan v2 step 1.3 (decided 30 Nov 2026; migration 20261130190000): the reminders and
// coordinator notices sent on their own are claimed, sent, and only then recorded as done.
// - A run that stops leaves its claims to the next run (the claim lasts a few minutes).
// - A passing error (Microsoft busy, or the sign-in) is tried again 15 minutes later, up to
//   3 attempts, within the email hours. A visit reminder that cannot be tried again before
//   6:00 PM of its day fails then: the next day is the visit.
// - Anything else fails for good and shows in Customer Service with a Resend button. An
//   unknown result (no answer from Microsoft) is not retried, so the customer never gets it
//   twice.
// Plan v2 step 1.4 (1 Dec 2026; migration 20261201150000): a proposal's invitation follows the
// same rules. It is claimed when the proposal is sent; a function that stops leaves it to
// the next run, and one that fails for good closes the proposal (the database does that).
// The database keeps the record (service_reminder_deliveries); these rules live here.
import type { AdminClient } from "./customerServiceCoordinator.ts";
import { californiaInstant, customerServiceEmailHours } from "./customerServiceScheduling.mjs";

export type ReminderKind = "PROPOSAL_REMINDER" | "BUILDER_CALL" | "DAYS_PASSED" | "VISIT_REMINDER" | "PROPOSAL_INVITATION";
export const REMINDER_ATTEMPTS = 3;
export const REMINDER_CLAIM_MINUTES = 10;
export const REMINDER_RETRY_MINUTES = 15;

export type SendOutcome = { sent: true } | { sent: false; retryable: boolean; message: string };
export type ReminderSettlement =
  | { outcome: "SENT" }
  | { outcome: "RETRY"; retryAt: string; error: string }
  | { outcome: "FAILED"; error: string };
type Rpc = Pick<AdminClient, "rpc">;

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

// Sends each claimed reminder and records how it ended. A send that throws (a read that
// failed before the email) sent nothing, so it counts as a passing error.
export async function sendClaimedReminders({ admin, kind, claimed, send, now, closesAt = () => null }: {
  admin: Rpc;
  kind: ReminderKind;
  claimed: Map<number, number>;
  send: (targetId: number) => Promise<SendOutcome>;
  now: Date;
  closesAt?: (targetId: number) => Date | null;
}) {
  const counts = { sent: 0, retrying: 0, failed: 0 };
  for (const [targetId, attempt] of claimed) {
    let result: SendOutcome;
    try {
      result = await send(targetId);
    } catch (error) {
      console.error(`A ${kind} could not be prepared.`, targetId, error);
      result = { sent: false, retryable: true, message: "The email could not be prepared." };
    }
    const settlement = reminderSettlement({ result, attempt, now, closesAt: closesAt(targetId) });
    await finishReminder(admin, kind, targetId, settlement);
    if (settlement.outcome === "SENT") counts.sent += 1;
    else if (settlement.outcome === "RETRY") counts.retrying += 1;
    else counts.failed += 1;
  }
  return counts;
}
