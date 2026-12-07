// The 24-hour reminder of a proposal still waiting for the customer (block B, step B7).
// Decided 18-19 Nov 2026: one reminder, 24 calendar hours after sending (weekends
// included), from the mailbox that sent the proposal. It lists only the days whose
// window has not started; when every day has started nothing is sent and the screen asks
// for a new proposal (decision 6). These helpers pick the proposals and build the email;
// the Edge Function customer-service-proposal-reminders claims and sends them.
import {
  addressedTo,
  type ConfirmationRequest,
  type CustomerEmailDelivery,
  emailsOffMessage,
} from "./customerServiceConfirmationEmail.ts";
import { mailingAddress, reminderEmail } from "./customerServiceEmailTemplates.mjs";
import { serviceWorkTypeLabel } from "./customerServicePlanning.mjs";
import {
  californiaClockAt,
  customerServiceReminderAfterHours,
  withinCustomerServiceEmailHours,
} from "./customerServiceScheduling.mjs";

export interface ReminderProposalRow {
  id: number;
  public_id?: string;
  request_id: number;
  status: string;
  sender_mailbox: string;
  sent_at: string;
  reminder_sent_at: string | null;
  created_by: string | null;
  service_proposal_options: { option_number: number; window_starts_at: string }[] | null;
}

export interface DueReminder {
  proposalId: number;
  publicId: string;
  requestId: number;
  senderMailbox: string;
  createdBy: string | null;
  options: { number: number; date: string; windowStart: string }[];
}

// The delay is service_scheduling_settings.reminder_after_hours (24 today), loaded with
// loadCustomerServiceCalendarRules before the reminders are picked (M3, 7 Dec 2026).
export function reminderCutoff(now: Date) {
  return new Date(now.getTime() - customerServiceReminderAfterHours * 3_600_000);
}

// The offered days that have not started, as the reminder lists them.
export function upcomingReminderOptions(
  options: ReminderProposalRow["service_proposal_options"],
  now: Date,
): DueReminder["options"] {
  return [...(options ?? [])]
    .filter((option) => Date.parse(option.window_starts_at) > now.getTime())
    .sort((left, right) => left.option_number - right.option_number)
    .map((option) => {
      const window = californiaClockAt(new Date(option.window_starts_at));
      return { number: option.option_number, date: window.date, windowStart: window.time };
    });
}

// Only from 8:00 AM to 6:00 PM in California: one due at night goes out at 8:00 AM.
export function dueReminders(rows: ReminderProposalRow[], now: Date): DueReminder[] {
  if (!withinCustomerServiceEmailHours(now)) return [];
  const cutoff = reminderCutoff(now).getTime();
  return rows.flatMap((row) => {
    if (row.status !== "SENT" || row.reminder_sent_at || Date.parse(row.sent_at) > cutoff) return [];
    const options = upcomingReminderOptions(row.service_proposal_options, now);
    if (!options.length) return [];
    return [{
      proposalId: row.id,
      publicId: row.public_id ?? "",
      requestId: row.request_id,
      senderMailbox: row.sender_mailbox,
      createdBy: row.created_by,
      options,
    }];
  });
}

export type PreparedReminder =
  | { send: true; to: string; customerEmail: string; testMode: boolean; subject: string; text: string; html: string }
  | { send: false; message: string };

export function prepareReminder({ request, options, delivery, links = null }: {
  request: ConfirmationRequest;
  options: DueReminder["options"];
  delivery: CustomerEmailDelivery;
  links?: { options: { number: number; url: string }[]; none: string } | null;
}): PreparedReminder {
  const customerEmail = request.homeowner_email?.trim() ?? "";
  if (!customerEmail) return { send: false, message: "The request has no customer email." };
  if (delivery.mode === "OFF") {
    return { send: false, message: emailsOffMessage(delivery, "Customer emails are turned off on the server.") };
  }
  const property = request.service_properties;
  const email = reminderEmail({
    folio: request.folio,
    homeownerName: request.homeowner_name,
    options,
    address: mailingAddress({
      street: property?.address,
      city: property?.city,
      state: property?.state,
      postalCode: property?.postal_code,
    }),
    work: serviceWorkTypeLabel(request.work_category),
    links,
  });
  const target = addressedTo(delivery, customerEmail, email.subject);
  return {
    send: true,
    to: target.to,
    customerEmail,
    testMode: target.testMode,
    subject: target.subject,
    text: email.text,
    html: email.html,
  };
}
