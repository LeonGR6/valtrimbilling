// The confirmation email of path a, "Customer accepted by phone" (block B, step B4):
// after the appointment is registered, the customer gets the visit details from the
// coordinator's own mailbox. These helpers decide what is sent and to whom; the Edge
// Function does the sending and records it in service_communications.
import { AppointmentInputError } from "./customerServiceAppointments.ts";
import {
  confirmationEmail,
  confirmationTextProblems,
  mailingAddress,
  visitCancelledEmail,
  visitMovedEmail,
} from "./customerServiceEmailTemplates.mjs";
import { MicrosoftGraphSendError, MicrosoftGraphSyncError } from "./customerServiceMicrosoftGraph.ts";
import { serviceWorkTypeLabel } from "./customerServicePlanning.mjs";
import { type EmailAttachment, visitCalendarFile } from "./customerServiceVisitCalendar.ts";

export type ConfirmationInput = { greeting: string; message: string };

// Absent means "register without an email"; anything else must be a valid text.
export function parseConfirmationInput(value: unknown): ConfirmationInput | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new AppointmentInputError("The confirmation email has an invalid value.");
  }
  const { greeting, message } = value as Record<string, unknown>;
  const problems = confirmationTextProblems({ greeting, message });
  if (problems.length) throw new AppointmentInputError(problems.join(" "));
  return { greeting: String(greeting), message: String(message) };
}

// Who receives customer emails. While testing (decided 20 Nov 2026) every customer
// email goes to CUSTOMER_SERVICE_TEST_RECIPIENT instead; real customers are written
// to only with CUSTOMER_SERVICE_CUSTOMER_EMAILS=LIVE and no test recipient, which
// needs the user's OK. Without either, nothing is sent.
// Locks before going live (plan v2, points 0.2 and 0.3, 27 Nov 2026): live emails also
// need an https public address customers can open, and test_mode off in the database,
// so the two switches cannot disagree. Otherwise nothing is sent and reason says why.
// While testing, the addresses of CUSTOMER_SERVICE_TEST_ALLOWED_RECIPIENTS (exact, or "@domain"
// for a whole domain) get their emails for real, marked "[TEST]" (decided 1 Dec 2026, to test
// with the team's own mailboxes); any other address still goes to the test inbox.
export type CustomerEmailDelivery =
  | { mode: "TEST"; recipient: string; allowed?: string[] }
  | { mode: "LIVE" }
  | { mode: "OFF"; reason?: string };

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1", "0.0.0.0"]);

// What is wrong with the public app address for live emails, or null.
export function livePublicUrlProblem(publicAppUrl: string | undefined): string | null {
  const blocked = "Customer emails are blocked: CUSTOMER_SERVICE_PUBLIC_APP_URL must be the production https address";
  let url: URL;
  try {
    url = new URL(publicAppUrl?.trim() ?? "");
  } catch {
    return `${blocked}, and it is not set.`;
  }
  if (url.protocol !== "https:") return `${blocked}, not ${url.protocol.replace(":", "")}.`;
  if (LOCAL_HOSTS.has(url.hostname) || url.hostname.endsWith(".localhost") || url.hostname.endsWith(".local")) {
    return `${blocked}, not ${url.hostname}.`;
  }
  return null;
}

export const LIVE_WITH_TEST_MODE =
  "Customer emails are blocked: test mode is still on in the database. Turn off service_scheduling_settings.test_mode before going live.";

// "Ana@Example.com, @valtriminc.com" → ["ana@example.com", "@valtriminc.com"]
export function parseAllowedRecipients(value: string | undefined): string[] {
  return (value ?? "").split(/[,;\s]+/).map((entry) => entry.trim().toLowerCase()).filter((entry) => entry.includes("@"));
}

// Where one email goes and how its subject is marked.
export function addressedTo(
  delivery: Extract<CustomerEmailDelivery, { mode: "TEST" | "LIVE" }>,
  address: string,
  subject: string,
): { to: string; testMode: boolean; subject: string } {
  if (delivery.mode === "LIVE") return { to: address, testMode: false, subject };
  const email = address.trim().toLowerCase();
  const allowed = (delivery.allowed ?? []).some((entry) => entry.startsWith("@") ? email.endsWith(entry) : email === entry);
  return allowed
    ? { to: address, testMode: false, subject: `[TEST] ${subject}` }
    : { to: delivery.recipient, testMode: true, subject: `[TEST for ${address}] ${subject}` };
}

// testMode: service_scheduling_settings.test_mode; only read when emails are set to LIVE.
export function customerEmailDelivery(
  env: { testRecipient?: string; testAllowed?: string; customerEmails?: string; publicAppUrl?: string; testMode?: boolean },
): CustomerEmailDelivery {
  const testRecipient = env.testRecipient?.trim();
  if (testRecipient) return { mode: "TEST", recipient: testRecipient, allowed: parseAllowedRecipients(env.testAllowed) };
  if (env.customerEmails?.trim() !== "LIVE") return { mode: "OFF" };
  const problem = livePublicUrlProblem(env.publicAppUrl) ?? (env.testMode === false ? null : LIVE_WITH_TEST_MODE);
  return problem ? { mode: "OFF", reason: problem } : { mode: "LIVE" };
}

// What the coordinator reads when nothing was sent because emails are off or blocked.
export function emailsOffMessage(delivery: CustomerEmailDelivery, fallback: string) {
  return delivery.mode === "OFF" && delivery.reason ? delivery.reason : fallback;
}

export type ConfirmationRequest = {
  folio: string;
  homeowner_name: string | null;
  homeowner_email: string | null;
  work_category: string | null;
  service_properties: {
    address: string | null;
    city: string | null;
    state: string | null;
    postal_code: string | null;
  } | null;
};

export type PreparedConfirmation =
  | {
    send: true;
    to: string;
    customerEmail: string;
    testMode: boolean;
    subject: string;
    text: string;
    html: string;
    attachments: EmailAttachment[];
  }
  | { send: false; message: string };

// The address and work the customer sees, from the request.
function visitDetails(request: ConfirmationRequest) {
  const property = request.service_properties;
  return {
    address: mailingAddress({
      street: property?.address,
      city: property?.city,
      state: property?.state,
      postalCode: property?.postal_code,
    }),
    work: serviceWorkTypeLabel(request.work_category),
  };
}

// The email to the customer, or to the test inbox with "[TEST for …]" in the subject.
function addressed(
  delivery: Extract<CustomerEmailDelivery, { mode: "TEST" | "LIVE" }>,
  customerEmail: string,
  email: { subject: string; text: string; html: string },
  attachments: EmailAttachment[],
): PreparedConfirmation {
  const target = addressedTo(delivery, customerEmail, email.subject);
  return {
    send: true,
    to: target.to,
    customerEmail,
    testMode: target.testMode,
    subject: target.subject,
    text: email.text,
    html: email.html,
    attachments,
  };
}

// The visit change of the Reschedule block (27 Nov 2026), in California time.
export type VisitChange =
  | { kind: "MOVED"; date: string; windowStart: string; previousDate: string; previousWindowStart: string }
  | { kind: "CANCELLED"; date: string; windowStart: string };

// After the coordinator moved or cancelled a confirmed visit: the customer gets the new
// date (or the cancelled one) and a calendar file that updates or removes the event.
export function prepareVisitChange({ input, request, change, delivery, now = new Date() }: {
  input: ConfirmationInput;
  request: ConfirmationRequest;
  change: VisitChange;
  delivery: CustomerEmailDelivery;
  now?: Date;
}): PreparedConfirmation {
  const customerEmail = request.homeowner_email?.trim() ?? "";
  if (!customerEmail) {
    return { send: false, message: "This request has no customer email, so the customer was not emailed." };
  }
  if (delivery.mode === "OFF") {
    return {
      send: false,
      message: emailsOffMessage(delivery, "Customer emails are turned off on the server, so the customer was not emailed."),
    };
  }
  const { address, work } = visitDetails(request);
  const common = {
    folio: request.folio, homeownerName: request.homeowner_name, date: change.date, windowStart: change.windowStart,
    address, work, greeting: input.greeting, message: input.message,
  };
  const email = change.kind === "MOVED"
    ? visitMovedEmail({ ...common, previousDate: change.previousDate, previousWindowStart: change.previousWindowStart })
    : visitCancelledEmail(common);
  const calendar = visitCalendarFile({
    folio: request.folio, date: change.date, windowStart: change.windowStart, address, work, now,
    cancel: change.kind === "CANCELLED",
  });
  return addressed(delivery, customerEmail, email, calendar ? [calendar] : []);
}

export function prepareConfirmation({ input, request, date, windowStart, delivery }: {
  input: ConfirmationInput;
  request: ConfirmationRequest;
  date: string;
  windowStart: string;
  delivery: CustomerEmailDelivery;
}): PreparedConfirmation {
  const customerEmail = request.homeowner_email?.trim() ?? "";
  if (!customerEmail) {
    return { send: false, message: "This request has no customer email, so no confirmation was sent." };
  }
  if (delivery.mode === "OFF") {
    return {
      send: false,
      message: emailsOffMessage(delivery, "Customer emails are turned off on the server, so no confirmation was sent."),
    };
  }
  const { address, work } = visitDetails(request);
  const email = confirmationEmail({
    folio: request.folio,
    homeownerName: request.homeowner_name,
    date,
    windowStart,
    address,
    work,
    greeting: input.greeting,
    message: input.message,
  });
  // The visit as a calendar file the customer can add (decided 23 Nov 2026).
  const calendar = visitCalendarFile({ folio: request.folio, date, windowStart, address, work });
  return addressed(delivery, customerEmail, email, calendar ? [calendar] : []);
}

// True when Microsoft answered that it did not take the email. A timeout or an outage
// leaves it unknown: the email may still have been sent.
export function sendFailureIsCertain(error: unknown): boolean {
  if (error instanceof MicrosoftGraphSendError) return error.code !== "UNAVAILABLE";
  // Sign-in failures happen before anything is posted; sendMail names them apart (finding 11).
  return error instanceof MicrosoftGraphSyncError && ["AUTH_FAILED", "GRAPH_THROTTLED"].includes(error.code);
}

// True when an automatic reminder is worth trying again in a few minutes (plan v2 step
// 1.3): Microsoft answered that it did not take the email, so a retry cannot send it twice,
// and the cause usually passes (busy, or the sign-in). A wrong address, a missing mailbox
// or an unknown result are not retried.
export function sendFailureIsTemporary(error: unknown): boolean {
  if (error instanceof MicrosoftGraphSendError) return ["THROTTLED", "SIGN_IN_UNAVAILABLE"].includes(error.code);
  return error instanceof MicrosoftGraphSyncError && ["AUTH_FAILED", "GRAPH_THROTTLED"].includes(error.code);
}

// What the coordinator reads when Microsoft did not take the email. The appointment
// is already registered at that point.
export function confirmationFailureMessage(error: unknown, mailbox: string): string {
  const code = error instanceof MicrosoftGraphSendError || error instanceof MicrosoftGraphSyncError
    ? error.code
    : "";
  if (code === "FORBIDDEN") {
    return `${mailbox} is not allowed to send Customer Service emails. Add it to the senders in Exchange Online.`;
  }
  if (code === "MAILBOX_NOT_FOUND") {
    return `Microsoft 365 has no mailbox for ${mailbox}. Sign in with your Valtrim email to send customer emails.`;
  }
  if (code === "REJECTED") {
    return "Microsoft 365 rejected the email. Check the customer's email address.";
  }
  if (code === "AUTH_FAILED") {
    return "The app could not sign in to Microsoft 365, so the email was not sent.";
  }
  if (code === "SIGN_IN_UNAVAILABLE") {
    return "Microsoft 365 did not answer when the app signed in, so the email was not sent. Try again in a few minutes.";
  }
  if (code === "THROTTLED" || code === "GRAPH_THROTTLED") {
    return "Microsoft 365 is busy and did not take the email. Try again in a few minutes.";
  }
  return "Microsoft 365 did not take the email right now, so it may not have been sent. Confirm the visit with the customer.";
}
