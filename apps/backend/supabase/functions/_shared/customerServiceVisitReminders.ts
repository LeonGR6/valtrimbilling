// The reminder of a confirmed visit (decided 23 Nov 2026): the business day before the
// visit, from 3:00 PM California time until emails stop at 6:00 PM, once, from the mailbox
// of the proposal that booked it or of the coordinator who registered it. A visit booked
// after that time gets none: its confirmation just gave the details. The Edge Function
// customer-service-visit-reminders claims and sends them.
import {
  addressedTo,
  type ConfirmationRequest,
  type CustomerEmailDelivery,
  emailsOffMessage,
} from "./customerServiceConfirmationEmail.ts";
import { mailingAddress, visitReminderEmail } from "./customerServiceEmailTemplates.mjs";
import { serviceWorkTypeLabel } from "./customerServicePlanning.mjs";
import {
  californiaClockAt,
  californiaInstant,
  customerServiceEmailHours,
  isCustomerServiceBusinessDay,
  parseServiceDate,
  withinCustomerServiceEmailHours,
} from "./customerServiceScheduling.mjs";

export const VISIT_REMINDER_AT = "15:00";

// The business day before a date: Friday for a Monday visit, skipping holidays too.
export function previousBusinessDay(date: string) {
  const day = parseServiceDate(date);
  if (!day) return "";
  do day.setUTCDate(day.getUTCDate() - 1); while (!isCustomerServiceBusinessDay(day.toISOString().slice(0, 10)));
  return day.toISOString().slice(0, 10);
}

// The business day after a date: Monday after a Friday, skipping holidays too.
export function nextBusinessDay(date: string) {
  const day = parseServiceDate(date);
  if (!day) return "";
  do day.setUTCDate(day.getUTCDate() + 1); while (!isCustomerServiceBusinessDay(day.toISOString().slice(0, 10)));
  return day.toISOString().slice(0, 10);
}

// Plan v2 step 1.8 (2 Dec 2026): today's reminders are for the visits up to the end of the
// next business day, however far it is. A fixed four days ahead missed them when two
// holidays met a weekend: with Thursday and Friday closed, Wednesday reminds Monday's visits.
// The holidays must be loaded first.
export function visitReminderSearchEnd(now: Date) {
  const next = parseServiceDate(nextBusinessDay(californiaClockAt(now).date));
  if (!next) return null;
  next.setUTCDate(next.getUTCDate() + 1);
  return californiaInstant(next.toISOString().slice(0, 10), "00:00");
}

export interface VisitReminderRow {
  id: number;
  request_id: number;
  state: string;
  is_current: boolean;
  window_starts_at: string;
  created_at: string;
  visit_reminder_sent_at: string | null;
}

export interface DueVisitReminder {
  appointmentId: number;
  requestId: number;
  date: string;
  windowStart: string;
}

export function dueVisitReminders(rows: VisitReminderRow[], now: Date): DueVisitReminder[] {
  if (!withinCustomerServiceEmailHours(now)) return [];
  const today = californiaClockAt(now).date;
  return rows.flatMap((row) => {
    if (row.state !== "SCHEDULED" || !row.is_current || row.visit_reminder_sent_at) return [];
    const visit = californiaClockAt(new Date(row.window_starts_at));
    const reminderDay = previousBusinessDay(visit.date);
    if (reminderDay !== today) return [];
    const opensAt = californiaInstant(reminderDay, VISIT_REMINDER_AT);
    if (!opensAt || now.getTime() < opensAt.getTime() || Date.parse(row.created_at) >= opensAt.getTime()) return [];
    return [{ appointmentId: row.id, requestId: row.request_id, date: visit.date, windowStart: visit.time }];
  });
}

// Plan v2 step 1.3: a visit reminder waiting for a retry, or claimed by a run that stopped,
// whose day ended at 6:00 PM without sending fails then, so Customer Service shows it with
// Resend: the next day is the visit. A visit moved or cancelled meanwhile is left alone (its
// new appointment has its own reminder).
export interface OpenVisitReminder {
  target_id: number;
  status: string;
  claimed_until: string | null;
  last_error: string | null;
}

export function lateVisitReminders(
  open: OpenVisitReminder[],
  appointments: Pick<VisitReminderRow, "id" | "state" | "is_current" | "window_starts_at">[],
  now: Date,
) {
  const byId = new Map(appointments.map((appointment) => [Number(appointment.id), appointment]));
  return open.flatMap((row) => {
    if (row.status === "CLAIMED" && Date.parse(row.claimed_until ?? "") > now.getTime()) return [];
    const appointment = byId.get(Number(row.target_id));
    if (!appointment || appointment.state !== "SCHEDULED" || !appointment.is_current) return [];
    const reminderDay = previousBusinessDay(californiaClockAt(new Date(appointment.window_starts_at)).date);
    const closesAt = californiaInstant(reminderDay, customerServiceEmailHours.endsAt);
    if (!closesAt || now.getTime() < closesAt.getTime()) return [];
    const last = row.last_error ? ` Last error: ${row.last_error}` : "";
    return [{ appointmentId: Number(appointment.id), error: `It could not be sent before 6:00 PM.${last}` }];
  });
}

export type PreparedVisitReminder =
  | { send: true; to: string; customerEmail: string; testMode: boolean; subject: string; text: string; html: string }
  | { send: false; message: string };

export function prepareVisitReminder({ request, date, windowStart, delivery }: {
  request: ConfirmationRequest;
  date: string;
  windowStart: string;
  delivery: CustomerEmailDelivery;
}): PreparedVisitReminder {
  const customerEmail = request.homeowner_email?.trim() ?? "";
  if (!customerEmail) return { send: false, message: "The request has no customer email." };
  if (delivery.mode === "OFF") {
    return { send: false, message: emailsOffMessage(delivery, "Customer emails are turned off on the server.") };
  }
  const property = request.service_properties;
  const email = visitReminderEmail({
    folio: request.folio,
    homeownerName: request.homeowner_name,
    date,
    windowStart,
    address: mailingAddress({
      street: property?.address,
      city: property?.city,
      state: property?.state,
      postalCode: property?.postal_code,
    }),
    work: serviceWorkTypeLabel(request.work_category),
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
