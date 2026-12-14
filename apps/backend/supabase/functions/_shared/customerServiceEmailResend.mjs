// Sending again an email that already went out to the customer (docs/customer-service-
// notificaciones-plan.md, 10 Dec 2026): the ones sent when someone acts, the invitation (the
// only one the customer answers), the confirmation and the visit moved or cancelled emails.
// The two reminders the system sends on its own (24-hour and visit) are only shown as sent
// automatically: the invitation and the confirmation carry the same (user's decision, 10 Dec
// 2026, replacing D1's "all of them"). The coordinator's own notices are only listed (D2). Shared by the Edge
// Function customer-service-resend-reminder and the screens, so both name each email the
// same way. Whether an email still applies is decided by its sender when it goes out; the
// screens only predict it to hide the button.
// Email review of 10 Dec 2026 (decisions D1 and D2): a coordinator may send the customer another
// proposal reminder, with the reminder's own text ("we have not heard back"), once the automatic
// one went out, and at most one email about the proposal a day. The visit reminder is still
// only shown; the confirmation sends the visit details again.
import { californiaClockAt, customerServiceTimeZone } from './customerServiceScheduling.mjs'

// A second send of the same email waits this long after the last one that went out, so a
// double click or two coordinators never mail the customer twice in a row.
export const resendGapMinutes = 10

export const resendableEmailKinds = Object.freeze([
  'PROPOSAL_INVITATION', 'CUSTOMER_CONFIRMATION', 'VISIT_MOVED', 'VISIT_CANCELLED',
])

// The reminders the system sends on its own, listed as sent automatically.
export const automaticEmailKinds = Object.freeze(['PROPOSAL_REMINDER', 'VISIT_REMINDER'])

// The one a coordinator may also send, as "Send another reminder" (D1).
export const manualReminderKinds = Object.freeze(['PROPOSAL_REMINDER'])

const californiaTime = new Intl.DateTimeFormat('en-US', { timeZone: customerServiceTimeZone, hour: 'numeric', minute: '2-digit' })

// Why another proposal reminder cannot go out now, or '' when it can (D2): the customer gets
// at most one email about a proposal a day, in California. attempts: every recorded attempt of
// the proposal's invitation and reminders, as { sent, at, name }, where name says which one
// ("Invitation", "Proposal reminder"). Its first condition, the automatic reminder already out,
// is checked by the caller.
/** @param {{ sent: boolean, at: string, name?: string }[]} attempts @param {Date} now */
export function reminderRefusal(attempts, now) {
  const today = californiaClockAt(now).date
  const sentToday = attempts
    .filter((attempt) => attempt.sent && Number.isFinite(Date.parse(attempt.at)))
    .filter((attempt) => californiaClockAt(new Date(attempt.at)).date === today)
    .sort((left, right) => Date.parse(right.at) - Date.parse(left.at))
  if (!sentToday.length) return ''
  const last = sentToday[0]
  const what = last.name ? `the ${last.name.toLowerCase()}` : 'an email about this proposal'
  return `The customer already got ${what} today at ${californiaTime.format(new Date(last.at))}. `
    + 'Another reminder can go out tomorrow.'
}

// The type each one is recorded with in service_communications.
export const resendRecordTypes = Object.freeze({
  PROPOSAL_INVITATION: 'APPOINTMENT_PROPOSAL',
  PROPOSAL_REMINDER: 'REMINDER',
  VISIT_REMINDER: 'REMINDER',
  CUSTOMER_CONFIRMATION: 'CUSTOMER_CONFIRMATION',
  VISIT_MOVED: 'VISIT_MOVED',
  VISIT_CANCELLED: 'VISIT_CANCELLED',
})

const positiveId = (value) => {
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

// Which email a recorded one is ({ kind, targetId }), or null for a coordinator notice.
// email: a service_communications row as { type, appointmentId, proposalId, visit }, where
// visit is true for a visit reminder (metadata.kind "VISIT").
/** @param {{ type?: string, appointmentId?: unknown, proposalId?: unknown, visit?: boolean }} email */
export function resendTargetOf(email) {
  const type = email?.type
  if (type === 'APPOINTMENT_PROPOSAL') {
    const targetId = positiveId(email.proposalId)
    return targetId ? { kind: 'PROPOSAL_INVITATION', targetId } : null
  }
  if (type === 'REMINDER') {
    const targetId = positiveId(email.visit ? email.appointmentId : email.proposalId)
    return targetId ? { kind: email.visit ? 'VISIT_REMINDER' : 'PROPOSAL_REMINDER', targetId } : null
  }
  if (type === 'CUSTOMER_CONFIRMATION' || type === 'VISIT_MOVED' || type === 'VISIT_CANCELLED') {
    const targetId = positiveId(email.appointmentId)
    return targetId ? { kind: type, targetId } : null
  }
  return null
}

// When this email may go out again: 10 minutes after the last one that went out. Null when
// none went out. attempts: as for resendRefusal.
/** @param {{ sent: boolean, at: string }[]} attempts */
export function resendAvailableAt(attempts) {
  const sentAt = attempts.filter((attempt) => attempt.sent).map((attempt) => Date.parse(attempt.at))
    .filter(Number.isFinite)
  return sentAt.length ? new Date(Math.max(...sentAt) + resendGapMinutes * 60_000) : null
}

// Why this email cannot be sent again now, or '' when it can. attempts: every recorded
// attempt of that email as { sent, at }, in any order.
/** @param {{ sent: boolean, at: string }[]} attempts @param {Date} now */
export function resendRefusal(attempts, now) {
  const sentAt = attempts.filter((attempt) => attempt.sent).map((attempt) => Date.parse(attempt.at))
    .filter(Number.isFinite)
  if (!sentAt.length) return 'Only an email that already went out can be sent again.'
  const minutes = Math.floor((now.getTime() - Math.max(...sentAt)) / 60_000)
  if (minutes >= resendGapMinutes) return ''
  const wait = resendGapMinutes - Math.max(0, minutes)
  return `It went out ${minutes <= 0 ? 'less than a minute' : `${minutes} min`} ago. Wait ${wait} min to send it again.`
}
