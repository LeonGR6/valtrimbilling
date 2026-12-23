import { assertEquals, assertRejects } from "@std/assert";
import {
  ACTION_EMAIL_KINDS,
  claimReminders,
  invitationOutcome,
  markSending,
  REMINDER_ATTEMPTS,
  type SendMark,
  reminderSettlement,
  saveWithEmail,
  sendActionEmail,
  sendClaimedReminders,
  settleStoppedEmails,
  tryEach,
  visitReminderClosesAt,
  waitingDeliveries,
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

// Answers every call with the same result.
function answeringAdmin(answer: { data: unknown; error: { message: string } | null }) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const admin = {
    rpc: (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return Promise.resolve(answer);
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

Deno.test("what someone does and its email are saved in one call, with what a retry needs (finding 15)", async () => {
  assertEquals([...ACTION_EMAIL_KINDS], [
    "CUSTOMER_CONFIRMATION",
    "VISIT_MOVED",
    "VISIT_CANCELLED",
    "CUSTOMER_PICKED_DAY",
    "CALL_CUSTOMER",
    "OFFERED_DAY_UNAVAILABLE",
  ]);
  const saving = answeringAdmin({ data: { appointmentId: 41, requestId: 9, emailStarted: true }, error: null });
  const payload = { mailbox: "anelda@valtriminc.com", greeting: "Hi", message: "Moved.", previousDate: "2026-12-08" };
  const args = { p_appointment_id: 40, p_note: null };
  assertEquals(await saveWithEmail(saving.admin, "reschedule_customer_service_appointment", args, { kind: "VISIT_MOVED", payload }), {
    data: { appointmentId: 41, requestId: 9 }, error: null, emailStarted: true,
  });
  assertEquals(saving.calls, [{
    name: "save_customer_service_action_with_email",
    args: {
      p_action: "reschedule_customer_service_appointment", p_args: args,
      p_email_kind: "VISIT_MOVED", p_email_payload: payload, p_lease_minutes: 10,
    },
  }]);
  // Without an email only the action runs.
  const plain = answeringAdmin({ data: { appointmentId: 41, requestId: 9 }, error: null });
  assertEquals((await saveWithEmail(plain.admin, "reschedule_customer_service_appointment", args, null)).emailStarted, false);
  assertEquals(plain.calls, [{ name: "reschedule_customer_service_appointment", args }]);
  // A refused action starts no email.
  const refused = answeringAdmin({ data: null, error: { message: "The schedule changed" } });
  const failed = await saveWithEmail(refused.admin, "reschedule_customer_service_appointment", args, { kind: "VISIT_MOVED", payload });
  assertEquals([failed.error?.message, failed.emailStarted], ["The schedule changed", false]);
});

Deno.test("an email someone started is sent with its mark and then recorded (M1)", async () => {
  const { admin, calls } = fakeAdmin();
  const callsBeforeSending: number[] = [];
  const marks: SendMark[] = [];
  const result = await sendActionEmail({
    admin,
    kind: "VISIT_MOVED",
    targetId: 41,
    started: true,
    now,
    send: (mark) => {
      callsBeforeSending.push(calls.length);
      marks.push(mark);
      return Promise.resolve({ sent: true, to: "home@example.com", testMode: false });
    },
  });
  assertEquals(result, { status: "SENT", to: "home@example.com", testMode: false });
  assertEquals(callsBeforeSending, [0]);
  assertEquals(marks, [{ kind: "VISIT_MOVED", targetId: 41 }]);
  assertEquals(calls.map((call) => [call.name, call.args.p_outcome]), [["finish_customer_service_reminder", "SENT"]]);
});

Deno.test("what the coordinator reads after acting: tried again on its own, failed, or not sent (M1)", async () => {
  type Outcome = { sent: false; retryable: boolean; message: string; skipped?: boolean };
  const run = async (send: () => Promise<Outcome>) => {
    const { admin, calls } = fakeAdmin();
    const result = await quiet(() => sendActionEmail({ admin, kind: "CUSTOMER_CONFIRMATION", targetId: 5, started: true, now, send }));
    return { result, outcome: calls[0]?.args.p_outcome };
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

Deno.test("an email already started is not sent again (M1)", async () => {
  let sends = 0;
  const send = () => {
    sends += 1;
    return Promise.resolve({ sent: true as const });
  };
  const again = fakeAdmin();
  assertEquals(
    await sendActionEmail({ admin: again.admin, kind: "CALL_CUSTOMER", targetId: 3, started: false, send }),
    { status: "NOT_SENT", message: "This email was already sent." },
  );
  assertEquals([sends, again.calls.length], [0, 0]);
});

Deno.test("an email may go out only once its mark is written while its claim holds (finding 2)", async () => {
  const mark: SendMark = { kind: "PROPOSAL_REMINDER", targetId: 81 };
  const marked = answeringAdmin({ data: true, error: null });
  assertEquals(await markSending(marked.admin, mark, "anelda@valtriminc.com"), true);
  assertEquals(marked.calls, [{
    name: "mark_customer_service_email_sending",
    args: { p_kind: "PROPOSAL_REMINDER", p_target_id: 81, p_mailbox: "anelda@valtriminc.com" },
  }]);
  assertEquals(await markSending(answeringAdmin({ data: false, error: null }).admin, mark, "anelda@valtriminc.com"), false);
  assertEquals(
    await quiet(() => markSending(answeringAdmin({ data: null, error: { message: "database down" } }).admin, mark, "x@y.com")),
    false,
  );
  // Sent again by a coordinator (10 Dec 2026): there is no claim, so nothing is marked.
  const again = answeringAdmin({ data: false, error: null });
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

Deno.test("every item is tried even when one fails, and the first failure is thrown (23 Dec 2026)", async () => {
  const tried: number[] = [];
  await assertRejects(
    () =>
      quiet(() =>
        tryEach([1, 2, 3], (item) => {
          tried.push(item);
          return item < 3 ? Promise.reject(new Error(`item ${item}`)) : Promise.resolve();
        })
      ),
    Error,
    "item 1",
  );
  assertEquals(tried, [1, 2, 3]);
});

Deno.test("an email whose result cannot be recorded does not keep the rest from going out (23 Dec 2026)", async () => {
  const sent: number[] = [];
  const recorded: unknown[] = [];
  const admin = {
    rpc: (_name: string, args: Record<string, unknown>) => {
      if (args.p_target_id === 1) return Promise.resolve({ data: null, error: new Error("database down") });
      recorded.push([args.p_target_id, args.p_outcome]);
      return Promise.resolve({ data: true, error: null });
    },
  } as unknown as Rpc;
  await assertRejects(
    () =>
      sendClaimedReminders({
        admin,
        kind: "VISIT_REMINDER",
        claimed: new Map([[1, 1], [2, 1]]),
        now,
        send: (id) => {
          sent.push(id);
          return Promise.resolve({ sent: true });
        },
      }),
    Error,
    "database down",
  );
  assertEquals([sent, recorded], [[1, 2], [[2, "SENT"]]]);
});

// The emails left claimed (deliveries) and the ids of the requests whose record says it was sent.
function stoppedAdmin(deliveries: Record<string, unknown>[], sentRequests: number[] = []) {
  const filters: Record<string, unknown[][]> = {};
  const finished: unknown[] = [];
  const from = (table: string) => {
    const used: unknown[][] = [];
    filters[table] = used;
    const add = (name: string) => (...args: unknown[]) => {
      used.push([name, ...args]);
      return query;
    };
    const query: Record<string, unknown> = {
      then: (resolve: (value: unknown) => void) => {
        const request = used.find((filter) => filter[1] === "request_id")?.[2] as number;
        resolve({ data: table === "service_communications" ? (sentRequests.includes(request) ? [{ id: 1 }] : []) : deliveries, error: null });
      },
    };
    for (const name of ["select", "in", "eq", "lte", "gte", "or", "contains", "limit"]) query[name] = add(name);
    return query;
  };
  const rpc = (name: string, args: Record<string, unknown>) => {
    finished.push([name, args.p_kind, args.p_target_id, args.p_outcome, args.p_error]);
    return Promise.resolve({ data: true, error: null });
  };
  return { admin: { from, rpc } as unknown as Parameters<typeof settleStoppedEmails>[0], filters, finished };
}

Deno.test("a Resend that stopped goes back to the failed list, or is closed as sent when its record says so (23 Dec 2026)", async () => {
  const row = { kind: "PROPOSAL_REMINDER", sending_started_at: null, sending_mailbox: null };
  const marked = { ...row, sending_started_at: "2026-11-30T22:40:00Z", sending_mailbox: "anelda@valtriminc.com" };
  const { admin, filters, finished } = stoppedAdmin([
    { ...row, target_id: 1, request_id: 11 },
    { ...marked, target_id: 2, request_id: 12 },
    { ...marked, target_id: 3, request_id: 13 },
  ], [12]);
  assertEquals(await settleStoppedEmails(admin, ["PROPOSAL_REMINDER", "BUILDER_CALL"], now), 3);
  const finish = "finish_customer_service_reminder";
  assertEquals(finished, [
    [finish, "PROPOSAL_REMINDER", 1, "FAILED", "The sending stopped before this email went out. Resend it."],
    [finish, "PROPOSAL_REMINDER", 2, "SENT", null],
    [
      finish,
      "PROPOSAL_REMINDER",
      3,
      "FAILED",
      "It is not known whether this email went out: the sending stopped before its result was recorded. " +
      "Check the Sent folder of anelda@valtriminc.com before resending it.",
    ],
  ]);
  // Only claims that ended, and never a first attempt that did not reach Microsoft 365.
  assertEquals(filters.service_reminder_deliveries.slice(1), [
    ["in", "kind", ["PROPOSAL_REMINDER", "BUILDER_CALL"]],
    ["eq", "status", "CLAIMED"],
    ["lte", "claimed_until", now.toISOString()],
    ["or", "failed_at.not.is.null,sending_started_at.not.is.null"],
  ]);
  // The record of that attempt, not of an earlier email about the same proposal.
  assertEquals(filters.service_communications.slice(1, 5), [
    ["eq", "request_id", 13],
    ["eq", "status", "SENT"],
    ["gte", "occurred_at", "2026-11-30T22:40:00Z"],
    ["contains", "metadata", { delivery: { kind: "PROPOSAL_REMINDER", targetId: 3 } }],
  ]);
});
