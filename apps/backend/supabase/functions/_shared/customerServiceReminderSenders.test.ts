import { assert, assertEquals, assertMatch, assertObjectMatch, assertRejects, assertStringIncludes } from "@std/assert";
import { type AdminClient, customerEmailDeliveryFromEnv, RequestError } from "./customerServiceCoordinator.ts";
import { sendActionEmail } from "./customerServiceReminderRetries.ts";
import { PROPOSAL_LINK_SECRET_ENV, PUBLIC_APP_URL_ENV } from "./customerServiceProposalLink.ts";
import { sendAnswerNotice, sendProposalInvitation, sendVisitEmail } from "./customerServiceReminderSenders.ts";

// The rows each table answers with; any filter returns them as they are, unless the table is
// a function, which gets the eq filters. events: the RPCs called and the rows inserted, in
// order; marked: what marking an email as being sent answers.
function recordingAdmin(tables: Record<string, unknown>, marked = true) {
  const events: { name: string; args: Record<string, unknown> }[] = [];
  const read = (table: string) => {
    const filters: Record<string, unknown> = {};
    const rows = () => {
      const value = tables[table];
      return (typeof value === "function" ? value(filters) : value) ?? null;
    };
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => {
        filters[column] = value;
        return query;
      },
      in: () => query,
      limit: () => query,
      maybeSingle: () => Promise.resolve({ data: rows(), error: null }),
      insert: (row: Record<string, unknown>) => {
        events.push({ name: `insert ${table}`, args: row });
        return Promise.resolve({ error: null });
      },
    };
    return query;
  };
  const rpc = (name: string, args: Record<string, unknown>) => {
    events.push({ name, args });
    return Promise.resolve({ data: marked, error: null });
  };
  return { admin: { from: read, rpc } as unknown as AdminClient, events };
}
const fakeAdmin = (tables: Record<string, unknown>) => recordingAdmin(tables).admin;

const live = { mode: "LIVE" } as const;
// Mon 7 Dec 2026, 10:00 AM in California.
const now = new Date("2026-12-07T18:00:00Z");
const request = {
  id: 9, folio: "CS-3049", homeowner_name: "Fit Test Customer", homeowner_email: "home@example.com",
  work_category: "DOORS", workflow_stage: "NEEDS_CONTACT", closed_at: null,
  service_properties: { address: "200 Test Court", city: "Lake Elsinore", state: "CA", postal_code: "92532" },
};
// Tue 8 Dec, 8:00–10:00 AM.
const visit = {
  id: 41, request_id: 9, state: "SCHEDULED", is_current: true, proposal_id: null,
  window_starts_at: "2026-12-08T16:00:00Z", window_ends_at: "2026-12-08T18:00:00Z",
};
const text = { mailbox: "anelda@valtriminc.com", greeting: "Hi", message: "See you then." };

Deno.test("a visit email that no longer applies is skipped, not failed (M1)", async () => {
  const send = (kind: "CUSTOMER_CONFIRMATION" | "VISIT_MOVED" | "VISIT_CANCELLED", appointment: unknown) =>
    sendVisitEmail(
      fakeAdmin({ service_appointments: appointment, service_reminder_deliveries: { payload: text }, service_requests: request }),
      kind,
      41,
      { delivery: live, now, mark: { kind, targetId: 41 } },
    );
  assertEquals(await send("CUSTOMER_CONFIRMATION", { ...visit, is_current: false }), {
    sent: false, retryable: false, message: "The visit was moved or cancelled since.", skipped: true,
  });
  assertEquals((await send("VISIT_MOVED", { ...visit, state: "CANCELLED" })).sent, false);
  assertEquals(await send("VISIT_CANCELLED", visit), {
    sent: false, retryable: false, message: "The visit is no longer cancelled.", skipped: true,
  });
  assertEquals(await send("VISIT_CANCELLED", { ...visit, state: "CANCELLED", window_ends_at: "2026-12-07T17:00:00Z" }), {
    sent: false, retryable: false, message: "The visit's arrival window already ended.", skipped: true,
  });
  assertEquals(await send("CUSTOMER_CONFIRMATION", null), {
    sent: false, retryable: false, message: "The visit was not found.", skipped: true,
  });
});

Deno.test("a cancelled email stops once the request has a newer visit, so it never removes that visit from the customer's calendar (H-01)", async () => {
  const cancelled = { ...visit, state: "CANCELLED", is_current: false };
  const send = (current: unknown) =>
    sendVisitEmail(
      fakeAdmin({
        // Read by id: the cancelled visit. Read by request: its current visit, if any.
        service_appointments: (filters: Record<string, unknown>) => ("id" in filters ? cancelled : current),
        service_reminder_deliveries: { payload: text },
        service_requests: { ...request, homeowner_email: "" },
      }),
      "VISIT_CANCELLED",
      41,
      { delivery: live, now, mark: { kind: "VISIT_CANCELLED", targetId: 41 } },
    );
  assertEquals(await send({ id: 42 }), {
    sent: false, retryable: false, skipped: true,
    message: "The request has a newer visit, so this cancellation no longer applies.",
  });
  // Without a newer visit it goes on; here it stops only because the request has no customer email.
  assertEquals(await send(null), {
    sent: false, retryable: false, skipped: true,
    message: "This request has no customer email, so the customer was not emailed.",
  });
});

Deno.test("a visit email with emails off or no customer email is skipped; without its mailbox it fails (M1)", async () => {
  const tables = { service_appointments: visit, service_reminder_deliveries: { payload: text }, service_requests: request };
  const confirmation = { kind: "CUSTOMER_CONFIRMATION", targetId: 41 } as const;
  assertEquals(await sendVisitEmail(fakeAdmin(tables), "CUSTOMER_CONFIRMATION", 41, { delivery: { mode: "OFF" }, now, mark: confirmation }), {
    sent: false, retryable: false, skipped: true,
    message: "Customer emails are turned off on the server, so no confirmation was sent.",
  });
  const noEmail = { ...tables, service_requests: { ...request, homeowner_email: "" } };
  assertEquals((await sendVisitEmail(fakeAdmin(noEmail), "VISIT_MOVED", 41, { delivery: live, now, mark: { kind: "VISIT_MOVED", targetId: 41 } })), {
    sent: false, retryable: false, skipped: true,
    message: "This request has no customer email, so the customer was not emailed.",
  });
  const noMailbox = { ...tables, service_reminder_deliveries: { payload: null } };
  assertEquals(await sendVisitEmail(fakeAdmin(noMailbox), "CUSTOMER_CONFIRMATION", 41, { delivery: live, now, mark: confirmation }), {
    sent: false, retryable: false, message: "There is no mailbox to send it from.",
  });
});

Deno.test("a picked-day notice applies while the day is held, the call notice while the call is pending (M1, M2)", async () => {
  const proposal = { id: 81, request_id: 9, status: "COUNTER_PROPOSED", sender_mailbox: "anelda@valtriminc.com" };
  const notice = (kind: "CUSTOMER_PICKED_DAY" | "CALL_CUSTOMER" | "OFFERED_DAY_UNAVAILABLE" | "PICKED_DAY_SOON" | "PICKED_DAY_STARTED", tables: Record<string, unknown>) =>
    sendAnswerNotice(fakeAdmin({ service_proposals: proposal, service_requests: request, ...tables }), kind, 81, {
      delivery: live,
      now,
      mark: { kind, targetId: 81 },
    });
  assertEquals(await notice("CUSTOMER_PICKED_DAY", { service_proposal_holds: null }), {
    sent: false, retryable: false, skipped: true, message: "The day the customer picked was already approved or replaced.",
  });
  // The "soon" notice stops once the day starts; the "started" one is sent instead.
  assertEquals(await notice("PICKED_DAY_SOON", { service_proposal_holds: { window_starts_at: "2026-12-07T16:00:00Z" } }), {
    sent: false, retryable: false, skipped: true, message: "The day the customer picked already started.",
  });
  assertEquals(await notice("CALL_CUSTOMER", { service_reminder_deliveries: { payload: { bestTime: "After 5 PM" } } }), {
    sent: false, retryable: false, skipped: true, message: "The request is no longer waiting for a call.",
  });
  // Finding 10: the customer answered with another day before the notice went out.
  assertEquals(await notice("OFFERED_DAY_UNAVAILABLE", { service_reminder_deliveries: { payload: { startsAt: "2026-12-29T16:00:00Z" } } }), {
    sent: false, retryable: false, skipped: true, message: "The proposal is no longer waiting for the customer.",
  });
  const off = await sendAnswerNotice(fakeAdmin({}), "PICKED_DAY_STARTED", 81, {
    delivery: { mode: "OFF" },
    now,
    mark: { kind: "PICKED_DAY_STARTED", targetId: 81 },
  });
  assertEquals(off, { sent: false, retryable: false, skipped: true, message: "Emails are turned off, so the coordinator was not emailed." });
});

Deno.test("an email is marked as being sent right before Microsoft 365, and its record names it (finding 2)", async () => {
  const tables = { service_appointments: visit, service_reminder_deliveries: { payload: text }, service_requests: request };
  const mark = { kind: "CUSTOMER_CONFIRMATION", targetId: 41 } as const;
  const quietly = async <T>(run: () => Promise<T>) => {
    const error = console.error;
    console.error = () => {};
    try {
      return await run();
    } finally {
      console.error = error;
    }
  };

  // Its claim ended: nothing is sent or recorded, and it waits for its retry.
  const refused = recordingAdmin(tables, false);
  assertObjectMatch(await sendVisitEmail(refused.admin, "CUSTOMER_CONFIRMATION", 41, { delivery: live, now, mark }), {
    sent: false, retryable: true, message: "The app could not mark it as being sent.",
  });
  assertEquals(refused.events.map((event) => event.name), ["mark_customer_service_email_sending"]);

  // Marked: it is handed to Microsoft 365 (not reachable in tests) and only then recorded, with
  // the claimed email it belongs to.
  const marked = recordingAdmin(tables);
  await quietly(() => sendVisitEmail(marked.admin, "CUSTOMER_CONFIRMATION", 41, { delivery: live, now, mark }));
  assertEquals(marked.events.map((event) => event.name), [
    "mark_customer_service_email_sending",
    "insert service_communications",
  ]);
  assertEquals(marked.events[0].args, { p_kind: "CUSTOMER_CONFIRMATION", p_target_id: 41, p_mailbox: "anelda@valtriminc.com" });
  assertObjectMatch(marked.events[1].args, {
    communication_type: "CUSTOMER_CONFIRMATION",
    metadata: { sender: "anelda@valtriminc.com", delivery: { kind: "CUSTOMER_CONFIRMATION", targetId: 41 } },
  });
});

// Correction plan, points 2 and 3 (22 Dec 2026): an invitation sent again after its first day
// started. answer: how Microsoft 365 takes the email; the sign-in always works.
async function sendInvitationAgain(answer: (init?: RequestInit) => Promise<Response>) {
  const settings: Record<string, string> = {
    [PROPOSAL_LINK_SECRET_ENV]: "a-test-secret-with-at-least-32-bytes",
    [PUBLIC_APP_URL_ENV]: "https://app.example.com",
    MS365_TENANT_ID: "11111111-1111-4111-8111-111111111111",
    MS365_CLIENT_ID: "22222222-2222-4222-8222-222222222222",
    MS365_CLIENT_SECRET: "test-only",
  };
  const previous = Object.keys(settings).map((name) => [name, Deno.env.get(name)] as const);
  const original = { fetch: globalThis.fetch, error: console.error, warn: console.warn };
  for (const [name, value] of Object.entries(settings)) Deno.env.set(name, value);
  console.error = () => {};
  console.warn = () => {};
  globalThis.fetch = (input, init) =>
    String(input).startsWith("https://login.microsoftonline.com/")
      ? Promise.resolve(Response.json({ access_token: "token", expires_in: 3600, token_type: "Bearer" }))
      : answer(init);
  const recorded = recordingAdmin({
    service_proposals: {
      id: 81, public_id: "33333333-3333-4333-8333-333333333333", request_id: 9, status: "SENT",
      sender_mailbox: "anelda@valtriminc.com", invitation: null,
      service_proposal_options: [
        { option_number: 1, window_starts_at: "2026-12-07T16:00:00Z" }, // Started two hours ago.
        { option_number: 2, window_starts_at: "2026-12-10T18:00:00Z" },
      ],
    },
    service_requests: request,
  });
  try {
    const result = await sendProposalInvitation(recorded.admin, 81, {
      delivery: live, now, mark: { kind: "PROPOSAL_INVITATION", targetId: 81, resentBy: "Anelda" },
    });
    return { result, record: recorded.events.at(-1)?.args as { status: string; metadata: { text: string } } };
  } finally {
    Object.assign(globalThis, { fetch: original.fetch });
    Object.assign(console, { error: original.error, warn: original.warn });
    for (const [name, value] of previous) value === undefined ? Deno.env.delete(name) : Deno.env.set(name, value);
  }
}

Deno.test("an invitation sent again with only its second day left keeps its buttons (22 Dec 2026)", async () => {
  let emailed = "";
  const { result, record } = await sendInvitationAgain((init) => {
    emailed = String(init?.body);
    return Promise.resolve(new Response(null, { status: 202 }));
  });
  assertEquals(result, { sent: true });
  assertEquals(record.status, "SENT");
  // The customer's email has the working buttons; the saved copy does not (D5, 23 Dec 2026).
  assertMatch(emailed, /https:\/\/app\.example\.com\/customer-service\/respond\?token=[^\s"]+choice=option-2/);
  assertMatch(emailed, /choice=none/);
  assertStringIncludes(record.metadata.text, "Confirm this day with the button above.");
  assertStringIncludes(record.metadata.text, "Accept this day: [button in the email]\n");
  assert(record.metadata.text.endsWith("None of these days work: [button in the email]"));
  assert(!JSON.stringify(record).includes("token="));
});

Deno.test("an invitation sent again without an answer from Microsoft 365 is not reported as sent (22 Dec 2026)", async () => {
  const { result, record } = await sendInvitationAgain(() => Promise.reject(new TypeError("connection reset")));
  assertEquals(result, {
    sent: true,
    unconfirmed: "We could not confirm it went out. Check Sent Items in anelda@valtriminc.com before sending it again.",
  });
  assertEquals(record.status, "FAILED");
  // One that Microsoft 365 refused is a plain failure.
  const refused = await sendInvitationAgain(() => Promise.resolve(new Response(null, { status: 400 })));
  assertEquals(refused.result.sent, false);
});

Deno.test("when test_mode cannot be read the customer's email waits for its retry, not closed unsent (23 Dec 2026)", async () => {
  const env = {
    CUSTOMER_SERVICE_TEST_RECIPIENT: "", CUSTOMER_SERVICE_CUSTOMER_EMAILS: "LIVE", [PUBLIC_APP_URL_ENV]: "https://app.example.com",
  };
  const before = Object.keys(env).map((name) => [name, Deno.env.get(name)] as const);
  const original = console.error;
  console.error = () => {};
  try {
    for (const [name, value] of Object.entries(env)) Deno.env.set(name, value);
    const outcomes: unknown[] = [];
    const adminReading = (settings: { data: unknown; error: { message: string } | null }) => {
      const query = { select: () => query, eq: () => query, maybeSingle: () => Promise.resolve(settings) };
      return {
        from: () => query,
        rpc: (_name: string, args: Record<string, unknown>) => {
          outcomes.push(args.p_outcome);
          return Promise.resolve({ data: true, error: null });
        },
      } as unknown as AdminClient;
    };
    const confirm = (admin: AdminClient) =>
      sendActionEmail({
        admin,
        kind: "CUSTOMER_CONFIRMATION",
        targetId: 41,
        started: true,
        now,
        send: async () => {
          const delivery = await customerEmailDeliveryFromEnv(admin);
          return delivery.mode === "OFF" ? { sent: false, retryable: false, skipped: true, message: delivery.reason ?? "" } : { sent: true };
        },
      });
    const unreadable = adminReading({ data: null, error: { message: "timeout" } });
    assertEquals((await confirm(unreadable)).status, "RETRY");
    // Resend and a new proposal answer it as it is: they read it before saving anything.
    await assertRejects(() => customerEmailDeliveryFromEnv(unreadable), RequestError, "nothing was sent");
    assertEquals((await confirm(adminReading({ data: { test_mode: false }, error: null }))).status, "SENT");
    // Test mode really on: live emails are still blocked.
    assertEquals((await confirm(adminReading({ data: { test_mode: true }, error: null }))).status, "NOT_SENT");
    assertEquals(outcomes, ["RETRY", "SENT", "SKIPPED"]);
  } finally {
    console.error = original;
    for (const [name, value] of before) value === undefined ? Deno.env.delete(name) : Deno.env.set(name, value);
  }
});
