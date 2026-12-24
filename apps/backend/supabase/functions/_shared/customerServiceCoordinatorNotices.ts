// Emails to the coordinator who sent a proposal, only when they must act (decided 23 Nov
// 2026): the customer picked another day or asked for a call on the proposal page (sent
// right away by customer-service-proposal-response), 48 hours passed without an answer,
// or every offered day started (both sent by customer-service-proposal-reminders, from
// 8:00 AM to 6:00 PM California time, once each). They follow the customer emails' mode:
// off sends nothing and test mode sends them to the test inbox.
import { addressedTo, type CustomerEmailDelivery } from "./customerServiceConfirmationEmail.ts";
import type { CustomerEmail } from "./customerServiceCoordinator.ts";
import { proposalDaysPassed } from "./customerServiceProposals.ts";
import {
  californiaClockAt,
  californiaInstant,
  customerServiceEmailHours,
  withinCustomerServiceEmailHours,
} from "./customerServiceScheduling.mjs";
import { previousBusinessDay } from "./customerServiceVisitReminders.ts";

export const BUILDER_CALL_AFTER_HOURS = 48;

export function prepareCoordinatorNotice({ mailbox, email, delivery }: {
  mailbox: string;
  email: { subject: string; text: string; html: string };
  delivery: CustomerEmailDelivery;
}): CustomerEmail | null {
  const to = mailbox.trim();
  if (!to || delivery.mode === "OFF") return null;
  const target = addressedTo(delivery, to, email.subject);
  return {
    to: target.to,
    customerEmail: to,
    testMode: target.testMode,
    subject: target.subject,
    text: email.text,
    html: email.html,
  };
}

export interface NoticeProposalRow {
  id: number;
  request_id: number;
  status: string;
  sender_mailbox: string;
  sent_at: string;
  builder_contacted_at: string | null;
  builder_call_notified_at: string | null;
  days_passed_notified_at: string | null;
  service_proposal_options: { window_starts_at: string }[] | null;
}

// The proposals whose coordinator gets the 48-hour Builder call or the "days passed"
// email now. Once every day has started only "days passed" applies: the Builder call no
// longer helps, as the screen shows.
export function dueCoordinatorNotices(rows: NoticeProposalRow[], now: Date) {
  const due = { builderCall: [] as NoticeProposalRow[], daysPassed: [] as NoticeProposalRow[] };
  if (!withinCustomerServiceEmailHours(now)) return due;
  const cutoff = now.getTime() - BUILDER_CALL_AFTER_HOURS * 3_600_000;
  for (const row of rows) {
    if (row.status !== "SENT") continue;
    if (proposalDaysPassed(row.service_proposal_options ?? [], now)) {
      if (!row.days_passed_notified_at) due.daysPassed.push(row);
    } else if (!row.builder_call_notified_at && !row.builder_contacted_at && Date.parse(row.sent_at) <= cutoff) {
      due.builderCall.push(row);
    }
  }
  return due;
}

// M2 (decided 7 Dec 2026): the day the customer picked on the proposal page stays held until
// the coordinator approves or replaces it. While it is still held, the coordinator who sent
// the proposal is told the business day before it, from 8:00 AM (PICKED_DAY_SOON), and again
// once its arrival window starts (PICKED_DAY_STARTED), within the email hours. A day picked
// after that 8:00 AM gets no "soon" notice: the coordinator was just told about it.
export interface PickedDayRow {
  proposal_id: number;
  window_starts_at: string;
  responded_at: string | null;
}

export function duePickedDayNotices(rows: PickedDayRow[], now: Date) {
  const due = { soon: [] as number[], started: [] as number[] };
  if (!withinCustomerServiceEmailHours(now)) return due;
  for (const row of rows) {
    const startsAt = Date.parse(row.window_starts_at);
    if (!Number.isFinite(startsAt)) continue;
    if (now.getTime() >= startsAt) {
      due.started.push(Number(row.proposal_id));
      continue;
    }
    const opensAt = californiaInstant(
      previousBusinessDay(californiaClockAt(new Date(startsAt)).date),
      customerServiceEmailHours.startsAt,
    );
    if (opensAt && now.getTime() >= opensAt.getTime() && Date.parse(row.responded_at ?? "") < opensAt.getTime()) {
      due.soon.push(Number(row.proposal_id));
    }
  }
  return due;
}
