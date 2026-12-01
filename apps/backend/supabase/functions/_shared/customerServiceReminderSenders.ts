// One automatic reminder or coordinator notice, sent on its own (plan v2 step 1.3, 30 Nov
// 2026): the scheduled functions send what they claimed, and Resend sends a failed one
// again from Customer Service. Each reads the current proposal, visit and request, so a
// corrected customer email is used. They never claim or record the result: see
// customerServiceReminderRetries.ts.
import type { CustomerEmailDelivery } from "./customerServiceConfirmationEmail.ts";
import {
  type AdminClient,
  deliverCustomerEmail,
  notifyCoordinator,
  REQUEST_COLUMNS,
} from "./customerServiceCoordinator.ts";
import { coordinatorNoticeEmail, defaultInvitationText, mailingAddress } from "./customerServiceEmailTemplates.mjs";
import { prepareReminder, upcomingReminderOptions } from "./customerServiceProposalReminders.ts";
import { proposalLinksFromEnv } from "./customerServiceProposalLink.ts";
import { prepareInvitation } from "./customerServiceProposals.ts";
import { invitationOutcome, type ReminderKind, type SendOutcome } from "./customerServiceReminderRetries.ts";
import { californiaClockAt } from "./customerServiceScheduling.mjs";
import { prepareVisitReminder } from "./customerServiceVisitReminders.ts";

const OPTIONS = "service_proposal_options!service_proposal_options_proposal_id_fkey";
// The Builder's superintendent comes from the request's Job, as on screen.
const NOTICE_REQUEST_COLUMNS = "id, folio, homeowner_name, service_properties(address, city, state, postal_code, " +
  "jobs(builders(name), superintendent:builder_contacts!jobs_superintendent_id_builder_id_superintendent_type_fkey(name, phone, office_phone, email)))";

type Options = { delivery: CustomerEmailDelivery; actorId?: string | null; now?: Date };
const notSent = (message: string): SendOutcome => ({ sent: false, retryable: false, message });
const outcome = (result: { sent: true } | { sent: false; retryable: boolean; message: string }): SendOutcome =>
  result.sent ? { sent: true } : { sent: false, retryable: result.retryable, message: result.message };

// The 24-hour reminder to the customer, with the buttons of the days that have not started.
export async function sendProposalReminder(admin: AdminClient, proposalId: number, { delivery, actorId = null, now = new Date() }: Options) {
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
  }));
}

// A proposal's invitation sent again (plan v2 step 1.4) when the first sending stopped or
// Microsoft was busy: the text the coordinator wrote, the offered days that have not started,
// from the mailbox that sent the proposal.
export async function sendProposalInvitation(admin: AdminClient, proposalId: number, { delivery, actorId = null, now = new Date() }: Options) {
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
    options: options.map((option) => ({ date: option.date, windowStart: option.windowStart })),
    delivery,
    links,
  });
  if (!prepared.send) return notSent(prepared.message);
  const { send: _send, ...email } = prepared;
  return invitationOutcome(await deliverCustomerEmail({
    admin,
    actor: { id: actorId, email: row.sender_mailbox },
    requestId: row.request_id,
    type: "APPOINTMENT_PROPOSAL",
    email,
    metadata: { proposalId, options: options.map((option) => ({ date: option.date, windowStart: option.windowStart })) },
  }));
}

// The 48-hour "call the Builder" or the "days passed" email to the coordinator who sent the proposal.
export async function sendCoordinatorNotice(
  admin: AdminClient,
  kind: "BUILDER_CALL" | "DAYS_PASSED",
  proposalId: number,
  { actorId = null }: { actorId?: string | null } = {},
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
  }));
}

// The visit reminder to the customer, from the mailbox of the proposal that booked the
// visit or of the coordinator who registered it.
export async function sendVisitReminder(admin: AdminClient, appointmentId: number, { delivery, actorId = null, now = new Date() }: Options) {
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

  const [request, proposal, creator] = await Promise.all([
    admin.from("service_requests").select(REQUEST_COLUMNS).eq("id", row.request_id).maybeSingle(),
    row.proposal_id
      ? admin.from("service_proposals").select("sender_mailbox").eq("id", row.proposal_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    row.created_by
      ? admin.from("app_users").select("email").eq("id", row.created_by).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  for (const result of [request, proposal, creator]) {
    if (result.error) throw result.error;
  }
  const mailbox = String((proposal.data as { sender_mailbox?: string } | null)?.sender_mailbox ?? "") ||
    String((creator.data as { email?: string } | null)?.email ?? "");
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
  }));
}

// Resend: the right sender for a failed reminder.
export function sendReminder(admin: AdminClient, kind: ReminderKind, targetId: number, options: Options) {
  if (kind === "PROPOSAL_REMINDER") return sendProposalReminder(admin, targetId, options);
  if (kind === "VISIT_REMINDER") return sendVisitReminder(admin, targetId, options);
  if (kind === "PROPOSAL_INVITATION") return sendProposalInvitation(admin, targetId, options);
  return sendCoordinatorNotice(admin, kind, targetId, { actorId: options.actorId });
}
