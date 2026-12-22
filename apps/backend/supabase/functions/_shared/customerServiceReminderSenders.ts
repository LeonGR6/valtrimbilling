// One automatic reminder or coordinator notice, sent on its own (plan v2 step 1.3, 30 Nov
// 2026): the scheduled functions send what they claimed, and Resend sends a failed one
// again from Customer Service. Each reads the current proposal, visit and request, so a
// corrected customer email is used. They never claim or record the result: see
// customerServiceReminderRetries.ts.
// M1 (7 Dec 2026): the same holds for the emails sent when someone acts. Their first attempt
// goes through here too, so a retry builds the same email; what the database does not keep
// (the mailbox, the text the coordinator wrote) comes from the payload of their delivery.
// Finding 2 (8 Dec 2026): every sender gets the mark of its claimed email and hands it to
// deliverCustomerEmail, which marks it as being sent right before Microsoft 365 is called.
import {
  type ConfirmationInput,
  type CustomerEmailDelivery,
  emailsOffMessage,
  prepareConfirmation,
  prepareVisitChange,
} from "./customerServiceConfirmationEmail.ts";
import {
  type AdminClient,
  deliverCustomerEmail,
  notifyCoordinator,
  REQUEST_COLUMNS,
} from "./customerServiceCoordinator.ts";
import {
  coordinatorNoticeEmail,
  defaultConfirmationText,
  defaultInvitationText,
  mailingAddress,
} from "./customerServiceEmailTemplates.mjs";
import { prepareReminder, upcomingReminderOptions } from "./customerServiceProposalReminders.ts";
import { proposalLinksFromEnv } from "./customerServiceProposalLink.ts";
import { prepareInvitation } from "./customerServiceProposals.ts";
import {
  invitationOutcome,
  type ReminderKind,
  type SendMark,
  type SendOutcome,
} from "./customerServiceReminderRetries.ts";
import { californiaClockAt } from "./customerServiceScheduling.mjs";
import { prepareVisitReminder } from "./customerServiceVisitReminders.ts";

const OPTIONS = "service_proposal_options!service_proposal_options_proposal_id_fkey";
// The Builder's superintendent comes from the request's Job, as on screen.
const NOTICE_REQUEST_COLUMNS = "id, folio, homeowner_name, workflow_stage, closed_at, " +
  "service_properties(address, city, state, postal_code, " +
  "jobs(builders(name), superintendent:builder_contacts!jobs_superintendent_id_builder_id_superintendent_type_fkey(name, phone, office_phone, email)))";

type Options = { delivery: CustomerEmailDelivery; actorId?: string | null; now?: Date; mark: SendMark };
const notSent = (message: string): SendOutcome => ({ sent: false, retryable: false, message });
const skipped = (message: string): SendOutcome => ({ sent: false, retryable: false, message, skipped: true });
const outcome = (
  result: { sent: true } | { sent: false; retryable: boolean; message: string; skipped?: boolean },
  email?: { to: string; testMode: boolean },
): SendOutcome =>
  result.sent
    ? { sent: true, ...(email ? { to: email.to, testMode: email.testMode } : {}) }
    : { sent: false, retryable: result.retryable, message: result.message, skipped: result.skipped };

// The 24-hour reminder to the customer, with the buttons of the days that have not started.
export async function sendProposalReminder(admin: AdminClient, proposalId: number, { delivery, actorId = null, now = new Date(), mark }: Options) {
  const proposal = await admin.from("service_proposals")
    .select(`id, public_id, request_id, status, sender_mailbox, ${OPTIONS}(option_number, window_starts_at)`)
    .eq("id", proposalId).maybeSingle();
  if (proposal.error) throw proposal.error;
  const row = proposal.data as unknown as {
    public_id: string | null; request_id: number; status: string; sender_mailbox: string;
    service_proposal_options: { option_number: number; window_starts_at: string }[] | null;
  } | null;
  if (!row || row.status !== "SENT") return notSent("The proposal is no longer waiting for the customer.");
  const options = upcomingReminderOptions(row.service_proposal_options, now);
  if (!options.length) return notSent("Every offered day has started.");
  const request = await admin.from("service_requests").select(REQUEST_COLUMNS).eq("id", row.request_id).maybeSingle();
  if (request.error) throw request.error;
  if (!request.data) return notSent("The request was not found.");
  const links = await proposalLinksFromEnv(row.public_id ?? "", options.map((option) => option.number));
  // deno-lint-ignore no-explicit-any
  const prepared = prepareReminder({ request: request.data as any, options, links, delivery });
  if (!prepared.send) return notSent(prepared.message);
  const { send: _send, ...email } = prepared;
  return outcome(await deliverCustomerEmail({
    admin,
    actor: { id: actorId, email: row.sender_mailbox },
    requestId: row.request_id,
    type: "REMINDER",
    email,
    metadata: { proposalId, options },
    mark,
  }));
}

// A proposal's invitation sent again (plan v2 step 1.4) when the first sending stopped or
// Microsoft was busy: the text the coordinator wrote, the offered days that have not started,
// from the mailbox that sent the proposal.
export async function sendProposalInvitation(admin: AdminClient, proposalId: number, { delivery, actorId = null, now = new Date(), mark }: Options) {
  const proposal = await admin.from("service_proposals")
    .select(`id, public_id, request_id, status, sender_mailbox, invitation, ${OPTIONS}(option_number, window_starts_at)`)
    .eq("id", proposalId).maybeSingle();
  if (proposal.error) throw proposal.error;
  const row = proposal.data as unknown as {
    public_id: string | null; request_id: number; status: string; sender_mailbox: string;
    invitation: { greeting: string; message: string } | null;
    service_proposal_options: { option_number: number; window_starts_at: string }[] | null;
  } | null;
  if (!row || row.status !== "SENT") return notSent("The proposal is no longer waiting for the customer.");
  const options = upcomingReminderOptions(row.service_proposal_options, now);
  if (!options.length) return notSent("Every offered day started before the invitation could go out.");
  const request = await admin.from("service_requests").select(REQUEST_COLUMNS).eq("id", row.request_id).maybeSingle();
  if (request.error) throw request.error;
  if (!request.data) return notSent("The request was not found.");
  // deno-lint-ignore no-explicit-any
  const data = request.data as any;
  const links = await proposalLinksFromEnv(row.public_id ?? "", options.map((option) => option.number));
  const prepared = prepareInvitation({
    input: row.invitation ?? defaultInvitationText({ homeownerName: data.homeowner_name }),
    request: data,
    // With their own numbers: the links name them, and option 1 may have started already.
    options,
    delivery,
    links,
  });
  if (!prepared.send) return notSent(prepared.message);
  const { send: _send, ...email } = prepared;
  const delivered = await deliverCustomerEmail({
    admin,
    actor: { id: actorId, email: row.sender_mailbox },
    requestId: row.request_id,
    type: "APPOINTMENT_PROPOSAL",
    email,
    metadata: { proposalId, options: options.map((option) => ({ date: option.date, windowStart: option.windowStart })) },
    mark,
  });
  const result = invitationOutcome(delivered);
  return result.sent && !delivered.sent
    ? {
      ...result,
      unconfirmed: `We could not confirm it went out. Check Sent Items in ${row.sender_mailbox} before sending it again.`,
    }
    : result;
}

// The 48-hour "call the Builder" or the "days passed" email to the coordinator who sent the proposal.
export async function sendCoordinatorNotice(
  admin: AdminClient,
  kind: "BUILDER_CALL" | "DAYS_PASSED",
  proposalId: number,
  { actorId = null, mark }: { actorId?: string | null; mark: SendMark },
) {
  const proposal = await admin.from("service_proposals")
    .select("id, request_id, status, sender_mailbox").eq("id", proposalId).maybeSingle();
  if (proposal.error) throw proposal.error;
  const row = proposal.data as { request_id: number; status: string; sender_mailbox: string } | null;
  if (!row || row.status !== "SENT") return notSent("The proposal is no longer waiting for the customer.");
  const request = await admin.from("service_requests").select(NOTICE_REQUEST_COLUMNS).eq("id", row.request_id).maybeSingle();
  if (request.error) throw request.error;
  // deno-lint-ignore no-explicit-any
  const data = request.data as any;
  const property = data?.service_properties;
  const job = property?.jobs;
  const superintendent = job?.superintendent;
  return outcome(await notifyCoordinator({
    admin,
    mailbox: row.sender_mailbox,
    requestId: row.request_id,
    actorId,
    email: coordinatorNoticeEmail({
      kind,
      folio: data?.folio ?? "",
      customerName: data?.homeowner_name ?? "",
      address: mailingAddress({
        street: property?.address, city: property?.city, state: property?.state, postalCode: property?.postal_code,
      }),
      builder: kind === "BUILDER_CALL"
        ? {
          name: job?.builders?.name ?? "",
          superintendent: superintendent?.name ?? "",
          phone: superintendent?.phone || superintendent?.office_phone || "",
          email: superintendent?.email ?? "",
        }
        : null,
    }),
    metadata: { proposalId, kind },
    mark,
  }));
}

// The mailbox a visit's emails go out from: the one of the proposal that booked it, or of
// the coordinator who registered it.
async function visitMailbox(admin: AdminClient, visit: { proposal_id: number | null; created_by: string | null }) {
  const [proposal, creator] = await Promise.all([
    visit.proposal_id
      ? admin.from("service_proposals").select("sender_mailbox").eq("id", visit.proposal_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    visit.created_by
      ? admin.from("app_users").select("email").eq("id", visit.created_by).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  for (const result of [proposal, creator]) {
    if (result.error) throw result.error;
  }
  return String((proposal.data as { sender_mailbox?: string } | null)?.sender_mailbox ?? "") ||
    String((creator.data as { email?: string } | null)?.email ?? "");
}

// The visit reminder to the customer, from the mailbox of the proposal that booked the
// visit or of the coordinator who registered it.
export async function sendVisitReminder(admin: AdminClient, appointmentId: number, { delivery, actorId = null, now = new Date(), mark }: Options) {
  const appointment = await admin.from("service_appointments")
    .select("id, request_id, state, is_current, window_starts_at, created_by, proposal_id")
    .eq("id", appointmentId).maybeSingle();
  if (appointment.error) throw appointment.error;
  const row = appointment.data as {
    request_id: number; state: string; is_current: boolean; window_starts_at: string;
    created_by: string | null; proposal_id: number | null;
  } | null;
  if (!row || !row.is_current || row.state !== "SCHEDULED") return notSent("The visit was moved or cancelled.");
  if (Date.parse(row.window_starts_at) <= now.getTime()) return notSent("The visit already started.");

  const [request, mailbox] = await Promise.all([
    admin.from("service_requests").select(REQUEST_COLUMNS).eq("id", row.request_id).maybeSingle(),
    visitMailbox(admin, row),
  ]);
  if (request.error) throw request.error;
  if (!request.data) return notSent("The request was not found.");
  if (!mailbox) return notSent("There is no mailbox to send it from.");
  const visit = californiaClockAt(new Date(row.window_starts_at));
  // deno-lint-ignore no-explicit-any
  const prepared = prepareVisitReminder({ request: request.data as any, date: visit.date, windowStart: visit.time, delivery });
  if (!prepared.send) return notSent(prepared.message);
  const { send: _send, ...email } = prepared;
  return outcome(await deliverCustomerEmail({
    admin,
    actor: { id: actorId, email: mailbox },
    requestId: row.request_id,
    appointmentId,
    type: "REMINDER",
    email,
    metadata: { appointmentId, kind: "VISIT", date: visit.date, windowStart: visit.time },
    mark,
  }));
}

// What an email sent when someone acts keeps for its retries (M1): the mailbox it is sent
// from, the text the coordinator wrote, the previous day of a moved visit, when to call.
type ActionPayload = {
  mailbox?: string;
  greeting?: string;
  message?: string;
  previousDate?: string;
  previousWindowStart?: string;
  from?: string;
  bestTime?: string;
  phone?: string;
  startsAt?: string;
};

async function actionPayload(admin: AdminClient, kind: ReminderKind, targetId: number): Promise<ActionPayload> {
  const { data, error } = await admin.from("service_reminder_deliveries").select("payload")
    .eq("kind", kind).eq("target_id", targetId).maybeSingle();
  if (error) throw error;
  return ((data as { payload?: ActionPayload | null } | null)?.payload ?? {}) as ActionPayload;
}

// The confirmation of a visit, or the email after the coordinator moved or cancelled it
// (M1), from the mailbox that sent it first and with the text written then (the customer
// link's confirmation uses the default text). It applies until the visit's arrival window
// ends: the confirmation and the moved email while the visit is still the current one, the
// cancelled email while it stays cancelled and the request has no newer visit (finding H-01,
// 11 Dec 2026: its calendar file removes the request's one event, so a late one would remove
// the new visit from the customer's calendar). A confirmation from before M1 kept no mailbox:
// sent again (10 Dec 2026), it goes out from the visit's mailbox, like its reminder.
export async function sendVisitEmail(
  admin: AdminClient,
  kind: "CUSTOMER_CONFIRMATION" | "VISIT_MOVED" | "VISIT_CANCELLED",
  appointmentId: number,
  { delivery, actorId = null, now = new Date(), mark }: Options,
) {
  const [appointment, payload] = await Promise.all([
    admin.from("service_appointments")
      .select("id, request_id, state, is_current, window_starts_at, window_ends_at, proposal_id, created_by")
      .eq("id", appointmentId).maybeSingle(),
    actionPayload(admin, kind, appointmentId),
  ]);
  if (appointment.error) throw appointment.error;
  const row = appointment.data as {
    request_id: number; state: string; is_current: boolean; window_starts_at: string; window_ends_at: string;
    proposal_id: number | null; created_by: string | null;
  } | null;
  if (!row) return skipped("The visit was not found.");
  if (kind === "VISIT_CANCELLED" ? row.state !== "CANCELLED" : !row.is_current || row.state !== "SCHEDULED") {
    return skipped(kind === "VISIT_CANCELLED" ? "The visit is no longer cancelled." : "The visit was moved or cancelled since.");
  }
  if (Date.parse(row.window_ends_at) <= now.getTime()) return skipped("The visit's arrival window already ended.");
  if (kind === "VISIT_CANCELLED") {
    // A cancelled visit is never the current one, so any current visit of the request is newer.
    const current = await admin.from("service_appointments").select("id")
      .eq("request_id", row.request_id).eq("is_current", true).limit(1).maybeSingle();
    if (current.error) throw current.error;
    const currentId = (current.data as { id: number } | null)?.id;
    if (currentId != null && currentId !== appointmentId) {
      return skipped("The request has a newer visit, so this cancellation no longer applies.");
    }
  }
  const mailbox = payload.mailbox || (mark.resentBy !== undefined ? await visitMailbox(admin, row) : "");
  if (!mailbox) return notSent("There is no mailbox to send it from.");

  const request = await admin.from("service_requests").select(REQUEST_COLUMNS).eq("id", row.request_id).maybeSingle();
  if (request.error) throw request.error;
  if (!request.data) return skipped("The request was not found.");
  // deno-lint-ignore no-explicit-any
  const data = request.data as any;
  const input: ConfirmationInput | null = typeof payload.greeting === "string" && typeof payload.message === "string"
    ? { greeting: payload.greeting, message: payload.message }
    : kind === "CUSTOMER_CONFIRMATION"
    ? defaultConfirmationText({ homeownerName: data.homeowner_name })
    : null;
  if (!input) return notSent("The text of this email was not kept.");

  const visit = californiaClockAt(new Date(row.window_starts_at));
  const prepared = kind === "CUSTOMER_CONFIRMATION"
    ? prepareConfirmation({ input, request: data, date: visit.date, windowStart: visit.time, delivery })
    : prepareVisitChange({
      input,
      request: data,
      delivery,
      now,
      change: kind === "VISIT_MOVED"
        ? {
          kind: "MOVED", date: visit.date, windowStart: visit.time,
          previousDate: payload.previousDate ?? "", previousWindowStart: payload.previousWindowStart ?? "",
        }
        : { kind: "CANCELLED", date: visit.date, windowStart: visit.time },
    });
  if (!prepared.send) return skipped(prepared.message);
  const { send: _send, ...email } = prepared;
  return outcome(
    await deliverCustomerEmail({
      admin,
      actor: { id: actorId, email: mailbox },
      requestId: row.request_id,
      appointmentId,
      type: kind,
      email,
      metadata: kind === "CUSTOMER_CONFIRMATION"
        ? (payload.from ? { proposalId: row.proposal_id, from: payload.from } : {})
        : { change: kind === "VISIT_MOVED" ? "MOVED" : "CANCELLED" },
      mark,
    }),
    email,
  );
}

// The coordinator's notices about the customer's answer on the proposal page (M1) and about
// the day the customer picked that is still not approved (M2), to the mailbox that sent the
// proposal. A picked-day notice applies while that day is still held for the customer (the
// "soon" one only before it starts); the call notice while the request waits for the call; the
// one about a day whose technician was deactivated (finding 10) while the proposal waits.
export async function sendAnswerNotice(
  admin: AdminClient,
  kind: "CUSTOMER_PICKED_DAY" | "CALL_CUSTOMER" | "OFFERED_DAY_UNAVAILABLE" | "PICKED_DAY_SOON" | "PICKED_DAY_STARTED",
  proposalId: number,
  { delivery, actorId = null, now = new Date(), mark }: Options,
) {
  if (delivery.mode === "OFF") {
    return skipped(emailsOffMessage(delivery, "Emails are turned off, so the coordinator was not emailed."));
  }
  const proposal = await admin.from("service_proposals")
    .select("id, request_id, status, sender_mailbox").eq("id", proposalId).maybeSingle();
  if (proposal.error) throw proposal.error;
  const row = proposal.data as { request_id: number; status: string; sender_mailbox: string } | null;
  if (!row) return skipped("The proposal was not found.");
  const call = kind === "CALL_CUSTOMER";
  const unavailable = kind === "OFFERED_DAY_UNAVAILABLE";
  const [request, hold, payload] = await Promise.all([
    admin.from("service_requests").select(NOTICE_REQUEST_COLUMNS).eq("id", row.request_id).maybeSingle(),
    call || unavailable
      ? Promise.resolve({ data: null, error: null })
      : admin.from("service_proposal_holds").select("window_starts_at")
        .eq("proposal_id", proposalId).eq("picked_by_customer", true).maybeSingle(),
    call || unavailable ? actionPayload(admin, kind, proposalId) : Promise.resolve({} as ActionPayload),
  ]);
  if (request.error) throw request.error;
  if (hold.error) throw hold.error;
  // deno-lint-ignore no-explicit-any
  const data = request.data as any;
  if (!data) return skipped("The request was not found.");

  let picked = { date: "", time: "" };
  if (call) {
    if (row.status !== "REJECTED" || data.workflow_stage !== "NEEDS_CONTACT" || data.closed_at) {
      return skipped("The request is no longer waiting for a call.");
    }
  } else if (unavailable) {
    if (row.status !== "SENT") return skipped("The proposal is no longer waiting for the customer.");
    if (payload.startsAt) picked = californiaClockAt(new Date(payload.startsAt));
  } else {
    const held = hold.data as { window_starts_at: string } | null;
    if (!held) return skipped("The day the customer picked was already approved or replaced.");
    if (kind === "PICKED_DAY_SOON" && Date.parse(held.window_starts_at) <= now.getTime()) {
      return skipped("The day the customer picked already started.");
    }
    picked = californiaClockAt(new Date(held.window_starts_at));
  }
  const property = data.service_properties;
  return outcome(await notifyCoordinator({
    admin,
    mailbox: row.sender_mailbox,
    requestId: row.request_id,
    actorId,
    delivery,
    email: coordinatorNoticeEmail({
      kind,
      folio: data.folio ?? "",
      customerName: data.homeowner_name ?? "",
      address: mailingAddress({
        street: property?.address, city: property?.city, state: property?.state, postalCode: property?.postal_code,
      }),
      date: picked.date,
      windowStart: picked.time,
      bestTime: payload.bestTime ?? "",
      phone: payload.phone ?? "",
    }),
    metadata: { proposalId, kind },
    mark,
  }));
}

// The right sender for each email, for the scheduled retries and Resend.
export function sendReminder(admin: AdminClient, kind: ReminderKind, targetId: number, options: Options) {
  if (kind === "PROPOSAL_REMINDER") return sendProposalReminder(admin, targetId, options);
  if (kind === "VISIT_REMINDER") return sendVisitReminder(admin, targetId, options);
  if (kind === "PROPOSAL_INVITATION") return sendProposalInvitation(admin, targetId, options);
  if (kind === "CUSTOMER_CONFIRMATION" || kind === "VISIT_MOVED" || kind === "VISIT_CANCELLED") {
    return sendVisitEmail(admin, kind, targetId, options);
  }
  if (kind === "BUILDER_CALL" || kind === "DAYS_PASSED") {
    return sendCoordinatorNotice(admin, kind, targetId, { actorId: options.actorId, mark: options.mark });
  }
  return sendAnswerNotice(admin, kind, targetId, options);
}
