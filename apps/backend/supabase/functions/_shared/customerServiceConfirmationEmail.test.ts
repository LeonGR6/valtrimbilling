import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { AppointmentInputError } from "./customerServiceAppointments.ts";
import {
  addressedTo,
  confirmationFailureMessage,
  customerEmailDelivery,
  emailsOffMessage,
  LIVE_WITH_TEST_MODE,
  livePublicUrlProblem,
  parseAllowedRecipients,
  parseConfirmationInput,
  prepareConfirmation,
  prepareVisitChange,
  sendFailureIsCertain,
  sendFailureIsTemporary,
} from "./customerServiceConfirmationEmail.ts";
import {
  confirmationEmail,
  confirmationTextProblems,
  defaultConfirmationText,
  defaultVisitCancelledText,
  defaultVisitMovedText,
  mailingAddress,
  visitCancelledEmail,
  visitMovedEmail,
} from "./customerServiceEmailTemplates.mjs";
import {
  createCustomerServiceMicrosoftGraph,
  MicrosoftGraphSendError,
} from "./customerServiceMicrosoftGraph.ts";

const request = {
  folio: "CS-2031",
  homeowner_name: "Yesenia Hernandez",
  homeowner_email: "customer@example.com",
  work_category: "SHELVING",
  service_properties: { address: "12720 Azure Way-Unit 33", city: "Hawthorne", state: "CA", postal_code: "90250" },
};
const typed = { greeting: "Hi Yesenia,", message: "Thanks for the call.\nSee you then." };

Deno.test("the confirmation keeps the typed greeting and message and fixes the visit details", () => {
  const email = confirmationEmail({
    folio: "CS-2031", homeownerName: "Yesenia Hernandez", date: "2026-11-24", windowStart: "08:00",
    address: mailingAddress({ street: "12720 Azure Way-Unit 33", city: "Hawthorne", state: "CA", postalCode: "90250" }),
    work: "Shelving\nreplacement", greeting: " Hi Yesenia, ", message: "Thanks for the call.\r\n  See you then. ",
  });
  assertEquals(email.subject, "Your Valtrim service visit is confirmed for Tue, Nov 24 (CS-2031)");
  assertEquals(email.text, [
    "Hi Yesenia,",
    "",
    "Thanks for the call.",
    "See you then.",
    "",
    "Date: Tuesday, November 24, 2026",
    "Arrival window: 8:00 AM–10:00 AM",
    "Address: 12720 Azure Way-Unit 33, Hawthorne, CA 90250",
    "Work: Shelving replacement",
    "Reference: CS-2031",
  ].join("\n"));
  assertEquals(defaultConfirmationText({ homeownerName: "" }).greeting, "Hello,");
});

Deno.test("the greeting and message must be filled in, short and without special characters", () => {
  assertEquals(confirmationTextProblems(typed), []);
  assertEquals(confirmationTextProblems({ greeting: " ", message: "" }), ["Enter a greeting.", "Enter a message."]);
  assertEquals(confirmationTextProblems({ greeting: "x".repeat(201), message: "x".repeat(2001) }), [
    "Keep the greeting to 200 characters.", "Keep the message to 2000 characters.",
  ]);
  assertEquals(confirmationTextProblems({ greeting: "Hi\u0007", message: "Bell\u0007" }), [
    "Remove special characters from the greeting.", "Remove special characters from the message.",
  ]);
  assertEquals(parseConfirmationInput(undefined), null);
  assertEquals(parseConfirmationInput(typed), typed);
  assertThrows(() => parseConfirmationInput({ greeting: "", message: "x" }), AppointmentInputError, "Enter a greeting.");
  assertThrows(() => parseConfirmationInput("send"), AppointmentInputError);
});

Deno.test("while testing every customer email goes to the test inbox; real customers only when LIVE", () => {
  assertEquals(customerEmailDelivery({ testRecipient: " tester@example.com ", customerEmails: "LIVE" }),
    { mode: "TEST", recipient: "tester@example.com", allowed: [] });
  assertEquals(customerEmailDelivery({
    customerEmails: "LIVE", publicAppUrl: "https://valtrimbilling.vercel.app", testMode: false,
  }), { mode: "LIVE" });
  assertEquals(customerEmailDelivery({}), { mode: "OFF" });

  const base = { input: typed, request, date: "2026-11-24", windowStart: "08:00" };
  const test = prepareConfirmation({ ...base, delivery: { mode: "TEST", recipient: "tester@example.com" } });
  assert(test.send);
  assertEquals([test.to, test.customerEmail, test.testMode], ["tester@example.com", "customer@example.com", true]);
  assertEquals(test.subject, "[TEST for customer@example.com] Your Valtrim service visit is confirmed for Tue, Nov 24 (CS-2031)");

  const live = prepareConfirmation({ ...base, delivery: { mode: "LIVE" } });
  assert(live.send);
  assertEquals([live.to, live.testMode], ["customer@example.com", false]);
  // The visit goes along as a calendar file the customer can add.
  assertEquals(live.attachments.map((file) => [file.name, file.contentType]), [["valtrim-service-visit.ics", "text/calendar"]]);
  assert(live.attachments[0].content.includes("LOCATION:12720 Azure Way-Unit 33\\, Hawthorne\\, CA 90250"));

  assertEquals(prepareConfirmation({ ...base, delivery: { mode: "OFF" } }), {
    send: false, message: "Customer emails are turned off on the server, so no confirmation was sent.",
  });
  assertEquals(prepareConfirmation({ ...base, request: { ...request, homeowner_email: " " }, delivery: { mode: "LIVE" } }), {
    send: false, message: "This request has no customer email, so no confirmation was sent.",
  });
});

Deno.test("each reason Microsoft gives becomes a message the coordinator can act on", () => {
  const mailbox = "someone@valtriminc.com";
  assertEquals(confirmationFailureMessage(new MicrosoftGraphSendError("FORBIDDEN"), mailbox),
    "someone@valtriminc.com is not allowed to send Customer Service emails. Add it to the senders in Exchange Online.");
  assertEquals(confirmationFailureMessage(new MicrosoftGraphSendError("MAILBOX_NOT_FOUND"), "me@outlook.com"),
    "Microsoft 365 has no mailbox for me@outlook.com. Sign in with your Valtrim email to send customer emails.");
  assertEquals(confirmationFailureMessage(new MicrosoftGraphSendError("REJECTED"), mailbox),
    "Microsoft 365 rejected the email. Check the customer's email address.");
  assertEquals(confirmationFailureMessage(new Error("network"), mailbox),
    "Microsoft 365 did not take the email right now, so it may not have been sent. Confirm the visit with the customer.");
});

const tenantId = "10000000-0000-0000-0000-000000000001";
const clientId = "30000000-0000-0000-0000-000000000003";
const auth = () => Response.json({ access_token: "FAKE-ACCESS-TOKEN", token_type: "Bearer", expires_in: 3600 });
function graph(replies: Response[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const client = createCustomerServiceMicrosoftGraph({
    tenantId, clientId, clientSecret: "FAKE-TEST-SECRET", diagnose: () => {},
    fetcher: (async (input, init = {}) => {
      calls.push({ url: String(input), init });
      const reply = replies.shift();
      if (!reply) throw new Error("Unexpected external request in a simulation.");
      return reply;
    }) as typeof fetch,
  });
  return { client, calls };
}
const mail = { to: "tester@example.com", subject: "Subject", text: "Body" };

Deno.test("an email is sent as plain text from the coordinator's mailbox and kept in Sent Items", async () => {
  const { client, calls } = graph([auth(), new Response(null, { status: 202 })]);
  await client.sendMail("anelda@valtriminc.com", mail);
  assertEquals(calls[1].url, "https://graph.microsoft.com/v1.0/users/anelda%40valtriminc.com/sendMail");
  assertEquals(calls[1].init.method, "POST");
  assertEquals(JSON.parse(String(calls[1].init.body)), {
    message: {
      subject: "Subject",
      body: { contentType: "Text", content: "Body" },
      toRecipients: [{ emailAddress: { address: "tester@example.com" } }],
    },
    saveToSentItems: true,
  });
});

Deno.test("only an expired token is retried; other failures are never resent", async () => {
  const retried = graph([auth(), new Response(null, { status: 401 }), auth(), new Response(null, { status: 202 })]);
  await retried.client.sendMail("anelda@valtriminc.com", mail);
  assertEquals(retried.calls.length, 4);

  for (const [status, code] of [[403, "FORBIDDEN"], [404, "MAILBOX_NOT_FOUND"], [400, "REJECTED"], [429, "THROTTLED"], [503, "UNAVAILABLE"]] as const) {
    const failed = graph([auth(), Response.json({ error: { code: "Any", message: "Hidden" } }, { status })]);
    const error = await assertRejects(() => failed.client.sendMail("anelda@valtriminc.com", mail), MicrosoftGraphSendError);
    assertEquals([error.code, failed.calls.length], [code, 2]);
  }
});

Deno.test("a sign-in that does not answer posted nothing, so the email can be tried again (finding 11)", async () => {
  // Microsoft's own error, and no answer at all; then the second sign-in after an expired token.
  const cases: [Response[], number][] = [
    [[new Response(null, { status: 503 })], 1],
    [[], 1],
    [[auth(), new Response(null, { status: 401 }), new Response(null, { status: 500 })], 3],
  ];
  for (const [replies, calls] of cases) {
    const failed = graph(replies);
    const error = await assertRejects(() => failed.client.sendMail("anelda@valtriminc.com", mail), MicrosoftGraphSendError);
    assertEquals([error.code, failed.calls.length], ["SIGN_IN_UNAVAILABLE", calls]);
    assertEquals([sendFailureIsCertain(error), sendFailureIsTemporary(error)], [true, true]);
    assertEquals(confirmationFailureMessage(error, "anelda@valtriminc.com"),
      "Microsoft 365 did not answer when the app signed in, so the email was not sent. Try again in a few minutes.");
  }
  // The same failure while sending may have gone out: it is never tried again.
  const sending = graph([auth()]);
  const unknown = await assertRejects(() => sending.client.sendMail("anelda@valtriminc.com", mail));
  assertEquals([sendFailureIsCertain(unknown), sendFailureIsTemporary(unknown)], [false, false]);
});

Deno.test("a calendar file is sent as a file attachment", async () => {
  const { client, calls } = graph([auth(), new Response(null, { status: 202 })]);
  await client.sendMail("anelda@valtriminc.com", {
    ...mail, attachments: [{ name: "visit.ics", contentType: "text/calendar", content: "BEGIN:VCALENDAR\r\nX:–\r\n" }],
  });
  assertEquals(JSON.parse(String(calls[1].init.body)).message.attachments, [{
    "@odata.type": "#microsoft.graph.fileAttachment",
    name: "visit.ics",
    contentType: "text/calendar",
    // UTF-8, so the en dash survives.
    contentBytes: "QkVHSU46VkNBTEVOREFSDQpYOuKAkw0K",
  }]);
});

Deno.test("the HTML version is sent as HTML", async () => {
  const { client, calls } = graph([auth(), new Response(null, { status: 202 })]);
  await client.sendMail("anelda@valtriminc.com", { ...mail, html: "<p>Body</p>" });
  assertEquals(JSON.parse(String(calls[1].init.body)).message.body, { contentType: "HTML", content: "<p>Body</p>" });
});

Deno.test("the HTML email follows the team layout and escapes what was typed", () => {
  const email = confirmationEmail({
    folio: "CS-2031", homeownerName: "Yesenia", date: "2026-11-24", windowStart: "08:00",
    address: "12720 Azure Way & Co, Hawthorne, CA 90250", work: "Shelving <replacement>",
    greeting: "Hi <b>Yesenia</b>,", message: "Line one\nLine two\n\n<script>alert(1)</script>",
  });
  const html = email.html;
  // The frame of the team's other emails: light page, white 600 px card, dark header.
  assert(html.startsWith("<!doctype html>"));
  assert(html.includes("background-color: #f4f7fb;"));
  assert(html.includes("width: 600px; max-width: 600px;"));
  assert(html.includes("background-color: #111827;"));
  assert(html.includes(">Your service visit is confirmed</h1>"));
  assert(html.includes("Your Valtrim service visit is confirmed for Tuesday, November 24, 2026, 8:00 AM–10:00 AM."));
  // Typed or stored text never becomes markup.
  assert(!html.includes("<script>"));
  assert(!html.includes("<b>Yesenia</b>"));
  assert(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert(html.includes("Hi &lt;b&gt;Yesenia&lt;/b&gt;,"));
  assert(html.includes("12720 Azure Way &amp; Co, Hawthorne, CA 90250"));
  assert(html.includes("Shelving &lt;replacement&gt;"));
  // A line break stays inside its paragraph; a blank line starts a new one.
  assert(html.includes("Line one<br>Line two</p>"));
  assert(html.includes("about your Valtrim service request CS-2031"));
  // No closing note and no signature (removed 23 Nov 2026): the details end the email.
  assert(!html.includes("If this day no longer works"));
  assert(!html.includes("Valtrim Customer Service"));
  assert(email.text.endsWith("Reference: CS-2031"));
});

// Reschedule block, part R3 (27 Nov 2026).
Deno.test("a moved visit's email shows the new date, the old one struck through and the fixed details", () => {
  const email = visitMovedEmail({
    folio: "CS-2023", homeownerName: "Charline Bessermin", date: "2026-12-03", windowStart: "10:00",
    previousDate: "2026-12-01", previousWindowStart: "08:00", address: "5242 Guava Lane, Banning, CA 92220",
    work: "Doors", greeting: "", message: "",
  });
  assertEquals(email.subject, "Your Valtrim service visit was moved to Thu, Dec 3 (CS-2023)");
  assertEquals(email.text.split("\n\n").slice(0, 2), [
    defaultVisitMovedText({ homeownerName: "Charline Bessermin" }).greeting,
    "As we agreed, your Valtrim service visit has a new date. Here are the details:",
  ]);
  assert(email.text.includes("New date: Thursday, December 3, 2026\nArrival window: 10:00 AM–12:00 PM"));
  assert(email.text.includes("Previous date: Tuesday, December 1, 2026, 8:00 AM–10:00 AM"));
  assert(email.text.endsWith("If your calendar still shows the previous date, delete it."));
  assert(email.html.includes("Your service visit was moved"));
  assert(email.html.includes('text-decoration: line-through;">Tuesday, December 1, 2026, 8:00 AM–10:00 AM</div>'));
});

Deno.test("a cancelled visit's email names the cancelled day and its typed text is escaped", () => {
  const email = visitCancelledEmail({
    folio: "CS-3404", homeownerName: "", date: "2026-11-30", windowStart: "08:00", address: "", work: "Shelving",
    greeting: "Hi <Zhuan>,", message: "The Builder cancelled the work order.",
  });
  assertEquals(email.subject, "Your Valtrim service visit on Mon, Nov 30 was cancelled (CS-3404)");
  assertEquals(defaultVisitCancelledText({}).greeting, "Hello,");
  assert(email.text.startsWith("Hi <Zhuan>,\n\nThe Builder cancelled the work order."));
  assert(email.text.includes("Cancelled visit: Monday, November 30, 2026, 8:00 AM–10:00 AM"));
  assert(email.html.includes("Hi &lt;Zhuan&gt;,"));
  assert(!email.html.includes("<Zhuan>"));
});

Deno.test("moved and cancelled visits go to the test inbox with a calendar file that updates or removes the visit", () => {
  const delivery = customerEmailDelivery({ testRecipient: "leon@valtriminc.com" });
  const moved = prepareVisitChange({
    input: typed, request, delivery, now: new Date("2026-11-27T18:00:00Z"),
    change: { kind: "MOVED", date: "2026-12-03", windowStart: "10:00", previousDate: "2026-12-01", previousWindowStart: "08:00" },
  });
  assert(moved.send);
  assertEquals([moved.to, moved.customerEmail, moved.testMode], ["leon@valtriminc.com", "customer@example.com", true]);
  assertEquals(moved.subject, "[TEST for customer@example.com] Your Valtrim service visit was moved to Thu, Dec 3 (CS-2031)");
  assert(moved.text.startsWith("Hi Yesenia,\n\nThanks for the call.\nSee you then."));
  assertEquals(moved.attachments.map((file) => file.name), ["valtrim-service-visit.ics"]);
  assert(moved.attachments[0].content.includes("UID:CS-2031-visit@valtriminc.com"));
  assert(moved.attachments[0].content.includes("DTSTART:20261203T180000Z"));

  const cancelled = prepareVisitChange({
    input: typed, request, delivery: { mode: "LIVE" }, now: new Date("2026-11-28T18:00:00Z"),
    change: { kind: "CANCELLED", date: "2026-12-03", windowStart: "10:00" },
  });
  assert(cancelled.send);
  assertEquals([cancelled.to, cancelled.testMode], ["customer@example.com", false]);
  assertEquals(cancelled.attachments.map((file) => file.name), ["valtrim-service-visit-cancelled.ics"]);
  assert(cancelled.attachments[0].content.includes("METHOD:CANCEL"));

  assertEquals(prepareVisitChange({
    input: typed, request: { ...request, homeowner_email: null }, delivery,
    change: { kind: "CANCELLED", date: "2026-12-03", windowStart: "10:00" },
  }), { send: false, message: "This request has no customer email, so the customer was not emailed." });
  assertEquals(prepareVisitChange({
    input: typed, request, delivery: { mode: "OFF" }, change: { kind: "CANCELLED", date: "2026-12-03", windowStart: "10:00" },
  }).send, false);
});

// Locks before going live (plan v2, points 0.2 and 0.3, 27 Nov 2026).
Deno.test("live emails need an https public address and test_mode off; otherwise nothing is sent and it says why", () => {
  const live = { customerEmails: "LIVE", publicAppUrl: "https://valtrimbilling.vercel.app/", testMode: false };
  assertEquals(customerEmailDelivery(live), { mode: "LIVE" });
  for (const [publicAppUrl, ending] of [
    ["http://localhost:5173", "not http."],
    ["https://localhost:5173", "not localhost."],
    ["https://127.0.0.1", "not 127.0.0.1."],
    ["https://valtrim.local", "not valtrim.local."],
    ["http://valtrimbilling.vercel.app", "not http."],
    [undefined, "and it is not set."],
  ] as const) {
    const delivery = customerEmailDelivery({ ...live, publicAppUrl });
    assertEquals(delivery.mode, "OFF", String(publicAppUrl));
    assert(livePublicUrlProblem(publicAppUrl)?.endsWith(ending), `${publicAppUrl}: ${livePublicUrlProblem(publicAppUrl)}`);
  }
  // The two switches cannot disagree: live emails wait until test_mode is off (or known).
  assertEquals(customerEmailDelivery({ ...live, testMode: true }), { mode: "OFF", reason: LIVE_WITH_TEST_MODE });
  assertEquals(customerEmailDelivery({ ...live, testMode: undefined }), { mode: "OFF", reason: LIVE_WITH_TEST_MODE });
  // The test inbox does not need either lock.
  assertEquals(customerEmailDelivery({ testRecipient: "tester@example.com", publicAppUrl: "http://localhost:5173", testMode: true }),
    { mode: "TEST", recipient: "tester@example.com", allowed: [] });

  const blocked = customerEmailDelivery({ ...live, publicAppUrl: "http://localhost:5173" });
  const message = prepareConfirmation({ input: typed, request, date: "2026-11-24", windowStart: "08:00", delivery: blocked });
  assertEquals(message.send, false);
  assert(!message.send && message.message.startsWith("Customer emails are blocked: CUSTOMER_SERVICE_PUBLIC_APP_URL"));
  assertEquals(emailsOffMessage({ mode: "OFF" }, "fallback"), "fallback");
});

Deno.test("while testing, the allowed addresses get their emails for real, marked [TEST]; the rest go to the test inbox", () => {
  const delivery = customerEmailDelivery({
    testRecipient: "tester@example.com",
    testAllowed: " Coworker@Gmail.com, @valtriminc.com ;not-an-address ",
  });
  assertEquals(delivery, { mode: "TEST", recipient: "tester@example.com", allowed: ["coworker@gmail.com", "@valtriminc.com"] });
  if (delivery.mode !== "TEST") throw new Error("Expected test mode.");
  const subject = "Choose a day for your Valtrim service visit (CS-4390)";
  assertEquals(addressedTo(delivery, "coworker@gmail.com", subject), { to: "coworker@gmail.com", testMode: false, subject: `[TEST] ${subject}` });
  assertEquals(addressedTo(delivery, "acalvillo@valtriminc.com", subject).to, "acalvillo@valtriminc.com");
  // A real customer, or a look-alike domain, still goes to the test inbox.
  assertEquals(addressedTo(delivery, "paulnancycraig@gmail.com", subject),
    { to: "tester@example.com", testMode: true, subject: `[TEST for paulnancycraig@gmail.com] ${subject}` });
  assertEquals(addressedTo(delivery, "someone@notvaltriminc.com", subject).to, "tester@example.com");
  assertEquals(parseAllowedRecipients(undefined), []);
});
