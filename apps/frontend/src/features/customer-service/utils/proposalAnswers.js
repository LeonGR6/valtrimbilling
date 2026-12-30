// Proposals waiting for the customer and the answers a coordinator records (block B,
// step B6). Until the customer page exists (step B5) the customer answers by replying to
// the invitation or by phone, and the coordinator records it here.
import { formatCaliforniaDateTime, formatWeekdayDate, getCustomerServiceClock } from './dates.js'
import { customerServiceEmailTime, customerServiceReminderAfterHours, customerServiceWindows } from './customerServiceScheduling.js'

export const counterDayParts = [
  { value: 'MORNING', label: 'Morning' },
  { value: 'MIDDAY', label: 'Midday' },
  { value: 'AFTERNOON', label: 'Afternoon' },
]

export const counterNoteLimit = 1000

const minutesOf = (time) => {
  const [hours, minutes] = String(time ?? '').split(':').map(Number)
  return hours * 60 + minutes
}

// Whole hours since the proposal was sent; 24 and 48 hours drive the follow-ups (B7).
export function hoursSinceSent(proposal, now = new Date()) {
  const sent = Date.parse(proposal?.sentAt ?? '')
  return Number.isFinite(sent) ? Math.max(0, Math.floor((now.getTime() - sent) / 3_600_000)) : null
}

// Follow-ups (block B, step B7; decided 18-19 Nov 2026, calendar hours with weekends).
// The reminder delay comes from service_scheduling_settings (M3, 7 Dec 2026), loaded
// with the schedule: customerServiceReminderAfterHours.
export const builderCallAfterHours = 48

// What the coordinator sees about a waiting proposal's reminder and Builder call.
// reminder.severity: 'info' (scheduled or sent) or 'warning' (failed or not emailed); unknown
// when the emails could not be read, which says nothing about whether they went out.
// options: the held days ({ date, windowStart } in California); the server sends no
// reminder once every day has started, so none is promised then.
export function proposalFollowUp(proposal, now = new Date(), options = []) {
  const hours = hoursSinceSent(proposal, now)
  const sentAt = Date.parse(proposal?.sentAt ?? '')
  // The reminder delay (24 hours today) after sending, moved to 8:00 AM when that falls
  // outside 8 AM–6 PM.
  const dueAt = Number.isFinite(sentAt)
    ? customerServiceEmailTime(new Date(sentAt + customerServiceReminderAfterHours * 3_600_000))
    : null
  const attempt = proposal?.reminder
  let reminder
  if (proposal?.emailsUnknown) {
    reminder = { severity: 'warning', unknown: true, text: 'The status of the automatic emails could not be loaded.' }
  } else if (attempt?.status === 'SENT') {
    reminder = { severity: 'info', text: `Reminder emailed ${formatCaliforniaDateTime(attempt.at)}.` }
  } else if (attempt?.status === 'FAILED' && attempt.retryAt) {
    // A passing error is tried again on its own (plan v2 step 1.3).
    reminder = {
      severity: 'info',
      text: `The reminder email failed: ${attempt.message || 'Microsoft 365 did not take it.'} It is tried again ${formatCaliforniaDateTime(attempt.retryAt)}.`,
    }
  } else if (attempt?.status === 'FAILED') {
    reminder = { severity: 'warning', text: `The reminder email failed: ${attempt.message || 'Microsoft 365 did not take it.'}` }
  } else if (proposal?.reminderSentAt) {
    // Since the email review (10 Dec 2026) the coordinator can send another reminder instead.
    reminder = { severity: 'warning', text: 'The automatic reminder was not emailed. Send another reminder or call the customer.' }
  } else if (dueAt && options.length && options.every((option) => {
    const due = getCustomerServiceClock(dueAt)
    return option.date < due.date || (option.date === due.date && minutesOf(option.windowStart) <= due.minutesSinceMidnight)
  })) {
    reminder = { severity: 'info', text: 'No reminder is emailed: every offered day starts before it would go out.' }
  } else if (dueAt && now.getTime() < dueAt.getTime()) {
    reminder = {
      severity: 'info',
      text: `If there is no answer, a reminder is emailed ${formatCaliforniaDateTime(dueAt.toISOString())}.`,
    }
  } else {
    reminder = { severity: 'info', text: 'The reminder is due and goes out within 15 minutes.' }
  }
  // An invitation that did not go out yet (plan v2 step 1.4) comes first: the customer does
  // not know about the days until it does.
  const pending = proposal?.invitation
  const invitation = !pending ? null : pending.status === 'RETRY'
    ? {
      severity: 'warning',
      text: `The invitation has not gone out yet: ${pending.message || 'Microsoft 365 did not take it.'} It is tried again ${
        formatCaliforniaDateTime(pending.retryAt)}, and the days stay held.`,
    }
    : { severity: 'info', text: 'The invitation is being sent. If the sending stopped, it is tried again on its own within 25 minutes.' }
  return {
    hours,
    invitation,
    reminder,
    builderCallDue: hours !== null && hours >= builderCallAfterHours && !proposal?.builderContactedAt,
    builderContacted: proposal?.builderContactedAt
      ? `Builder contacted ${formatCaliforniaDateTime(proposal.builderContactedAt)}.`
      : '',
    builderContact: proposal?.builderContact ?? null,
    builderContactUnknown: Boolean(proposal?.builderContactUnknown),
  }
}

export function sentAgoLabel(proposal, now = new Date()) {
  const hours = hoursSinceSent(proposal, now)
  if (hours === null) return ''
  return hours < 1 ? 'Sent less than an hour ago' : `Sent ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
}

// The held days of a waiting proposal. A day whose window has started can no longer be
// accepted (the server refuses it too); when every day has, the coordinator sends a new
// proposal (decision 6 of 19 Nov 2026: it is never cancelled automatically).
export function proposalOptionsStatus(request, now = new Date()) {
  const clock = getCustomerServiceClock(now)
  const options = [...(request?.proposalHolds ?? [])]
    .sort((left, right) => left.optionNumber - right.optionNumber)
    .map((hold) => ({
      ...hold,
      started: hold.date < clock.date || (hold.date === clock.date && minutesOf(hold.windowStart) <= clock.minutesSinceMidnight),
    }))
  return { options, allStarted: options.length > 0 && options.every((option) => option.started) }
}

export function counterProposalLabel(proposal) {
  const dates = (proposal?.counterDates ?? []).map(formatWeekdayDate).join(', ')
  const part = counterDayParts.find((entry) => entry.value === proposal?.counterDayPart)?.label.toLowerCase()
  return part ? `${dates} · ${part}` : dates
}

// A counter-proposal the coordinator has not acted on yet. A visit registered after it
// handles it, even if that visit is cancelled later (finding H-03, 14 Dec 2026).
export const isOpenCounterProposal = (proposal) => proposal?.status === 'COUNTER_PROPOSED' && !proposal.answerHandledAt

// Somebody took the picked day while the proposal that was never sent waited (D7).
export const pickedDayTaken = (request) => Boolean(request?.latestProposal?.nextNotSent)
  && Boolean(customerChosenSlot(request)) && !request.proposalHolds?.length

// Why an answer waits again after the coordinator had sent another proposal (D7, 23 Dec 2026).
function nextProposalNotSent(request) {
  if (!request.latestProposal.nextNotSent) return ''
  if (!customerChosenSlot(request)) return 'The next proposal could not be sent, so this answer waits for you again.'
  return pickedDayTaken(request)
    ? 'The next proposal could not be sent, and this day was taken in the meantime. Plan another one.'
    : 'The next proposal could not be sent, so this day is held again.'
}

// The customer's last answer while the request is planned again: their dates after a
// counter-proposal, a rejection while it needs contact, or a cancelled proposal.
export function latestProposalAnswer(request, stage) {
  const proposal = request?.latestProposal
  if (!proposal) return null
  if (isOpenCounterProposal(proposal) && stage === 'READY_TO_PROPOSE') {
    return {
      severity: 'success',
      color: 'answered',
      // A day chosen on the proposal page reads as such (Customer answered, 1 Dec 2026).
      title: customerChosenSlot(request) ? 'The customer picked another day' : 'The customer asked for other dates',
      detail: counterProposalLabel(proposal),
      note: proposal.customerNote,
      warning: nextProposalNotSent(request),
    }
  }
  if (proposal.status === 'REJECTED' && stage === 'NEEDS_CONTACT') {
    return {
      severity: 'warning',
      title: 'The customer declined the proposal',
      detail: 'Call them to agree on a new plan, then send another proposal or register the day they accept.',
      note: proposal.customerNote,
    }
  }
  if (proposal.status === 'CANCELLED' && stage === 'READY_TO_PROPOSE') {
    return { severity: 'info', title: 'The last proposal was cancelled', detail: proposal.cancelReason, note: '' }
  }
  return null
}

// The part of the day the customer page records for a picked window (same rule as the
// server's dayPartForWindow).
export const dayPartOf = (windowStart) => (windowStart < '10:00' ? 'MORNING' : windowStart < '12:00' ? 'MIDDAY' : 'AFTERNOON')

// The other day the customer picked on the proposal page (step B5), as a slot the planner
// can use: the request is back in Ready to propose for the coordinator to approve it.
export function customerChosenSlot(request) {
  const proposal = request?.latestProposal
  if (!isOpenCounterProposal(proposal) || proposal.counterDates?.length !== 1) return null
  const chosen = (proposal.alternatives ?? []).find((alternative) => alternative.date === proposal.counterDates[0]
    && dayPartOf(alternative.windowStart) === proposal.counterDayPart)
  if (!chosen) return null
  return {
    technicianIds: chosen.technicianIds.map(String), date: chosen.date, windowStart: chosen.windowStart,
    internalStart: chosen.workStart,
  }
}

// The customer's answer in one line under the request number, in place of a second label
// (Customer answered, 1 Dec 2026): "Picked Fri, Dec 4 · 8:00 AM–10:00 AM · Hilario Najera", or
// "Asked for Tue, Dec 1, Wed, Dec 2 · morning". Empty when the customer has not answered.
export function customerAnswerLine(request, technicians = []) {
  const proposal = request?.latestProposal
  if (!isOpenCounterProposal(proposal)) return ''
  const slot = customerChosenSlot(request)
  if (!slot) return `Asked for ${counterProposalLabel(proposal) || 'other dates'}`
  const window = customerServiceWindows.find((option) => option.start === slot.windowStart)
  const names = slot.technicianIds
    .map((id) => technicians.find((person) => String(person.id) === String(id))?.name)
    .filter(Boolean)
  return [`Picked ${formatWeekdayDate(slot.date)}`, window?.label ?? slot.windowStart, names.join(', ')].filter(Boolean).join(' · ')
}

// The best time to call that the customer typed on the proposal page, from the note the
// server writes ("… Best time to call: after 5 PM. Phone: …").
export function bestTimeToCall(note) {
  return /Best time to call: (.+?)\.(?: Phone: |$)/u.exec(note ?? '')?.[1] ?? ''
}

// The label the request list shows only when the coordinator must act on a proposal
// (decided 23 Nov 2026): the offered days passed, the Builder call is due, the customer
// picked another day to approve, or the customer asked for a call.
export function proposalListFlag(request, stage, now = new Date()) {
  const proposal = request?.latestProposal
  if (!proposal) return null
  if (stage === 'AWAITING_CUSTOMER' && proposal.status === 'SENT') {
    if (proposalOptionsStatus(request, now).allStarted) return { label: 'Days passed', color: 'error' }
    return proposalFollowUp(proposal, now).builderCallDue ? { label: 'Call the Builder', color: 'warning' } : null
  }
  if (stage === 'NEEDS_CONTACT' && proposal.status === 'REJECTED') {
    const bestTime = bestTimeToCall(proposal.customerNote)
    return { label: bestTime ? `Call the customer · ${bestTime}` : 'Call the customer', color: 'warning' }
  }
  return null
}

// dates: up to three YYYY-MM-DD values, blanks ignored.
export function counterProposalProblems({ dates = [], note = '' }, today = getCustomerServiceClock().date) {
  const filled = dates.filter(Boolean)
  const problems = []
  if (!filled.length) problems.push('Enter at least one date the customer can do.')
  else if (new Set(filled).size !== filled.length) problems.push('Enter different dates.')
  else if (filled.some((date) => date < today)) problems.push('Use dates from today on.')
  if (String(note).trim().length > counterNoteLimit) problems.push(`Keep the note to ${counterNoteLimit} characters.`)
  return problems
}

// Bodies for the Edge Function; it checks the proposal and the dates again.
export function buildProposalAcceptance({ proposalId, optionId, confirmationEmail = null }) {
  return {
    action: 'accept', proposalId: Number(proposalId), optionId: Number(optionId),
    ...(confirmationEmail ? { confirmationEmail } : {}),
  }
}

export function buildProposalDecline({ proposalId, counter = false, dates = [], dayPart = '', note = '' }) {
  const counterDates = counter ? [...new Set(dates.filter(Boolean))].sort() : []
  return {
    action: 'decline',
    proposalId: Number(proposalId),
    counterDates,
    dayPart: counter && dayPart ? dayPart : null,
    note: String(note).trim() || null,
  }
}

// What the coordinator reads after recording a decline or cancelling.
export function declineNotice(requestNumber, counter) {
  return counter
    ? {
      severity: 'success',
      message: `${requestNumber} is back in Ready to propose with the customer's dates. The held days were released.`,
    }
    : {
      severity: 'success',
      message: `${requestNumber} moved to Needs contact and its held days were released. Call the customer to agree on a new plan.`,
    }
}

export function cancelNotice(requestNumber) {
  return {
    severity: 'success',
    message: `${requestNumber} is back in Ready to propose. The proposal was cancelled and its days released.`,
  }
}

export function builderContactedNotice(requestNumber) {
  return { severity: 'success', message: `The Builder call about ${requestNumber} was recorded.` }
}
