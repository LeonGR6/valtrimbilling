import { assertEquals } from "@std/assert";
import {
  claimReminders,
  invitationOutcome,
  REMINDER_ATTEMPTS,
  reminderSettlement,
  sendClaimedReminders,
  visitReminderClosesAt,
} from "./customerServiceReminderRetries.ts";
import { lateVisitReminders } from "./customerServiceVisitReminders.ts";
import { sendFailureIsTemporary } from "./customerServiceConfirmationEmail.ts";
import { MicrosoftGraphSendError, MicrosoftGraphSyncError } from "./customerServiceMicrosoftGraph.ts";

type Rpc = Parameters<typeof claimReminders>[0];

function fakeAdmin(claims: { target_id: number; attempt: number }[] = []) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const admin = {
    rpc: (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return Promise.resolve({ data: name === "claim_customer_service_reminders" ? claims : true, error: null });
    },
  } as unknown as Rpc;
  return { admin, calls };
}

// Mon 30 Nov 2026, 3:00 PM in California.
const now = new Date("2026-11-30T23:00:00Z");
const busy = { sent: false as const, retryable: true, message: "Microsoft 365 is busy and did not take the email." };

Deno.test("a passing error is tried again 15 minutes later, up to 3 attempts", () => {
  assertEquals(REMINDER_ATTEMPTS, 3);
  assertEquals(reminderSettlement({ result: { sent: true }, attempt: 1, now }), { outcome: "SENT" });
  assertEquals(reminderSettlement({ result: busy, attempt: 1, now }), {
    outcome: "RETRY", retryAt: "2026-11-30T23:15:00.000Z", error: busy.message,
  });
  assertEquals(reminderSettlement({ result: busy, attempt: 3, now }), {
    outcome: "FAILED", error: `${busy.message} It was tried 3 times.`,
  });
});

Deno.test("anything else fails for good at once", () => {
  const wrongAddress = { sent: false as const, retryable: false, message: "Microsoft 365 rejected the email." };
  assertEquals(reminderSettlement({ result: wrongAddress, attempt: 1, now }), { outcome: "FAILED", error: wrongAddress.message });
});

Deno.test("a visit reminder that cannot be tried again before 6:00 PM fails then", () => {
  const closesAt = visitReminderClosesAt("2026-11-30");
  assertEquals(closesAt?.toISOString(), "2026-12-01T02:00:00.000Z");
  const late = new Date("2026-12-01T01:50:00Z"); // 5:50 PM
  assertEquals(reminderSettlement({ result: busy, attempt: 1, now: late, closesAt }), {
    outcome: "FAILED", error: `${busy.message} There was no time left to try again before 6:00 PM.`,
  });
  assertEquals(reminderSettlement({ result: busy, attempt: 1, now, closesAt }).outcome, "RETRY");
});

Deno.test("only answers that say the email was not taken, and usually pass, are retried", () => {
  assertEquals(sendFailureIsTemporary(new MicrosoftGraphSendError("THROTTLED")), true);
  assertEquals(sendFailureIsTemporary(new MicrosoftGraphSyncError("AUTH_FAILED")), true);
  assertEquals(sendFailureIsTemporary(new MicrosoftGraphSyncError("GRAPH_THROTTLED")), true);
  // A wrong address, a mailbox that does not exist, or no answer (it may have gone out).
  assertEquals(sendFailureIsTemporary(new MicrosoftGraphSendError("REJECTED")), false);
  assertEquals(sendFailureIsTemporary(new MicrosoftGraphSendError("MAILBOX_NOT_FOUND")), false);
  assertEquals(sendFailureIsTemporary(new MicrosoftGraphSendError("UNAVAILABLE")), false);
  assertEquals(sendFailureIsTemporary(new Error("network down")), false);
});

Deno.test("claims go through the database with the attempts and claim length", async () => {
  const { admin, calls } = fakeAdmin([{ target_id: 7, attempt: 2 }]);
  assertEquals(await claimReminders(admin, "VISIT_REMINDER", []), new Map());
  assertEquals(calls.length, 0);
  assertEquals(await claimReminders(admin, "VISIT_REMINDER", [7, 8]), new Map([[7, 2]]));
  assertEquals(calls[0], {
    name: "claim_customer_service_reminders",
    args: { p_kind: "VISIT_REMINDER", p_target_ids: [7, 8], p_max_attempts: 3, p_lease_minutes: 10 },
  });
});

Deno.test("each claimed reminder is sent and only then recorded", async () => {
  const { admin, calls } = fakeAdmin();
  const results: Record<number, () => Promise<{ sent: true } | typeof busy>> = {
    1: () => Promise.resolve({ sent: true }),
    2: () => Promise.resolve(busy),
    3: () => Promise.reject(new Error("read failed")),
  };
  const original = console.error;
  console.error = () => {};
  const counts = await sendClaimedReminders({
    admin,
    kind: "PROPOSAL_REMINDER",
    claimed: new Map([[1, 1], [2, 1], [3, 3]]),
    now,
    send: (id) => results[id](),
  }).finally(() => console.error = original);
  assertEquals(counts, { sent: 1, retrying: 1, failed: 1 });
  assertEquals(calls.map((call) => [call.args.p_target_id, call.args.p_outcome]), [[1, "SENT"], [2, "RETRY"], [3, "FAILED"]]);
  assertEquals(calls[1].args.p_retry_at, "2026-11-30T23:15:00.000Z");
});

Deno.test("a visit reminder still waiting when its day ends at 6:00 PM fails then", () => {
  // The visit is on Tue 1 Dec; its reminder day is Mon 30 Nov.
  const appointments = [
    { id: 5, state: "SCHEDULED", is_current: true, window_starts_at: "2026-12-01T16:00:00Z" },
    { id: 6, state: "CANCELLED", is_current: true, window_starts_at: "2026-12-01T16:00:00Z" },
  ];
  const open = [
    { target_id: 5, status: "RETRY", claimed_until: null, last_error: "Microsoft 365 is busy." },
    { target_id: 6, status: "RETRY", claimed_until: null, last_error: null },
  ];
  assertEquals(lateVisitReminders(open, appointments, now), []);
  const evening = new Date("2026-12-01T02:05:00Z"); // 6:05 PM
  assertEquals(lateVisitReminders(open, appointments, evening), [
    { appointmentId: 5, error: "It could not be sent before 6:00 PM. Last error: Microsoft 365 is busy." },
  ]);
  // A run still holding it is left alone until its claim ends.
  const claimed = [{ target_id: 5, status: "CLAIMED", claimed_until: "2026-12-01T02:10:00Z", last_error: null }];
  assertEquals(lateVisitReminders(claimed, appointments, evening), []);
});

Deno.test("an invitation with no answer from Microsoft counts as sent, so the customer never gets it twice (1.4)", () => {
  assertEquals(invitationOutcome({ sent: true }), { sent: true });
  assertEquals(invitationOutcome({ sent: false, certain: false, retryable: false, message: "No answer." }), { sent: true });
  const busy = invitationOutcome({ sent: false, certain: true, retryable: true, message: "Microsoft 365 is busy." });
  assertEquals(busy, { sent: false, retryable: true, message: "Microsoft 365 is busy." });
  // The first attempt of a busy invitation waits 15 minutes; a refused one fails at once.
  const now = new Date("2026-12-01T18:00:00Z");
  assertEquals(reminderSettlement({ result: busy, attempt: 1, now }).outcome, "RETRY");
  assertEquals(
    reminderSettlement({
      result: invitationOutcome({ sent: false, certain: true, retryable: false, message: "Rejected." }),
      attempt: 1,
      now,
    }).outcome,
    "FAILED",
  );
});
