import { assert, assertEquals, assertNotEquals, assertThrows } from "@std/assert";
import { AppointmentInputError } from "./customerServiceAppointments.ts";
import { invitationEmail, reminderEmail } from "./customerServiceEmailTemplates.mjs";
import {
  createProposalToken,
  proposalLinkSettings,
  proposalResponseLinks,
  verifyProposalToken,
  verifyProposalTokenWithPrevious,
  withoutCustomerLinks,
} from "./customerServiceProposalLink.ts";
import {
  customerAnswerNote,
  type CustomerProposalRow,
  customerProposalView,
  dayPartForWindow,
  parseResponseInput,
  type ProposalAftermath,
  proposalCurrent,
} from "./customerServiceProposalResponse.ts";
import { parseSendProposalInput } from "./customerServiceProposals.ts";

const secret = "a-test-secret-that-is-long-enough-123456";
const publicId = "8f7c2c9e-3b1a-4c55-9d2e-1f0a6b7c8d9e";

Deno.test("a proposal link is signed and only our signature opens it", async () => {
  const token = await createProposalToken(publicId.toUpperCase(), secret);
  assert(token.startsWith(`${publicId}.`));
  assertEquals(await verifyProposalToken(token, secret), publicId);
  assertEquals(await verifyProposalToken(token, "another-secret-that-is-long-enough-12345"), null);
  assertEquals(await verifyProposalToken(`${publicId}.${"A".repeat(43)}`, secret), null);
  assertEquals(await verifyProposalToken("not-a-token", secret), null);
  assertEquals(await verifyProposalToken(`${token}.extra`, secret), null);
});

// Decision D5 (23 Dec 2026): whoever opened the link of a saved email could answer as the customer.
Deno.test("the saved copy of an email leaves out the customer's links and nothing else (D5)", async () => {
  const links = proposalResponseLinks("https://app.example.com", await createProposalToken(publicId, secret), [1, 2]);
  const email = invitationEmail({
    folio: "CS-4401", homeownerName: "Marta", address: "1 Main St", work: "Doors", greeting: "Hi Marta,",
    message: "See https://valtriminc.com for photos.", links,
    options: [{ date: "2026-12-28", windowStart: "08:00" }, { date: "2026-12-29", windowStart: "10:00" }],
  });
  assert(email.text.includes("token="));
  const saved = withoutCustomerLinks(email.text);
  assert(!saved.includes("token=") && !saved.includes(publicId));
  assertEquals(saved.split("[button in the email]").length - 1, 3);
  assert(saved.includes("Accept option 2: [button in the email]"));
  assert(saved.includes("See https://valtriminc.com for photos."));
});

Deno.test("links need a long secret and an http address; each opens the customer page", () => {
  assertEquals(proposalLinkSettings({ secret: "short", publicAppUrl: "http://localhost:5173" }), null);
  assertEquals(proposalLinkSettings({ secret, publicAppUrl: "" }), null);
  assertEquals(proposalLinkSettings({ secret, publicAppUrl: "localhost:5173" }), null);
  const settings = proposalLinkSettings({ secret, publicAppUrl: " http://localhost:5173/ " });
  assertEquals(settings?.base, "http://localhost:5173");
  const links = proposalResponseLinks("http://localhost:5173", "abc.def", [1, 2]);
  assertEquals(links.options, [
    { number: 1, url: "http://localhost:5173/customer-service/respond?token=abc.def&choice=option-1" },
    { number: 2, url: "http://localhost:5173/customer-service/respond?token=abc.def&choice=option-2" },
  ]);
  assertEquals(links.none, "http://localhost:5173/customer-service/respond?token=abc.def&choice=none");
});

const options = [{ date: "2026-11-24", windowStart: "08:00" }, { date: "2026-11-23", windowStart: "10:00" }];
const links = proposalResponseLinks("https://app.example.com", "abc.def", [1, 2]);

Deno.test("with links, each offered day has its Accept button and the email a None button", () => {
  const email = invitationEmail({
    folio: "CS-2031", homeownerName: "Ana", options, address: "", work: "Shelving", greeting: "Hi,", message: "These:",
    links,
  });
  assertEquals((email.html.match(/>Accept this day</g) ?? []).length, 2);
  assert(email.html.includes('href="https://app.example.com/customer-service/respond?token=abc.def&amp;choice=option-2"'));
  assert(email.html.includes(">None of these days work</a>"));
  assert(email.html.includes("Choose the day that works for you with its button."));
  assert(email.text.includes("Accept option 1: https://app.example.com/customer-service/respond?token=abc.def&choice=option-1"));
  assert(email.text.includes("None of these days work: https://app.example.com/customer-service/respond?token=abc.def&choice=none"));
  // Without links the customer replies, as before.
  const plain = invitationEmail({
    folio: "CS-2031", homeownerName: "Ana", options, address: "", work: "", greeting: "Hi,", message: "These:",
  });
  assert(!plain.html.includes("Accept this day"));
  assert(plain.text.includes("Reply to this email with the option that works for you."));
  // The reminder keeps each day's original button, even when only option 2 is left.
  const reminder = reminderEmail({
    folio: "CS-2031", homeownerName: "Ana", options: [{ ...options[1], number: 2 }], address: "", work: "", links,
  });
  assert(reminder.html.includes("choice=option-2"));
  assert(!reminder.html.includes("choice=option-1"));
  assert(reminder.html.includes(">This day does not work</a>"));
});

const sendBody = (alternatives: unknown) => ({
  requestId: 20,
  expectedRequestUpdatedAt: "2026-11-05T10:00:00Z",
  options: [{ technicianIds: [4], date: "2026-11-24", windowStart: "08:00", workStart: "08:00", travelMinutes: {} }],
  invitation: { greeting: "Hi,", message: "These:" },
  alternatives,
});

Deno.test("a proposal can carry up to three other days, none on an offered day", () => {
  assertEquals(parseSendProposalInput(sendBody(undefined)).alternatives, []);
  const alternative = (date: string) => ({ date, windowStart: "10:00", workStart: "10:15", technicianIds: [4] });
  assertEquals(parseSendProposalInput(sendBody([alternative("2026-11-26"), alternative("2026-11-27")])).alternatives, [
    { date: "2026-11-26", windowStart: "10:00", workStart: "10:15", technicianIds: [4] },
    { date: "2026-11-27", windowStart: "10:00", workStart: "10:15", technicianIds: [4] },
  ]);
  for (const bad of [
    [alternative("2026-11-26"), alternative("2026-11-27"), alternative("2026-11-30"), alternative("2026-12-01")],
    [alternative("2026-11-24")],
    [alternative("2026-11-26"), alternative("2026-11-26")],
    [{ date: "2026-02-30", windowStart: "10:00", workStart: "10:15", technicianIds: [4] }],
    [{ date: "2026-11-26", windowStart: "10:00", workStart: "10:15", technicianIds: [] }],
    "2026-11-26",
  ]) {
    assertThrows(() => parseSendProposalInput(sendBody(bad)), AppointmentInputError);
  }
});

Deno.test("the page accepts a view, an offered day, another day or none", () => {
  assertEquals(parseResponseInput({ action: "view", token: " t.s " }), { action: "view", token: "t.s" });
  assertEquals(parseResponseInput({ action: "accept", token: "t", optionNumber: 2 }), { action: "accept", token: "t", optionNumber: 2 });
  assertEquals(parseResponseInput({ action: "choose", token: "t", alternative: 0 }), { action: "choose", token: "t", alternative: 0 });
  assertEquals(parseResponseInput({ action: "none", token: "t" }), { action: "none", token: "t", bestTime: "", phone: "" });
  assertEquals(
    parseResponseInput({ action: "none", token: "t", bestTime: "  After 5   PM ", phone: "(951) 555-0101" }),
    { action: "none", token: "t", bestTime: "After 5 PM", phone: "(951) 555-0101" },
  );
  for (const bad of [
    { action: "view" },
    { action: "none", token: "t", phone: "call me" },
    { action: "none", token: "t", bestTime: "x".repeat(81) },
    { action: "accept", token: "t", optionNumber: 3 },
    { action: "choose", token: "t", alternative: 5 },
    { action: "delete", token: "t" },
  ]) {
    assertThrows(() => parseResponseInput(bad), AppointmentInputError);
  }
});

// Wednesday 2026-11-25, 9:00 AM in California.
const now = new Date("2026-11-25T17:00:00Z");
const row = (overrides: Partial<CustomerProposalRow> = {}): CustomerProposalRow => ({
  id: 62,
  status: "SENT",
  sender_mailbox: "victor@valtriminc.com",
  accepted_option_id: null,
  alternatives: [
    { date: "2026-11-25", windowStart: "12:00" }, // today: no longer offered
    { date: "2026-11-27", windowStart: "10:00" },
  ],
  service_proposal_options: [
    { id: 72, option_number: 2, window_starts_at: "2026-11-30T16:00:00Z" },
    { id: 71, option_number: 1, window_starts_at: "2026-11-25T16:00:00Z" }, // started at 8:00 AM
  ],
  service_requests: {
    folio: "CS-3049",
    homeowner_name: "Fit Test Customer",
    work_category: "SHELVING",
    service_properties: { address: "200 Test Court", city: "Lake Elsinore", state: "CA", postal_code: "92532" },
  },
  ...overrides,
});

Deno.test("the page shows Valtrim's offer: days, windows, the address and the work, nothing internal", () => {
  const view = customerProposalView(row(), now);
  assertEquals(view.folio, "CS-3049");
  assertEquals(view.customerName, "Fit Test Customer");
  assertEquals(view.address, "200 Test Court, Lake Elsinore, CA 92532");
  assertEquals(view.work, "Shelving");
  assertEquals(view.options.map((option) => [option.number, option.date, option.windowStart, option.started]), [
    [1, "2026-11-25", "08:00", true],
    [2, "2026-11-30", "08:00", false],
  ]);
  assertEquals(view.alternatives, [{ index: 1, date: "2026-11-27", windowStart: "10:00", windowLabel: "10:00 AM–12:00 PM" }]);
  assertEquals(Object.keys(view).sort(), [
    "address", "alternatives", "customerName", "folio", "options", "picked", "status", "work",
  ]);
  // Once answered, no other days are offered and the accepted day is marked.
  const accepted = customerProposalView(row({ status: "ACCEPTED", accepted_option_id: 72 }), now);
  assertEquals(accepted.alternatives, []);
  assertEquals(accepted.options.find((option) => option.accepted)?.number, 2);
  assertNotEquals(accepted.status, "SENT");
});

Deno.test("a closed proposal's link gives only the answer, the day and the reference (plan v2 step 1.10)", () => {
  const accepted = customerProposalView(row({ status: "ACCEPTED", accepted_option_id: 72 }), now);
  // Only the day confirmed: not the name, the address, the work or the other day offered.
  assertEquals(accepted, {
    status: "ACCEPTED", folio: "CS-3049", customerName: "", address: "", work: "",
    options: [{
      number: 2, date: "2026-11-30", windowStart: "08:00", windowLabel: "8:00 AM–10:00 AM", started: false, accepted: true,
    }],
    alternatives: [],
    picked: null,
    current: null,
    visit: null,
  });
  for (const status of ["REJECTED", "CANCELLED"]) {
    const closed = customerProposalView(row({ status }), now);
    assertEquals([closed.customerName, closed.address, closed.work, closed.options, closed.alternatives, closed.picked],
      ["", "", "", [], [], null]);
    assertEquals(JSON.stringify(closed).includes("Test Court"), false);
  }
  // The day the customer picked stays, for the page's "We are holding…".
  const picked = customerProposalView(row({
    status: "COUNTER_PROPOSED",
    service_proposal_options: [
      { id: 71, option_number: 1, window_starts_at: "2026-11-30T16:00:00Z" },
      { id: 73, option_number: 3, window_starts_at: "2026-11-27T18:00:00Z" },
    ],
  }), now);
  assertEquals([picked.options, picked.address, picked.picked?.date], [[], "", "2026-11-27"]);
});

Deno.test("while the secret changes, a link signed with the previous one still opens (plan v2 step 1.10)", async () => {
  const previous = "the-previous-secret-that-is-long-enough-1";
  const oldLink = await createProposalToken(publicId, previous);
  const newLink = await createProposalToken(publicId, secret);
  assertEquals(await verifyProposalTokenWithPrevious(newLink, secret, previous), publicId);
  assertEquals(await verifyProposalTokenWithPrevious(oldLink, secret, previous), publicId);
  // Once the previous secret is removed, the old link is refused.
  assertEquals(await verifyProposalTokenWithPrevious(oldLink, secret), null);
  assertEquals(await verifyProposalTokenWithPrevious("not-a-token", secret, previous), null);
});

Deno.test("the page shows only the other days that still fit, and the day the customer picked", () => {
  const alternatives = [{ date: "2026-11-27", windowStart: "10:00" }, { date: "2026-11-30", windowStart: "12:00" }];
  const fitting = customerProposalView(row({ alternatives }), now, new Set([1]));
  assertEquals(fitting.alternatives.map((alternative) => alternative.index), [1]);

  // Option 3 is the picked day, held for the customer: not one of the offered days.
  const picked = customerProposalView(row({
    status: "COUNTER_PROPOSED",
    service_proposal_options: [
      { id: 71, option_number: 1, window_starts_at: "2026-11-30T16:00:00Z" },
      { id: 73, option_number: 3, window_starts_at: "2026-11-27T18:00:00Z" },
    ],
  }), now);
  // Its offered days are no longer given once it is answered (step 1.10).
  assertEquals(picked.options, []);
  assertEquals(picked.picked, { date: "2026-11-27", windowStart: "10:00", windowLabel: "10:00 AM–12:00 PM" });
  assertEquals(customerProposalView(row(), now).picked, null);
});

Deno.test("another day becomes a counter-proposal with its part of the day and a note", () => {
  assertEquals(dayPartForWindow("08:00"), "MORNING");
  assertEquals(dayPartForWindow("10:00"), "MIDDAY");
  assertEquals(dayPartForWindow("12:00"), "AFTERNOON");
  assertEquals(customerAnswerNote({ alternative: { date: "2026-11-27", windowStart: "10:00" } }),
    "From the proposal page: the customer chose Fri, Nov 27, arrival window 10:00 AM–12:00 PM, one of the other days offered.");
  assertEquals(customerAnswerNote({}),
    "From the proposal page: none of the days work for the customer. Call them to find another time.");
  assertEquals(customerAnswerNote({ bestTime: "After 5 PM", phone: "(951) 555-0101" }),
    "From the proposal page: none of the days work for the customer. Call them to find another time. " +
      "Best time to call: After 5 PM. Phone: (951) 555-0101.");
});

// Finding H-06 (14 Dec 2026, decided by the user): an old link shows the visit as it is now.
Deno.test("an old link shows the visit as it is now: moved, cancelled, replaced or no longer held (H-06)", () => {
  const after = (overrides: Partial<ProposalAftermath> = {}): ProposalAftermath => ({
    newerProposal: false, visits: [], closed: false, pickedHeld: false, ...overrides,
  });
  const accepted = row({ status: "ACCEPTED", accepted_option_id: 72 });
  // Moved from Mon Nov 30 to Wed Dec 2, 12:00 PM.
  const moved = customerProposalView(accepted, now, undefined, after({
    visits: [
      { window_starts_at: "2026-11-30T16:00:00Z", is_current: false },
      { window_starts_at: "2026-12-02T20:00:00Z", is_current: true },
    ],
  }));
  assertEquals([moved.current, moved.visit], ["VISIT", { date: "2026-12-02", windowStart: "12:00", windowLabel: "12:00 PM–2:00 PM" }]);
  const cancelled = customerProposalView(accepted, now, undefined, after({
    visits: [{ window_starts_at: "2026-11-30T16:00:00Z", is_current: false }],
  }));
  assertEquals([cancelled.current, cancelled.visit], ["CANCELLED", null]);
  // A newer proposal comes first, even with a visit.
  assertEquals(proposalCurrent(after({ newerProposal: true, visits: [{ window_starts_at: "x", is_current: true }] })), "SUPERSEDED");
  assertEquals(proposalCurrent(after({ closed: true })), "CLOSED");
  assertEquals(proposalCurrent(after()), null);

  // The day the customer picked: "holding" only while it is still held.
  const picked = row({
    status: "COUNTER_PROPOSED",
    service_proposal_options: [
      { id: 71, option_number: 1, window_starts_at: "2026-11-30T16:00:00Z" },
      { id: 73, option_number: 3, window_starts_at: "2026-11-27T18:00:00Z" },
    ],
  });
  assertEquals(customerProposalView(picked, now, undefined, after({ pickedHeld: true })).picked?.date, "2026-11-27");
  assertEquals(customerProposalView(picked, now, undefined, after()).picked, null);
  // Registered from the picked day: the page confirms the visit.
  const registered = customerProposalView(picked, now, undefined, after({
    visits: [{ window_starts_at: "2026-11-27T18:00:00Z", is_current: true }],
  }));
  assertEquals([registered.current, registered.visit?.date, registered.picked], ["VISIT", "2026-11-27", null]);
  // Still nothing private.
  assertEquals([registered.customerName, registered.address, registered.work], ["", "", ""]);
});
