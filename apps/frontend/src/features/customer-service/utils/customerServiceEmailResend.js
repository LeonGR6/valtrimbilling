// Sending again an email that already went out to the customer (10 Dec 2026, plan in
// docs/customer-service-notificaciones-plan.md). The rules shared with the Edge Function
// live in its _shared module; this decides what the screens show. The server's senders
// decide for good when it goes out, so a stale screen only gets a clear refusal.
import {
  automaticEmailKinds, manualReminderKinds, reminderRefusal, resendAvailableAt, resendGapMinutes, resendTargetOf,
} from '../../../../../backend/supabase/functions/_shared/customerServiceEmailResend.mjs'
import {
  californiaInstant, customerServiceEmailHours, previousBusinessDay, visitReminderStartsAt,
} from './customerServiceScheduling.js'
import {
  formatCaliforniaDateTime, formatCaliforniaTime, formatLongCaliforniaDate, formatTime, formatWeekdayDate,
} from './dates.js'

export * from '../../../../../backend/supabase/functions/_shared/customerServiceEmailResend.mjs'

const later = (value, now) => Date.parse(value ?? '') > now.getTime()

// Why this email no longer applies, or '' while it does, as its sender decides
// (customerServiceReminderSenders.ts). proposal: { status, optionStarts }; appointment:
// { state, isCurrent, windowStartsAt, windowEndsAt }. Unknown (not read) means it may apply.
// newerVisit: the request has a current visit other than this one, so a cancelled email would
// remove it from the customer's calendar (finding H-01, 11 Dec 2026).
export function resendNotApplicable(kind, { proposal, appointment, newerVisit = false, now = new Date() }) {
  if (kind === 'PROPOSAL_INVITATION' || kind === 'PROPOSAL_REMINDER') {
    if (proposal === undefined) return ''
    if (!proposal || proposal.status !== 'SENT') return 'The proposal is no longer waiting for the customer.'
    return (proposal.optionStarts ?? []).some((start) => later(start, now)) ? '' : 'Every offered day has started.'
  }
  if (appointment === undefined) return ''
  if (!appointment) return 'The visit was not found.'
  if (kind === 'VISIT_CANCELLED') {
    if (appointment.state !== 'CANCELLED') return 'The visit is no longer cancelled.'
  } else if (!appointment.isCurrent || appointment.state !== 'SCHEDULED') {
    return 'The visit was moved or cancelled.'
  }
  if (kind === 'VISIT_REMINDER') return later(appointment.windowStartsAt, now) ? '' : 'The visit already started.'
  if (!later(appointment.windowEndsAt, now)) return "The visit's arrival window already ended."
  return kind === 'VISIT_CANCELLED' && newerVisit ? 'The request has a newer visit, so this cancellation no longer applies.' : ''
}

// A visit reminder that did not go out and is tried again on its own (finding 8, 30 Dec 2026).
// It goes out with the first run after its time, and there is one every 15 minutes: past this
// margin nobody waits for it any more, and the coordinator can send the details again.
const reminderRetryMarginMinutes = 20

// The pending retry of a visit's reminder, { at }, or null when there is none; at is null while it
// is being sent. delivery: its service_reminder_deliveries row, { status, retryAt, claimedUntil }.
function pendingRetry(delivery, now) {
  if (!['RETRY', 'CLAIMED'].includes(delivery?.status)) return null
  const at = delivery.status === 'RETRY' ? delivery.retryAt : null
  return Date.parse(at ?? delivery.claimedUntil) + reminderRetryMarginMinutes * 60_000 > now.getTime() ? { at } : null
}

const retryText = (retry) => (retry.at ? `is tried again ${formatCaliforniaDateTime(retry.at)}` : 'is being sent now')

// The emails of a request (newest first) with a resend option on the latest attempt of each
// email to the customer that went out at least once: { kind, targetId, applies, reason }. The
// reminders the system sends on its own are marked automatic; only the proposal reminder gets
// an option, "Send another reminder", with its one-a-day rule (email review, 10 Dec 2026).
// applies: it still makes sense to send (the visit or proposal it is about is as it was);
// reason: why it cannot go out now, '' when it can (the 10-minute wait counts here, so an
// email that applies may wait). Older attempts point to the latest one (latestId); coordinator
// notices get nothing (decision D2). currentVisitIds: the request's current visits, null when
// they were not read. reminderDeliveries: the visit reminders still being tried, by visit, null
// when they were not read. A failed visit reminder says so in retry, or in retryUnknown; while it
// waits, the visit's confirmation or visit moved email, which has the same details, waits too.
export function withResendOptions(emails, {
  proposals = new Map(), appointments = new Map(), currentVisitIds = null, reminderDeliveries = new Map(), now = new Date(),
} = {}) {
  return withAlternatives(resendOptions(emails, { proposals, appointments, currentVisitIds, reminderDeliveries, now }))
}

// What the customer can be sent instead of the visit reminder, which the system sends on its
// own: the same details, in an email that can go out again (10 Dec 2026), the visit's
// confirmation or its visit moved email.
const alternativeKinds = { VISIT_REMINDER: ['CUSTOMER_CONFIRMATION', 'VISIT_MOVED'] }
const alternativeNames = { CUSTOMER_CONFIRMATION: 'confirmation', VISIT_MOVED: 'visit moved email' }

function withAlternatives(listed) {
  return listed.map((email) => {
    if (!email.automatic || email.latestId != null || email.resend || email.retry || email.retryUnknown) return email
    const target = resendTargetOf(email)
    const kinds = alternativeKinds[target.kind] ?? []
    const sibling = listed.find((other) => other.resend?.applies
      && kinds.includes(other.resend.kind) && String(other.resend.targetId) === String(target.targetId))
    return sibling ? { ...email, alternative: { kind: sibling.resend.kind, targetId: sibling.resend.targetId } } : email
  })
}

// The button that opens that email in the Emails window: "Open the confirmation".
export function alternativeButtonLabel(email) {
  return email?.alternative ? `Open the ${alternativeNames[email.alternative.kind]}` : ''
}

// The 10-minute wait after the last send of an email, or '' once it is over.
function gapWait(attempts, now) {
  const availableAt = resendAvailableAt(attempts)
  return availableAt && availableAt.getTime() > now.getTime()
    ? `It went out less than ${resendGapMinutes} minutes ago. It can go out again ${formatCaliforniaDateTime(availableAt.toISOString())}.`
    : ''
}

const isProposalEmailOf = (proposalId) => (email) => {
  const target = resendTargetOf(email)
  return (target?.kind === 'PROPOSAL_INVITATION' || target?.kind === 'PROPOSAL_REMINDER')
    && String(target.targetId) === String(proposalId)
}

// Every attempt of a proposal's invitation and reminders, as reminderRefusal reads them: the
// one-a-day rule counts them all.
function proposalAttempts(emails, proposalId) {
  return emails.filter(isProposalEmailOf(proposalId))
    .map((email) => ({ sent: email.sent, at: email.at, name: email.shortLabel }))
}

function resendOptions(emails, { proposals, appointments, currentVisitIds, reminderDeliveries, now }) {
  const attempts = new Map()
  for (const email of emails) {
    const target = resendTargetOf(email)
    if (!target) continue
    const key = `${target.kind}:${target.targetId}`
    attempts.set(key, [...(attempts.get(key) ?? []), email])
  }
  return emails.map((email) => {
    const target = resendTargetOf(email)
    const all = target ? attempts.get(`${target.kind}:${target.targetId}`) : null
    if (!target) return { ...email, resend: null, latestId: null }
    const automatic = automaticEmailKinds.includes(target.kind)
    const another = manualReminderKinds.includes(target.kind)
    const marked = automatic ? { automatic } : {}
    if (all[0] !== email) return { ...email, resend: null, latestId: all[0].id, ...marked }
    if (automatic && !another) {
      const retry = email.sent ? null : pendingRetry(reminderDeliveries?.get(target.targetId), now)
      return {
        ...email, resend: null, latestId: null, automatic,
        ...(retry ? { retry } : {}), ...(!email.sent && !reminderDeliveries ? { retryUnknown: true } : {}),
      }
    }
    if (!all.some((attempt) => attempt.sent)) return { ...email, resend: null, latestId: null, ...marked }
    const lookup = (map, id) => (map.has(id) ? map.get(id) : undefined)
    const notApplicable = resendNotApplicable(target.kind, {
      proposal: lookup(proposals, target.targetId),
      appointment: lookup(appointments, target.targetId),
      newerVisit: [...(currentVisitIds ?? [])].some((id) => String(id) !== String(target.targetId)),
      now,
    })
    const reminderRetry = alternativeKinds.VISIT_REMINDER.includes(target.kind)
      ? pendingRetry(reminderDeliveries?.get(target.targetId), now) : null
    const wait = notApplicable ? ''
      : another ? reminderRefusal(proposalAttempts(emails, target.targetId), now)
        : reminderRetry ? `The visit reminder has the same details and ${retryText(reminderRetry)}.`
          : gapWait(all, now)
    return { ...email, resend: { ...target, applies: !notApplicable, reason: notApplicable || wait }, latestId: null, ...marked }
  })
}

// Who sent an email by hand, for its line: "Sent by Anelda" for another reminder, "Sent again by
// Anelda" for a resend; '' when it went out as usual.
export function sentByLabel(email) {
  if (!email?.resentBy) return ''
  const target = resendTargetOf(email)
  return manualReminderKinds.includes(target?.kind) ? `Sent by ${email.resentBy}` : `Sent again by ${email.resentBy}`
}

// The words of the button that sends an email again and of its question (email review, 10 Dec
// 2026): another proposal reminder is a new email, not the same one again.
export function resendWording(kind) {
  return manualReminderKinds.includes(kind)
    ? {
      action: 'Send another reminder',
      confirm: 'Send reminder',
      question: (to) => (to ? `Send another reminder to ${to} now?` : 'Send another reminder now?'),
      detail: 'It says we have not heard back and lists the offered days that have not started, with their buttons.',
    }
    : {
      action: 'Resend',
      confirm: 'Send again',
      question: (to) => (to ? `Send it again to ${to} now?` : 'Send it again now?'),
      detail: 'It goes out with the request and visit details as they are now, which may differ from the text above.',
    }
}

// How a proposal stands, with its Pill colour (a theme palette key, or neutral).
const proposalStatuses = {
  SENT: ['Waiting for the customer', 'info'],
  ACCEPTED: ['Accepted', 'success'],
  REJECTED: ['Declined', 'neutral'],
  COUNTER_PROPOSED: ['Customer asked for other days', 'warning'],
  CANCELLED: ['Withdrawn', 'neutral'],
}

// A visit: "Fri, Dec 11, 2026, 10:00 AM–12:00 PM" and how it stands. A moved visit is stored as a
// cancelled one, so an old visit without its cancellation email reads "Moved or cancelled".
function visitTopic(appointment, cancelEmailed) {
  if (!appointment) {
    return { title: 'Visit', subtitle: '', status: appointment === null ? 'Not found' : '', tone: 'neutral', live: false }
  }
  const day = formatLongCaliforniaDate(appointment.windowStartsAt)
  const subtitle = day
    ? `${day}, ${formatCaliforniaTime(appointment.windowStartsAt)}–${formatCaliforniaTime(appointment.windowEndsAt)}`
    : ''
  const live = appointment.isCurrent && (appointment.state === 'SCHEDULED' || appointment.state === 'OVERDUE')
  const [status, tone] = appointment.state === 'COMPLETED' ? ['Done', 'neutral']
    : live ? appointment.state === 'OVERDUE' ? ['Overdue', 'warning'] : ['Scheduled', 'success']
      : [cancelEmailed ? 'Cancelled' : 'Moved or cancelled', 'neutral']
  return { title: 'Visit', subtitle, status, tone, live }
}

// A proposal: "Offered Wed, Dec 2, 2026 or Thu, Dec 3, 2026" and how it stands.
function proposalTopic(proposal) {
  if (!proposal) {
    return { title: 'Proposal', subtitle: '', status: proposal === null ? 'Not found' : '', tone: 'neutral', live: false }
  }
  const days = [...new Set([...(proposal.optionStarts ?? [])].sort().map((start) => formatLongCaliforniaDate(start)).filter(Boolean))]
  const [status, tone] = proposalStatuses[proposal.status] ?? ['', 'neutral']
  return {
    title: 'Proposal',
    subtitle: days.length ? `Offered ${days.join(' or ')}` : '',
    status,
    tone,
    live: proposal.status === 'SENT',
  }
}

const idOf = (value) => (value === null || value === undefined || value === '' ? null : Number(value))

// What each email is about, for the Emails window (10 Dec 2026): its visit, else its proposal,
// else the request itself. topic: { key, kind: VISIT | PROPOSAL | REQUEST, title, subtitle,
// status, tone, live }; tone: the status Pill's colour; live: the current visit or the proposal
// still waiting. proposals and appointments as in
// withResendOptions (undefined: not read; null: gone).
export function withEmailTopics(emails, { proposals = new Map(), appointments = new Map() } = {}) {
  const cancelEmailed = new Set(emails.filter((email) => email.type === 'VISIT_CANCELLED').map((email) => idOf(email.appointmentId)))
  return emails.map((email) => {
    const appointmentId = idOf(email.appointmentId)
    const proposalId = idOf(email.proposalId)
    if (Number.isSafeInteger(appointmentId)) {
      return { ...email, topic: { key: `visit:${appointmentId}`, kind: 'VISIT',
        ...visitTopic(appointments.get(appointmentId), cancelEmailed.has(appointmentId)) } }
    }
    if (Number.isSafeInteger(proposalId)) {
      return { ...email, topic: { key: `proposal:${proposalId}`, kind: 'PROPOSAL', ...proposalTopic(proposals.get(proposalId)) } }
    }
    return { ...email, topic: { key: 'request', kind: 'REQUEST', title: 'About the request', subtitle: '', status: '', tone: 'neutral', live: false } }
  })
}

// The Emails window's list: the emails (newest first) grouped by what they are about. latest:
// the current visit and the waiting proposal (else the most recent of each) and the emails about
// the request; earlier: every other visit and proposal, folded. Notices to the coordinator stay
// out unless showNotices; notices counts them. Group: the topic and its emails.
export function groupEmailsByTopic(emails, { showNotices = false } = {}) {
  const groups = []
  for (const email of emails) {
    if (!showNotices && email.type === 'COORDINATOR_NOTICE') continue
    const topic = email.topic ?? { key: 'request', kind: 'REQUEST', title: 'About the request', subtitle: '', status: '', tone: 'neutral', live: false }
    let group = groups.find((entry) => entry.key === topic.key)
    if (!group) {
      group = { ...topic, emails: [] }
      groups.push(group)
    }
    group.emails.push(email)
  }
  const shown = new Set(['VISIT', 'PROPOSAL']
    .map((kind) => groups.find((group) => group.kind === kind && group.live) ?? groups.find((group) => group.kind === kind))
    .filter(Boolean)
    .map((group) => group.key))
  const isLatest = (group) => group.kind === 'REQUEST' || shown.has(group.key)
  return {
    latest: groups.filter(isLatest),
    earlier: groups.filter((group) => !isLatest(group)),
    notices: emails.filter((email) => email.type === 'COORDINATOR_NOTICE').length,
  }
}

// What the Emails window says instead of Resend, for an email that cannot go out again.
export function resendUnavailableNote(email) {
  if (email.resend) return email.resend.reason
  if (email.automatic && email.latestId == null && email.sent) {
    if (!email.alternative) return 'The system sends this one on its own. Nothing to do.'
    return `The system sends this one on its own. To send the visit details again, resend the ${alternativeNames[email.alternative.kind]}.`
  }
  if (email.type === 'COORDINATOR_NOTICE') return 'Notices to the coordinator are not sent again.'
  if (email.latestId != null) return 'This is an earlier send of this email.'
  if (email.retry) return `It has not gone out yet. It ${retryText(email.retry)}, so there is nothing to do.`
  if (!email.sent) return 'It did not go out, so there is nothing to send again.'
  return 'This email cannot be sent again from here.'
}

// The visit reminder of a scheduled visit, for its Calendar card (10 Dec 2026): sent (with
// its email), failed, not due yet, or none because the visit was booked after it would go
// out. date: the visit's day (YYYY-MM-DD); createdAt: when the visit was registered; emails:
// the request's emails with their resend options. A failed one says where it can go out again
// (finding H-17, 14 Dec 2026): Try again in the Emails window while it is in the failed list
// (failedEmails, from the system status; failedId then opens it there), or Send visit details
// again on the card (detailsCanGoOut), which has the same day and window; otherwise nowhere.
// One the system still tries on its own says when, and suggests no other email (finding 8, 30 Dec
// 2026): the customer would get the same details twice. Neither does one whose retry was not read.
export function visitReminderStatus({
  appointmentId, date, createdAt = null, emails = [], failedEmails = [], detailsCanGoOut = false, now = new Date(),
}) {
  const reminders = emails.filter((email) => email.type === 'REMINDER' && email.visit
    && String(email.appointmentId) === String(appointmentId))
  const sent = reminders.find((email) => email.sent)
  if (sent) {
    const latest = reminders[0]
    return {
      state: 'SENT',
      text: latest.resentBy && latest.sent
        ? `Emailed ${formatCaliforniaDateTime(latest.at)} (sent again by ${latest.resentBy})`
        : `Sent automatically ${formatCaliforniaDateTime(sent.at)}`,
      email: latest,
    }
  }
  if (reminders.length) {
    const reason = reminders[0].message || 'Microsoft 365 did not take it.'
    if (reminders[0].retry) return { state: 'RETRY', text: `Not sent yet: ${reason} It ${retryText(reminders[0].retry)}.` }
    const why = `Not sent: ${reason}`
    const retry = failedEmails.find((item) => item.kind === 'VISIT_REMINDER' && item.deliveryId != null
      && String(item.targetId) === String(appointmentId))
    if (retry) return { state: 'FAILED', text: `${why} Use Try again in View emails.`, failedId: retry.id }
    if (detailsCanGoOut && !reminders[0].retryUnknown) {
      return { state: 'FAILED', text: `${why} Send visit details again has the same day and arrival window.` }
    }
    return { state: 'FAILED', text: why }
  }
  const day = previousBusinessDay(date)
  const startsAt = day ? californiaInstant(day, visitReminderStartsAt) : null
  if (!startsAt) return { state: 'UNKNOWN', text: '' }
  if (createdAt && Date.parse(createdAt) >= startsAt.getTime()) {
    return { state: 'NONE', text: 'None: the visit was booked after it would go out, and the confirmation has the details.' }
  }
  const window = `${formatTime(visitReminderStartsAt)}–${formatTime(customerServiceEmailHours.endsAt)}`
  if (now.getTime() < startsAt.getTime()) {
    return { state: 'PENDING', text: `Goes out ${formatWeekdayDate(day)}, ${window}` }
  }
  const endsAt = californiaInstant(day, customerServiceEmailHours.endsAt)
  return endsAt && now.getTime() < endsAt.getTime()
    ? { state: 'PENDING', text: `Goes out today by ${formatTime(customerServiceEmailHours.endsAt)}` }
    : { state: 'NONE', text: `Not sent: it was due ${formatWeekdayDate(day)}, ${window}.` }
}

// The latest attempt of one email (newest-first list), e.g. the invitation of proposal 119:
// latestEmailOf(emails, 'PROPOSAL_INVITATION', 119). Null when it was never tried.
export function latestEmailOf(emails, kind, targetId) {
  return emails.find((email) => {
    const target = resendTargetOf(email)
    return target?.kind === kind && String(target.targetId) === String(targetId)
  }) ?? null
}

// What the Emails window opens on. focus: { emailId } of one email, from "Emails today" (14 Dec
// 2026: Open shows the email that went out, not the request); { failedId } of a failed one to try
// again (H-17); { kind, targetId } for the latest email about a visit or proposal; or null.
export function initialEmailChoice(focus) {
  if (!focus) return null
  if (focus.emailId != null) return { emailId: focus.emailId }
  if (focus.failedId) return { failedId: focus.failedId }
  return { target: focus }
}

// What a choice in the Emails window points at: { email } or { failed }, or null when it is not in
// the lists (then the window opens on its default). emails: the request's emails, newest first;
// failed: its emails that did not go out.
export function resolveEmailChoice(choice, emails, failed = []) {
  if (!choice) return null
  if (choice.target) {
    const email = latestEmailOf(emails, choice.target.kind, choice.target.targetId)
    return email ? { email } : null
  }
  if (choice.failedId) {
    const item = failed.find((entry) => entry.id === choice.failedId)
    return item ? { failed: item } : null
  }
  if (choice.emailId == null) return null
  const email = emails.find((entry) => String(entry.id) === String(choice.emailId))
  return email ? { email } : null
}

// The text of a sent email as the Emails window shows it (10 Dec 2026). Its links are the
// customer's own buttons (accept a day, none of these days work): shown as a label, never as
// a link someone on the team could open and answer with in the customer's name.
export function emailPreviewText(text) {
  return String(text ?? '').replace(/https?:\/\/\S+/g, '[button in the email]')
}

// The emails about a waiting proposal, oldest first, for its panel (email review, 10 Dec 2026):
// the invitation and every reminder, as { id, name, at, sent, by, message }. by: "Automatic",
// "Sent by Anelda", "Sent again by Anelda" or '' (the invitation as it was sent).
export function proposalEmailTimeline(emails, proposalId) {
  return emails.filter(isProposalEmailOf(proposalId)).reverse().map((email) => ({
    id: email.id,
    name: email.type === 'REMINDER' ? 'Reminder' : 'Invitation',
    at: email.at,
    sent: email.sent,
    message: email.message,
    by: sentByLabel(email) || (email.type === 'REMINDER' ? 'Automatic' : ''),
  }))
}

// "Send another reminder" on a waiting proposal (decisions D1 and D2): offered once the automatic
// reminder is done (reminderSentAt: it went out, or failed for good) and its invitation went out,
// while some offered day has not started. reason: why it waits ("already got … today"), '' when
// it can go out now. Before the automatic one it is not offered: that one comes first.
export function anotherReminderState({ proposal, emails, allStarted = false, now = new Date() }) {
  if (!proposal || proposal.status !== 'SENT' || proposal.invitation || !proposal.reminderSentAt || allStarted) {
    return { offered: false, reason: '' }
  }
  return { offered: true, reason: reminderRefusal(proposalAttempts(emails, proposal.id), now) }
}

// What happens next with a waiting proposal, under its emails, so the coordinator knows whether
// the system still sends something or it is up to her. followUp: proposalFollowUp's answer;
// anotherReminder: anotherReminderState's. '' when a warning above already says it.
export function proposalNextStep({ followUp, anotherReminder, allStarted = false }) {
  if (followUp.invitation || allStarted) return ''
  if (!anotherReminder.offered) return followUp.reminder.severity === 'warning' ? '' : followUp.reminder.text
  return followUp.builderCallDue || followUp.builderContacted
    ? 'Nothing more goes out to the customer on its own. Send another reminder or call them.'
    : 'Nothing more goes out to the customer on its own. If there is still no answer at 48 hours, you get an email to call the Builder.'
}

// The email that carries a visit's details and can go out again: its confirmation, or the visit
// moved email of a moved visit (the most recent one). For "Send visit details again" on its
// Calendar card; null when neither went out.
export function visitDetailsEmail(emails, appointmentId) {
  return ['CUSTOMER_CONFIRMATION', 'VISIT_MOVED']
    .map((kind) => latestEmailOf(emails, kind, appointmentId))
    .filter((email) => email?.resend)
    .sort((left, right) => Date.parse(right.at) - Date.parse(left.at))[0] ?? null
}
