import { assertEquals } from "@std/assert";
import type { AdminClient } from "./customerServiceCoordinator.ts";
import { sendAnswerNotice, sendVisitEmail } from "./customerServiceReminderSenders.ts";

// The rows each table answers with; any filter returns them as they are.
function fakeAdmin(tables: Record<string, unknown>) {
  const read = (table: string) => {
    const query = {
      select: () => query,
      eq: () => query,
      in: () => query,
      maybeSingle: () => Promise.resolve({ data: tables[table] ?? null, error: null }),
    };
    return query;
  };
  return { from: read } as unknown as AdminClient;
}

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
      { delivery: live, now },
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

Deno.test("a visit email with emails off or no customer email is skipped; without its mailbox it fails (M1)", async () => {
  const tables = { service_appointments: visit, service_reminder_deliveries: { payload: text }, service_requests: request };
  assertEquals(await sendVisitEmail(fakeAdmin(tables), "CUSTOMER_CONFIRMATION", 41, { delivery: { mode: "OFF" }, now }), {
    sent: false, retryable: false, skipped: true,
    message: "Customer emails are turned off on the server, so no confirmation was sent.",
  });
  const noEmail = { ...tables, service_requests: { ...request, homeowner_email: "" } };
  assertEquals((await sendVisitEmail(fakeAdmin(noEmail), "VISIT_MOVED", 41, { delivery: live, now })), {
    sent: false, retryable: false, skipped: true,
    message: "This request has no customer email, so the customer was not emailed.",
  });
  const noMailbox = { ...tables, service_reminder_deliveries: { payload: null } };
  assertEquals(await sendVisitEmail(fakeAdmin(noMailbox), "CUSTOMER_CONFIRMATION", 41, { delivery: live, now }), {
    sent: false, retryable: false, message: "There is no mailbox to send it from.",
  });
});

Deno.test("a picked-day notice applies while the day is held, the call notice while the call is pending (M1, M2)", async () => {
  const proposal = { id: 81, request_id: 9, status: "COUNTER_PROPOSED", sender_mailbox: "anelda@valtriminc.com" };
  const notice = (kind: "CUSTOMER_PICKED_DAY" | "CALL_CUSTOMER" | "PICKED_DAY_SOON" | "PICKED_DAY_STARTED", tables: Record<string, unknown>) =>
    sendAnswerNotice(fakeAdmin({ service_proposals: proposal, service_requests: request, ...tables }), kind, 81, { delivery: live, now });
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
  const off = await sendAnswerNotice(fakeAdmin({}), "PICKED_DAY_STARTED", 81, { delivery: { mode: "OFF" }, now });
  assertEquals(off, { sent: false, retryable: false, skipped: true, message: "Emails are turned off, so the coordinator was not emailed." });
});
