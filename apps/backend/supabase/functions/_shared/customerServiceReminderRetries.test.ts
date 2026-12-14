import { assertEquals } from "@std/assert";
import {
  ACTION_EMAIL_KINDS,
  claimReminders,
  invitationOutcome,
  markSending,
  REMINDER_ATTEMPTS,
  type SendMark,
  reminderSettlement,
  sendActionEmail,
  sendClaimedReminders,
  visitReminderClosesAt,
  waitingDeliveries,
} from "./customerServiceReminderRetries.ts";
import { lateVisitReminders } from "./customerServiceVisitReminders.ts";
import { sendFailureIsTemporary } from "./customerServiceConfirmationEmail.ts";
import { MicrosoftGraphSendError, MicrosoftGraphSyncError } from "./customerServiceMicrosoftGraph.ts";

type Rpc = Parameters<typeof claimReminders>[0];

// started: what start_customer_service_email answers (true, false, or an error).
function fakeAdmin(claims: { target_id: number; attempt: number }[] = [], started: boolean | Error = true) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const admin = {
    rpc: (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      if (name === "start_customer_service_email" && started instanceof Error) {
        return Promise.resolve({ data: null, error: started });
      }
      const data = name === "claim_customer_service_reminders"
        ? claims
        : name === "start_customer_service_email"
        ? started
        : true;
      return Promise.resolve({ data, error: null });
    },
  } as unknown as Rpc;
  return { admin, calls };
}

async function quiet<T>(work: () => Promise<T>) {
  const original = console.error;
  console.error = () => {};
  try {
    return await work();
  } finally {
    console.error = original;
  }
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
  const moved = { sent: false as const, retryable: false, message: "The visit was moved or cancelled since.", skipped: true };
  const results: Record<number, () => Promise<{ sent: true } | typeof busy | typeof moved>> = {
    1: () => Promise.resolve({ sent: true }),
    2: () => Promise.resolve(busy),
    3: () => Promise.reject(new Error("read failed")),
    4: () => Promise.resolve(moved),
  };
  const marks: SendMark[] = [];
  const counts = await quiet(() =>
    sendClaimedReminders({
      admin,
      kind: "VISIT_MOVED",
      claimed: new Map([[1, 1], [2, 1], [3, 3], [4, 2]]),
      now,
      send: (id, mark) => {
        marks.push(mark);
        return results[id]();
      },
    })
  );
  assertEquals(counts, { sent: 1, retrying: 1, failed: 1, skipped: 1 });
  // Each send gets the mark its email must carry (finding 2).
  assertEquals(marks.map((mark) => `${mark.kind}:${mark.targetId}`), ["VISIT_MOVED:1", "VISIT_MOVED:2", "VISIT_MOVED:3", "VISIT_MOVED:4"]);
  assertEquals(calls.map((call) => [call.args.p_target_id, call.args.p_outcome]), [
    [1, "SENT"],
    [2, "RETRY"],
    [3, "FAILED"],
    [4, "SKIPPED"],
  ]);
  assertEquals(calls[1].args.p_retry_at, "2026-11-30T23:15:00.000Z");
  // Why it was skipped is kept; it is never listed as failed.
  assertEquals(calls[3].args.p_error, moved.message);
});

Deno.test("an email that no longer applies is skipped, even on its last attempt (M1)", () => {
  const moved = { sent: false as const, retryable: true, message: "The visit was moved.", skipped: true };
  assertEquals(reminderSettlement({ result: moved, attempt: 3, now }), { outcome: "SKIPPED", error: moved.message });
});

Deno.test("the emails sent when someone acts are claimed before sending, with what a retry needs (M1)", async () => {
  assertEquals([...ACTION_EMAIL_KINDS], [
    "CUSTOMER_CONFIRMATION",
    "VISIT_MOVED",
    "VISIT_CANCELLED",
    "CUSTOMER_PICKED_DAY",
    "CALL_CUSTOMER",
  ]);
  const { admin, calls } = fakeAdmin();
  const callsBeforeSending: number[] = [];
  const marks: SendMark[] = [];
  const payload = { mailbox: "anelda@valtriminc.com", greeting: "Hi", message: "Moved.", previousDate: "2026-12-08" };
  const result = await sendActionEmail({
    admin,
    kind: "VISIT_MOVED",
    targetId: 41,
    requestId: 9,
    payload,
    now,
    send: (mark) => {
      callsBeforeSending.push(calls.length);
      marks.push(mark);
      return Promise.resolve({ sent: true, to: "home@example.com", testMode: false });
    },
  });
  assertEquals(result, { status: "SENT", to: "home@example.com", testMode: false });
  assertEquals(callsBeforeSending, [1]);
  assertEquals(marks, [{ kind: "VISIT_MOVED", targetId: 41 }]);
  assertEquals(calls[0], {
    name: "start_customer_service_email",
    args: { p_kind: "VISIT_MOVED", p_target_id: 41, p_request_id: 9, p_payload: payload, p_lease_minutes: 10 },
  });
  assertEquals([calls[1].name, calls[1].args.p_outcome], ["finish_customer_service_reminder", "SENT"]);
});

Deno.test("what the coordinator reads after acting: tried again on its own, failed, or not sent (M1)", async () => {
  type Outcome = { sent: false; retryable: boolean; message: string; skipped?: boolean };
  const run = async (send: () => Promise<Outcome>) => {
    const { admin, calls } = fakeAdmin();
    const result = await quiet(() => sendActionEmail({ admin, kind: "CUSTOMER_CONFIRMATION", targetId: 5, requestId: 2, now, send }));
    return { result, outcome: calls[1]?.args.p_outcome };
  };
  assertEquals(await run(() => Promise.resolve(busy)), {
    result: {
      status: "RETRY",
      message: `The email did not go out yet: ${busy.message} It is tried again on its own in about 15 minutes.`,
    },
    outcome: "RETRY",
  });
  assertEquals(await run(() => Promise.resolve({ sent: false, retryable: false, message: "Microsoft 365 rejected the email." })), {
    result: { status: "FAILED", message: "Microsoft 365 rejected the email. You can resend it from the system status." },
    outcome: "FAILED",
  });
  const noEmail = { sent: false as const, retryable: false, message: "This request has no customer email.", skipped: true };
  assertEquals(await run(() => Promise.resolve(noEmail)), {
    result: { status: "NOT_SENT", message: noEmail.message },
    outcome: "SKIPPED",
  });
  // A read that failed before the email sent nothing: it is tried again.
  assertEquals((await run(() => Promise.reject(new Error("read failed")))).outcome, "RETRY");
});

Deno.test("an email already started, or that cannot be started, is not sent (M1)", async () => {
  let sends = 0;
  const send = () => {
    sends += 1;
    return Promise.resolve({ sent: true as const });
  };
  const again = fakeAdmin([], false);
  assertEquals(
    await sendActionEmail({ admin: again.admin, kind: "CALL_CUSTOMER", targetId: 3, requestId: 1, send }),
    { status: "NOT_SENT", message: "This email was already sent." },
  );
  const broken = fakeAdmin([], new Error("database down"));
  assertEquals(
    await quiet(() => sendActionEmail({ admin: broken.admin, kind: "CALL_CUSTOMER", targetId: 3, requestId: 1, send })),
    { status: "FAILED", message: "The email could not be sent. Try again in a few minutes." },
  );
  assertEquals(sends, 0);
  assertEquals(again.calls.length + broken.calls.length, 2);
});

Deno.test("an email may go out only once its mark is written while its claim holds (finding 2)", async () => {
  const answering = (answer: { data: unknown; error: { message: string } | null }) => {
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    const admin = {
      rpc: (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        return Promise.resolve(answer);
      },
    } as unknown as Rpc;
    return { admin, calls };
  };
  const mark: SendMark = { kind: "PROPOSAL_REMINDER", targetId: 81 };
  const marked = answering({ data: true, error: null });
  assertEquals(await markSending(marked.admin, mark, "anelda@valtriminc.com"), true);
  assertEquals(marked.calls, [{
    name: "mark_customer_service_email_sending",
    args: { p_kind: "PROPOSAL_REMINDER", p_target_id: 81, p_mailbox: "anelda@valtriminc.com" },
  }]);
  assertEquals(await markSending(answering({ data: false, error: null }).admin, mark, "anelda@valtriminc.com"), false);
  assertEquals(
    await quiet(() => markSending(answering({ data: null, error: { message: "database down" } }).admin, mark, "x@y.com")),
    false,
  );
  // Sent again by a coordinator (10 Dec 2026): there is no claim, so nothing is marked.
  const again = answering({ data: false, error: null });
  assertEquals(await markSending(again.admin, { kind: "VISIT_REMINDER", targetId: 864, resentBy: "Anelda" }, "victor@valtriminc.com"), true);
  assertEquals(again.calls, []);
});

Deno.test("the emails waiting for another attempt: a retry whose time came or a stopped claim, by kind", async () => {
  const rows = [
    { kind: "VISIT_MOVED", target_id: 1, status: "RETRY", claimed_until: null, next_attempt_at: "2026-11-30T22:59:00Z" },
    { kind: "VISIT_MOVED", target_id: 2, status: "RETRY", claimed_until: null, next_attempt_at: "2026-11-30T23:10:00Z" },
    { kind: "CALL_CUSTOMER", target_id: 3, status: "CLAIMED", claimed_until: "2026-11-30T22:55:00Z", next_attempt_at: null },
    { kind: "CALL_CUSTOMER", target_id: 4, status: "CLAIMED", claimed_until: "2026-11-30T23:05:00Z", next_attempt_at: null },
  ];
  const filters: unknown[] = [];
  const query = {
    select: () => query,
    in: (column: string, values: unknown[]) => {
      filters.push([column, values]);
      return filters.length === 2 ? Promise.resolve({ data: rows, error: null }) : query;
    },
  };
  const admin = { from: () => query } as unknown as Parameters<typeof waitingDeliveries>[0];
  const due = await waitingDeliveries(admin, ["VISIT_MOVED", "CALL_CUSTOMER"], now);
  assertEquals([...due], [["VISIT_MOVED", [1]], ["CALL_CUSTOMER", [3]]]);
  assertEquals(filters, [["kind", ["VISIT_MOVED", "CALL_CUSTOMER"]], ["status", ["CLAIMED", "RETRY"]]]);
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
