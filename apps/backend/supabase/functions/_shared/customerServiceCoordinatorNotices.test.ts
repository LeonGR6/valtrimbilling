import { assert, assertEquals, assertThrows } from "@std/assert";
import { coordinatorNoticeEmail } from "./customerServiceEmailTemplates.mjs";
import { setCustomerServiceHolidays } from "./customerServiceScheduling.mjs";
import {
  dueCoordinatorNotices,
  duePickedDayNotices,
  type NoticeProposalRow,
  prepareCoordinatorNotice,
} from "./customerServiceCoordinatorNotices.ts";

// Friday 2026-11-27, 9:00 AM in California.
const now = new Date("2026-11-27T17:00:00Z");
const row = (overrides: Partial<NoticeProposalRow> = {}): NoticeProposalRow => ({
  id: 70,
  request_id: 3049,
  status: "SENT",
  sender_mailbox: "anelda@valtriminc.com",
  // Wednesday 9:00 AM: exactly 48 hours before.
  sent_at: "2026-11-25T17:00:00Z",
  builder_contacted_at: null,
  builder_call_notified_at: null,
  days_passed_notified_at: null,
  // Monday 30, 8:00 AM.
  service_proposal_options: [{ window_starts_at: "2026-11-30T16:00:00Z" }],
  ...overrides,
});
const ids = (due: ReturnType<typeof dueCoordinatorNotices>) => ({
  builderCall: due.builderCall.map((entry) => entry.id),
  daysPassed: due.daysPassed.map((entry) => entry.id),
});

Deno.test("the coordinator is emailed to call the Builder 48 hours after sending, once", () => {
  assertEquals(ids(dueCoordinatorNotices([row()], now)), { builderCall: [70], daysPassed: [] });
  for (const waiting of [
    row({ sent_at: "2026-11-25T17:01:00Z" }), // one minute short
    row({ builder_call_notified_at: "2026-11-27T16:00:00Z" }), // already emailed
    row({ builder_contacted_at: "2026-11-27T16:30:00Z" }), // already called
    row({ status: "ACCEPTED" }),
  ]) {
    assertEquals(ids(dueCoordinatorNotices([waiting], now)), { builderCall: [], daysPassed: [] });
  }
});

Deno.test("once every offered day started, the coordinator is told the days passed instead", () => {
  const passed = row({ service_proposal_options: [{ window_starts_at: "2026-11-27T16:00:00Z" }] }); // today 8:00 AM
  assertEquals(ids(dueCoordinatorNotices([passed], now)), { builderCall: [], daysPassed: [70] });
  assertEquals(ids(dueCoordinatorNotices([{ ...passed, days_passed_notified_at: "2026-11-27T16:15:00Z" }], now)),
    { builderCall: [], daysPassed: [] });
  // One day still ahead: not passed yet.
  const oneAhead = row({
    sent_at: "2026-11-26T17:00:00Z",
    service_proposal_options: [{ window_starts_at: "2026-11-27T16:00:00Z" }, { window_starts_at: "2026-11-30T16:00:00Z" }],
  });
  assertEquals(ids(dueCoordinatorNotices([oneAhead], now)), { builderCall: [], daysPassed: [] });
});

Deno.test("coordinator notices wait for 8:00 AM to 6:00 PM in California", () => {
  assertEquals(ids(dueCoordinatorNotices([row()], new Date("2026-11-28T02:00:00Z"))), { builderCall: [], daysPassed: [] });
  assertEquals(ids(dueCoordinatorNotices([row()], new Date("2026-11-27T15:59:00Z"))), { builderCall: [], daysPassed: [] });
});

Deno.test("a notice goes to the coordinator's mailbox, or to the test inbox while testing", () => {
  const email = { subject: "CS-3049: call the customer", text: "Call them.", html: "<p>Call them.</p>" };
  assertEquals(prepareCoordinatorNotice({ mailbox: " anelda@valtriminc.com ", email, delivery: { mode: "LIVE" } }), {
    to: "anelda@valtriminc.com", customerEmail: "anelda@valtriminc.com", testMode: false, ...email,
  });
  const test = prepareCoordinatorNotice({ mailbox: "anelda@valtriminc.com", email, delivery: { mode: "TEST", recipient: "test@example.com" } });
  assertEquals(test?.to, "test@example.com");
  assertEquals(test?.subject, "[TEST for anelda@valtriminc.com] CS-3049: call the customer");
  assertEquals(prepareCoordinatorNotice({ mailbox: "anelda@valtriminc.com", email, delivery: { mode: "OFF" } }), null);
  assertEquals(prepareCoordinatorNotice({ mailbox: " ", email, delivery: { mode: "LIVE" } }), null);
});

Deno.test("each notice says what to do, with the details that help do it", () => {
  const base = { folio: "CS-3049", customerName: "Fit Test Customer", address: "200 Test Court, Lake Elsinore, CA 92532" };
  const picked = coordinatorNoticeEmail({ ...base, kind: "CUSTOMER_PICKED_DAY", date: "2026-12-01", windowStart: "10:00" });
  assertEquals(picked.subject, "CS-3049: the customer picked another day (Tue, Dec 1)");
  assert(picked.text.startsWith("None of the offered days worked for Fit Test Customer, who picked Tuesday, December 1, 2026, arrival window 10:00 AM–12:00 PM"));
  const call = coordinatorNoticeEmail({ ...base, kind: "CALL_CUSTOMER", bestTime: "After 5 PM", phone: "(951) 555-0101" });
  assertEquals(call.subject, "CS-3049: call the customer");
  assert(call.text.endsWith("Customer: Fit Test Customer\nAddress: 200 Test Court, Lake Elsinore, CA 92532\n" +
    "Best time: After 5 PM\nPhone: (951) 555-0101\nReference: CS-3049"));
  const builder = coordinatorNoticeEmail({
    ...base, kind: "BUILDER_CALL",
    builder: { name: "Lennar", superintendent: "Sam <Super>", phone: "(951) 555-0199", email: "" },
  });
  assertEquals(builder.subject, "CS-3049: no answer after 48 hours, call the Builder");
  assert(builder.text.includes("Builder: Lennar\nContact: Sam <Super>\nPhone: (951) 555-0199\nReference"));
  assert(builder.html.includes("Sam &lt;Super&gt;"));
  assert(!builder.text.includes("Email:"));
  // Finding 10: a day whose technician was deactivated after it was offered.
  const unavailable = coordinatorNoticeEmail({ ...base, kind: "OFFERED_DAY_UNAVAILABLE", date: "2026-12-29", windowStart: "08:00" });
  assertEquals(unavailable.subject, "CS-3049: the customer tried to accept a day that is no longer available");
  assert(unavailable.text.startsWith("Fit Test Customer tried to accept Tuesday, December 29, 2026, arrival window 8:00 AM–10:00 AM on the proposal page"));
  const passed = coordinatorNoticeEmail({ ...base, kind: "DAYS_PASSED" });
  assertEquals(passed.subject, "CS-3049: the offered days passed without an answer");
  assertThrows(() => coordinatorNoticeEmail({ ...base, kind: "OTHER" }));
});

Deno.test("the coordinator is told about a picked day still not approved: the business day before and when it starts (M2)", () => {
  // The customer picked Mon 7 Dec 2026, arrival window 8:00 AM (4:00 PM UTC), on Wed 2 Dec.
  const picked = { proposal_id: 81, window_starts_at: "2026-12-07T16:00:00Z", responded_at: "2026-12-02T19:00:00Z" };
  // Fri 4 Dec: nothing at 7:59 AM, the "soon" notice from 8:00 AM (the business day before Monday).
  assertEquals(duePickedDayNotices([picked], new Date("2026-12-04T15:59:00Z")), { soon: [], started: [] });
  assertEquals(duePickedDayNotices([picked], new Date("2026-12-04T16:00:00Z")), { soon: [81], started: [] });
  // Thu 3 Dec is too early.
  assertEquals(duePickedDayNotices([picked], new Date("2026-12-03T20:00:00Z")), { soon: [], started: [] });
  // Mon 7 Dec at 8:00 AM the window starts: "started" instead.
  assertEquals(duePickedDayNotices([picked], new Date("2026-12-07T16:00:00Z")), { soon: [], started: [81] });
  // Never at night.
  assertEquals(duePickedDayNotices([picked], new Date("2026-12-08T04:00:00Z")), { soon: [], started: [] });
});

Deno.test("a day picked after that 8:00 AM gets no notice before it, and holidays are skipped (M2)", () => {
  // Picked on Fri 4 Dec at 9:00 AM for Monday: the coordinator was just told.
  const late = { proposal_id: 82, window_starts_at: "2026-12-07T16:00:00Z", responded_at: "2026-12-04T17:00:00Z" };
  assertEquals(duePickedDayNotices([late], new Date("2026-12-04T18:00:00Z")), { soon: [], started: [] });
  // Picked Mon 23 Nov for Fri 27 Nov: Thanksgiving (Thu 26) is skipped, so Wed 25 from 8:00 AM.
  setCustomerServiceHolidays([{ date: "2026-11-26", name: "Thanksgiving Day" }]);
  try {
    const friday = { proposal_id: 83, window_starts_at: "2026-11-27T18:00:00Z", responded_at: "2026-11-23T18:00:00Z" };
    assertEquals(duePickedDayNotices([friday], new Date("2026-11-25T16:00:00Z")), { soon: [83], started: [] });
  } finally {
    setCustomerServiceHolidays([]);
  }
});

Deno.test("the picked-day notices say the day and what to do (M2)", () => {
  const base = { folio: "CS-3049", customerName: "Fit Test Customer", address: "200 Test Court, Lake Elsinore, CA 92532" };
  const soon = coordinatorNoticeEmail({ ...base, kind: "PICKED_DAY_SOON", date: "2026-12-07", windowStart: "08:00" });
  assertEquals(soon.subject, "CS-3049: approve the day the customer picked (Mon, Dec 7)");
  assert(soon.text.startsWith("Fit Test Customer picked Monday, December 7, 2026, arrival window 8:00 AM–10:00 AM"));
  assert(soon.text.includes("still not approved. Approve it in the Proposal Workspace"));
  const started = coordinatorNoticeEmail({ ...base, kind: "PICKED_DAY_STARTED", date: "2026-12-07", windowStart: "08:00" });
  assertEquals(started.subject, "CS-3049: the day the customer picked started without a visit");
  assert(started.text.includes("started without being approved: no visit is registered. Call the customer"));
});
