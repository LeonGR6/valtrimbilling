import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatCaliforniaTime, formatLongCaliforniaDate, formatLongCaliforniaDateTime,
} from '../src/features/customer-service/utils/dates.js'
import { emailHistoryText, toEmailHistory, toFailedReminders, toSentToday } from '../src/features/customer-service/utils/automationHealth.js'
import {
  alternativeButtonLabel,
  emailPreviewText,
  groupEmailsByTopic,
  initialEmailChoice,
  latestEmailOf,
  resendAvailableAt,
  resendNotApplicable,
  resendRefusal,
  resendTargetOf,
  resendUnavailableNote,
  visitReminderStatus,
  anotherReminderState,
  proposalEmailTimeline,
  proposalNextStep,
  reminderRefusal,
  resendWording,
  resolveEmailChoice,
  sentByLabel,
  visitDetailsEmail,
  withEmailTopics,
  withResendOptions,
} from '../src/features/customer-service/utils/customerServiceEmailResend.js'
import { previousBusinessDay } from '../src/features/customer-service/utils/customerServiceScheduling.js'

// Resend of an email that already went out (10 Dec 2026, docs/customer-service-notificaciones-plan.md).

const row = (id, type, fields = {}) => ({
  id, communication_type: type, status: 'SENT', occurred_at: '2026-12-10T16:00:00Z', error_message: null,
  created_by: null, appointment_id: null, recipient: 'customer@example.com', kind: null, proposal_id: null,
  resent_by: null, ...fields,
})

test('each email to the customer is named by its kind and its proposal or visit; coordinator notices are not', () => {
  const [invitation, proposalReminder, visitReminder, confirmation, moved, notice, orphan] = toEmailHistory([
    row(1, 'APPOINTMENT_PROPOSAL', { proposal_id: '119' }),
    row(2, 'REMINDER', { proposal_id: '119' }),
    row(3, 'REMINDER', { kind: 'VISIT', appointment_id: 864 }),
    row(4, 'CUSTOMER_CONFIRMATION', { appointment_id: 864 }),
    row(5, 'VISIT_MOVED', { appointment_id: 865 }),
    row(6, 'COORDINATOR_NOTICE', { appointment_id: 864 }),
    row(7, 'CUSTOMER_CONFIRMATION'),
  ])
  assert.deepEqual(resendTargetOf(invitation), { kind: 'PROPOSAL_INVITATION', targetId: 119 })
  assert.deepEqual(resendTargetOf(proposalReminder), { kind: 'PROPOSAL_REMINDER', targetId: 119 })
  assert.deepEqual(resendTargetOf(visitReminder), { kind: 'VISIT_REMINDER', targetId: 864 })
  assert.deepEqual(resendTargetOf(confirmation), { kind: 'CUSTOMER_CONFIRMATION', targetId: 864 })
  assert.deepEqual(resendTargetOf(moved), { kind: 'VISIT_MOVED', targetId: 865 })
  assert.equal(resendTargetOf(notice), null)
  assert.equal(resendTargetOf(orphan), null)
})

test('an email goes out again only after one went out, and 10 minutes after the last', () => {
  const now = new Date('2026-12-10T16:13:00Z')
  assert.equal(resendRefusal([], now), 'Only an email that already went out can be sent again.')
  assert.equal(resendRefusal([{ sent: false, at: '2026-12-10T15:00:00Z' }], now),
    'Only an email that already went out can be sent again.')
  assert.equal(resendRefusal([{ sent: true, at: '2026-12-10T16:10:00Z' }], now),
    'It went out 3 min ago. Wait 7 min to send it again.')
  assert.equal(resendRefusal([{ sent: true, at: '2026-12-10T16:12:40Z' }], now),
    'It went out less than a minute ago. Wait 10 min to send it again.')
  assert.equal(resendRefusal([{ sent: true, at: '2026-12-10T16:03:00Z' }, { sent: false, at: '2026-12-10T16:12:00Z' }], now), '')
})

test('an email that no longer applies is not offered again, as its sender decides', () => {
  const now = new Date('2026-12-10T16:00:00Z')
  const waiting = { status: 'SENT', optionStarts: ['2026-12-11T16:00:00Z'] }
  assert.equal(resendNotApplicable('PROPOSAL_INVITATION', { proposal: waiting, now }), '')
  assert.equal(resendNotApplicable('PROPOSAL_REMINDER', { proposal: { ...waiting, status: 'ACCEPTED' }, now }),
    'The proposal is no longer waiting for the customer.')
  assert.equal(resendNotApplicable('PROPOSAL_REMINDER', { proposal: { ...waiting, optionStarts: ['2026-12-10T15:00:00Z'] }, now }),
    'Every offered day has started.')
  const visit = { state: 'SCHEDULED', isCurrent: true, windowStartsAt: '2026-12-11T16:00:00Z', windowEndsAt: '2026-12-11T17:00:00Z' }
  assert.equal(resendNotApplicable('VISIT_REMINDER', { appointment: visit, now }), '')
  assert.equal(resendNotApplicable('CUSTOMER_CONFIRMATION', { appointment: { ...visit, isCurrent: false }, now }),
    'The visit was moved or cancelled.')
  assert.equal(resendNotApplicable('VISIT_REMINDER', { appointment: { ...visit, windowStartsAt: '2026-12-10T15:30:00Z' }, now }),
    'The visit already started.')
  assert.equal(resendNotApplicable('CUSTOMER_CONFIRMATION', { appointment: { ...visit, windowEndsAt: '2026-12-10T15:59:00Z' }, now }),
    "The visit's arrival window already ended.")
  assert.equal(resendNotApplicable('VISIT_CANCELLED', { appointment: visit, now }), 'The visit is no longer cancelled.')
  assert.equal(resendNotApplicable('VISIT_CANCELLED', { appointment: { ...visit, state: 'CANCELLED' }, now }), '')
  // A newer visit would be removed from the customer's calendar by the cancelled email (H-01).
  assert.equal(resendNotApplicable('VISIT_CANCELLED', { appointment: { ...visit, state: 'CANCELLED' }, newerVisit: true, now }),
    'The request has a newer visit, so this cancellation no longer applies.')
  assert.equal(resendNotApplicable('CUSTOMER_CONFIRMATION', { appointment: visit, newerVisit: true, now }), '')
  assert.equal(resendNotApplicable('VISIT_MOVED', { appointment: null, now }), 'The visit was not found.')
  // Not read: the server decides.
  assert.equal(resendNotApplicable('VISIT_MOVED', { now }), '')
})

test('only the latest attempt of each email sent when someone acts gets Resend; the reminders are automatic', () => {
  const emails = toEmailHistory([
    row(6, 'REMINDER', { kind: 'VISIT', appointment_id: 864, occurred_at: '2026-12-10T23:06:00Z' }),
    row(5, 'CUSTOMER_CONFIRMATION', { appointment_id: 864, occurred_at: '2026-12-10T23:05:00Z', resent_by: 'Anelda' }),
    row(4, 'COORDINATOR_NOTICE', { appointment_id: 864, occurred_at: '2026-12-10T23:01:00Z' }),
    row(3, 'CUSTOMER_CONFIRMATION', { appointment_id: 864, occurred_at: '2026-12-10T23:00:00Z' }),
    row(2, 'VISIT_MOVED', { appointment_id: 864, status: 'FAILED', error_message: 'Mailbox full.' }),
    row(1, 'APPOINTMENT_PROPOSAL', { proposal_id: '119', occurred_at: '2026-12-09T16:00:00Z' }),
  ])
  const visit = { state: 'SCHEDULED', isCurrent: true, windowStartsAt: '2026-12-11T16:00:00Z', windowEndsAt: '2026-12-11T17:00:00Z' }
  const listed = withResendOptions(emails, {
    proposals: new Map([[119, { status: 'ACCEPTED', optionStarts: [] }]]),
    appointments: new Map([[864, visit]]),
    now: new Date('2026-12-10T23:08:00Z'),
  })
  assert.deepEqual(listed.map((email) => email.resend), [
    // The visit reminder goes out on its own: shown as sent automatically, no Resend.
    null,
    {
      kind: 'CUSTOMER_CONFIRMATION', targetId: 864, applies: true,
      reason: 'It went out less than 10 minutes ago. It can go out again Thu, Dec 10, 3:15 PM.',
    },
    null,
    null,
    // Never went out: it is tried again from "Did not go out".
    null,
    { kind: 'PROPOSAL_INVITATION', targetId: 119, applies: false, reason: 'The proposal is no longer waiting for the customer.' },
  ])
  assert.equal(listed[0].automatic, true)
  assert.deepEqual(listed.map((email) => email.latestId), [null, null, null, 5, null, null])
  assert.equal(latestEmailOf(listed, 'CUSTOMER_CONFIRMATION', '864').id, 5)
  assert.equal(latestEmailOf(listed, 'VISIT_REMINDER', 864).id, 6)
  assert.equal(latestEmailOf(listed, 'PROPOSAL_REMINDER', 119), null)
  assert.equal(resendAvailableAt([{ sent: true, at: '2026-12-10T23:05:00Z' }]).toISOString(), '2026-12-10T23:15:00.000Z')
  assert.equal(resendAvailableAt([{ sent: false, at: '2026-12-10T23:05:00Z' }]), null)

  // The visit reminder points to the confirmation, which carries the same details and can go out again.
  assert.deepEqual(listed[0].alternative, { kind: 'CUSTOMER_CONFIRMATION', targetId: 864 })
  assert.equal(alternativeButtonLabel(listed[0]), 'Open the confirmation')
  // Why each one cannot go out again.
  assert.deepEqual([listed[0], listed[2], listed[3], listed[4], listed[5]].map(resendUnavailableNote), [
    'The system sends this one on its own. To send the visit details again, resend the confirmation.',
    'Notices to the coordinator are not sent again.',
    'This is an earlier send of this email.',
    'It did not go out, so there is nothing to send again.',
    'The proposal is no longer waiting for the customer.',
  ])
  const later = withResendOptions(emails, { appointments: new Map([[864, visit]]), now: new Date('2026-12-10T23:20:00Z') })
  assert.equal(later[1].resend.reason, '')
})

test('a cancelled email is not offered again once the request has a newer visit (H-01)', () => {
  const emails = toEmailHistory([row(1, 'VISIT_CANCELLED', { appointment_id: 864, occurred_at: '2026-12-10T16:00:00Z' })])
  const cancelled = { state: 'CANCELLED', isCurrent: false, windowStartsAt: '2026-12-11T16:00:00Z', windowEndsAt: '2026-12-11T17:00:00Z' }
  const offer = (currentVisitIds) => withResendOptions(emails, {
    appointments: new Map([[864, cancelled]]), currentVisitIds, now: new Date('2026-12-10T18:00:00Z'),
  })[0].resend
  assert.deepEqual(offer([865]), {
    kind: 'VISIT_CANCELLED', targetId: 864, applies: false,
    reason: 'The request has a newer visit, so this cancellation no longer applies.',
  })
  assert.equal(offer([]).applies, true)
  // Not read: the server decides when Resend is pressed.
  assert.equal(offer(null).applies, true)
})

test('the Emails list says to whom each one went and who sent it again', () => {
  const [again, failedAgain, automatic] = toEmailHistory([
    row(3, 'REMINDER', { kind: 'VISIT', appointment_id: 864, occurred_at: '2026-12-11T00:02:00Z', resent_by: 'Anelda' }),
    row(2, 'REMINDER', {
      kind: 'VISIT', appointment_id: 864, occurred_at: '2026-12-10T23:50:00Z', resent_by: 'Anelda', status: 'FAILED',
      recipient: null, error_message: 'Microsoft 365 is busy and did not take the email.',
    }),
    row(1, 'REMINDER', { kind: 'VISIT', appointment_id: 864, occurred_at: '2026-12-10T23:00:00Z' }),
  ])
  assert.equal(emailHistoryText(again), 'Visit reminder · sent again by Anelda Thu, Dec 10, 4:02 PM to customer@example.com')
  assert.equal(emailHistoryText(failedAgain),
    'Visit reminder · sending again failed by Anelda Thu, Dec 10, 3:50 PM. Microsoft 365 is busy and did not take the email.')
  assert.equal(emailHistoryText(automatic), 'Visit reminder · sent Thu, Dec 10, 3:00 PM to customer@example.com')
})

test('the visit card says when its reminder goes out, that it went out, or why there is none', () => {
  // Monday's visit is reminded on Friday at 3:00 PM.
  assert.equal(previousBusinessDay('2026-12-14'), '2026-12-11')
  const visit = { appointmentId: 864, date: '2026-12-14', createdAt: '2026-12-09T18:00:00Z' }
  assert.deepEqual(visitReminderStatus({ ...visit, now: new Date('2026-12-10T20:00:00Z') }),
    { state: 'PENDING', text: 'Goes out Fri, Dec 11, 3:00 PM–6:00 PM' })
  assert.deepEqual(visitReminderStatus({ ...visit, now: new Date('2026-12-11T23:20:00Z') }),
    { state: 'PENDING', text: 'Goes out today by 6:00 PM' })
  assert.deepEqual(visitReminderStatus({ ...visit, now: new Date('2026-12-12T03:00:00Z') }),
    { state: 'NONE', text: 'Not sent: it was due Fri, Dec 11, 3:00 PM–6:00 PM.' })
  // Booked once it was going out: the confirmation had the details.
  assert.equal(visitReminderStatus({ ...visit, createdAt: '2026-12-11T23:00:00Z', now: new Date('2026-12-11T23:30:00Z') }).state, 'NONE')

  const emails = toEmailHistory([
    row(9, 'REMINDER', { kind: 'VISIT', appointment_id: 864, occurred_at: '2026-12-12T00:10:00Z', resent_by: 'Anelda' }),
    row(8, 'REMINDER', { kind: 'VISIT', appointment_id: 864, occurred_at: '2026-12-11T23:00:00Z' }),
    row(7, 'REMINDER', { kind: 'VISIT', appointment_id: 700, occurred_at: '2026-12-11T23:00:00Z' }),
  ])
  const sent = visitReminderStatus({ ...visit, emails, now: new Date('2026-12-12T01:00:00Z') })
  assert.equal(sent.state, 'SENT')
  assert.equal(sent.text, 'Emailed Fri, Dec 11, 4:10 PM (sent again by Anelda)')
  assert.equal(sent.email.id, 9)
  // The usual case: the system sent it on its own.
  const automatic = visitReminderStatus({
    ...visit, now: new Date('2026-12-12T01:00:00Z'),
    emails: toEmailHistory([row(7, 'REMINDER', { kind: 'VISIT', appointment_id: 864, occurred_at: '2026-12-11T23:00:00Z' })]),
  })
  assert.equal(automatic.text, 'Sent automatically Fri, Dec 11, 3:00 PM')

  const failed = visitReminderStatus({
    ...visit, now: new Date('2026-12-12T03:00:00Z'),
    emails: toEmailHistory([row(8, 'REMINDER', { kind: 'VISIT', appointment_id: 864, status: 'FAILED', error_message: 'Mailbox full.' })]),
  })
  // Nowhere to send it again: it says only why (finding H-17).
  assert.deepEqual(failed, { state: 'FAILED', text: 'Not sent: Mailbox full.' })
})

test('a failed visit reminder says where it can go out again, never a dead end (H-17)', () => {
  const visit = { appointmentId: 864, date: '2026-12-14', now: new Date('2026-12-12T03:00:00Z') }
  const emails = toEmailHistory([row(8, 'REMINDER', {
    kind: 'VISIT', appointment_id: 864, status: 'FAILED', error_message: 'Mailbox full.',
  })])
  const [retry, otherVisit] = toFailedReminders([
    { id: 41, kind: 'VISIT_REMINDER', target_id: 864, request_id: 1, failed_at: '2026-12-12T00:00:00Z', last_error: 'Mailbox full.' },
    { id: 42, kind: 'VISIT_REMINDER', target_id: 700, request_id: 1, failed_at: '2026-12-01T00:00:00Z', last_error: 'Mailbox full.' },
  ])
  // In the failed list: Try again in the Emails window, which opens on it.
  assert.deepEqual(visitReminderStatus({ ...visit, emails, failedEmails: [otherVisit, retry] }), {
    state: 'FAILED', text: 'Not sent: Mailbox full. Use Try again in View emails.', failedId: 'reminder-41',
  })
  // Not there (another visit's reminder does not count): the card's Send visit details again.
  assert.deepEqual(visitReminderStatus({ ...visit, emails, failedEmails: [otherVisit], detailsCanGoOut: true }), {
    state: 'FAILED', text: 'Not sent: Mailbox full. Send visit details again has the same day and arrival window.',
  })
})

// Finding 8 (30 Dec 2026): the reminder failed at 3:00 PM and is tried again at 3:15 PM. The card
// used to suggest the confirmation meanwhile, so the customer got the same details twice.
test('while a visit reminder waits for its retry, the screen says when and sends nothing else', () => {
  const visit = { appointmentId: 864, date: '2026-12-14', detailsCanGoOut: true }
  const appointments = new Map([[864, {
    state: 'SCHEDULED', isCurrent: true, windowStartsAt: '2026-12-14T16:00:00Z', windowEndsAt: '2026-12-14T18:00:00Z',
  }]])
  const busy = 'Microsoft 365 is busy and did not take the email.'
  const history = toEmailHistory([
    row(9, 'REMINDER', { kind: 'VISIT', appointment_id: 864, occurred_at: '2026-12-11T23:00:00Z', status: 'FAILED', error_message: busy }),
    row(8, 'CUSTOMER_CONFIRMATION', { appointment_id: 864, occurred_at: '2026-12-09T18:00:00Z' }),
  ])
  const read = (delivery, time) => {
    const now = new Date(time)
    const emails = withResendOptions(history, {
      appointments, now, reminderDeliveries: delivery && new Map(delivery.status ? [[864, delivery]] : []),
    })
    return { reminder: emails[0], confirmation: emails[1], status: visitReminderStatus({ ...visit, emails, now }) }
  }
  const retry = { status: 'RETRY', retryAt: '2026-12-11T23:15:00Z', claimedUntil: null }

  const waiting = read(retry, '2026-12-11T23:05:00Z')
  assert.deepEqual(waiting.status, { state: 'RETRY', text: `Not sent yet: ${busy} It is tried again Fri, Dec 11, 3:15 PM.` })
  // Send visit details again is disabled with this reason; the Emails window only sends to another email.
  assert.equal(waiting.confirmation.resend.applies, true)
  assert.equal(waiting.confirmation.resend.reason, 'The visit reminder has the same details and is tried again Fri, Dec 11, 3:15 PM.')
  assert.equal(resendUnavailableNote(waiting.reminder), 'It has not gone out yet. It is tried again Fri, Dec 11, 3:15 PM, so there is nothing to do.')
  assert.equal(waiting.reminder.alternative, undefined)

  const sending = read({ status: 'CLAIMED', retryAt: null, claimedUntil: '2026-12-11T23:25:00Z' }, '2026-12-11T23:15:30Z')
  assert.equal(sending.status.text, `Not sent yet: ${busy} It is being sent now.`)
  assert.equal(sending.confirmation.resend.reason, 'The visit reminder has the same details and is being sent now.')

  // The runs are 15 minutes apart, so it may go out a little late; after that nobody waits for it.
  assert.equal(read(retry, '2026-12-11T23:34:00Z').status.state, 'RETRY')
  for (const over of [read(retry, '2026-12-11T23:36:00Z'), read({}, '2026-12-11T23:36:00Z')]) {
    assert.equal(over.status.text, `Not sent: ${busy} Send visit details again has the same day and arrival window.`)
    assert.equal(over.confirmation.resend.reason, '')
    assert.deepEqual(over.reminder.alternative, { kind: 'CUSTOMER_CONFIRMATION', targetId: 864 })
  }

  // Its retry could not be read: nothing is suggested, and the button stays for who needs it.
  const unknown = read(null, '2026-12-11T23:05:00Z')
  assert.equal(unknown.status.text, `Not sent: ${busy}`)
  assert.equal(unknown.confirmation.resend.reason, '')
  assert.equal(unknown.reminder.alternative, undefined)
})

test('the retry of one visit does not hold the emails of another', () => {
  const now = new Date('2026-12-11T23:05:00Z')
  const visit = { state: 'SCHEDULED', isCurrent: true, windowStartsAt: '2026-12-14T16:00:00Z', windowEndsAt: '2026-12-14T18:00:00Z' }
  const [confirmation] = withResendOptions(toEmailHistory([row(8, 'CUSTOMER_CONFIRMATION', { appointment_id: 700, occurred_at: '2026-12-09T18:00:00Z' })]), {
    appointments: new Map([[700, visit]]), now,
    reminderDeliveries: new Map([[864, { status: 'RETRY', retryAt: '2026-12-11T23:15:00Z', claimedUntil: null }]]),
  })
  assert.equal(confirmation.resend.reason, '')
})

test('the Emails window shows the customer buttons as a label, never as a link to open', () => {
  const text = 'Confirm this day with the button above.\n'
    + 'Accept this day: https://valtrim.example/customer-service/respond?token=abc.DEF-1&choice=option-1\n'
    + 'None of these days work: https://valtrim.example/customer-service/respond?token=abc.DEF-1&choice=none'
  assert.equal(emailPreviewText(text), 'Confirm this day with the button above.\n'
    + 'Accept this day: [button in the email]\nNone of these days work: [button in the email]')
  assert.equal(emailPreviewText(null), '')
})

test('the Emails window groups the emails by visit and proposal, the current ones first and notices hidden', () => {
  const emails = toEmailHistory([
    row(9, 'REMINDER', { kind: 'VISIT', appointment_id: 326, occurred_at: '2026-12-04T23:00:00Z' }),
    row(8, 'COORDINATOR_NOTICE', { proposal_id: '120', occurred_at: '2026-12-02T16:00:00Z' }),
    row(7, 'VISIT_MOVED', { appointment_id: 326, occurred_at: '2026-12-02T15:00:00Z' }),
    row(6, 'CUSTOMER_CONFIRMATION', { appointment_id: 300, occurred_at: '2026-12-01T18:00:00Z' }),
    row(5, 'APPOINTMENT_PROPOSAL', { proposal_id: '120', occurred_at: '2026-12-01T17:00:00Z' }),
    row(4, 'VISIT_CANCELLED', { appointment_id: 290, occurred_at: '2026-11-30T17:00:00Z' }),
    row(3, 'APPOINTMENT_PROPOSAL', { proposal_id: '110', occurred_at: '2026-11-28T17:00:00Z' }),
  ])
  const listed = withEmailTopics(emails, {
    appointments: new Map([
      // Fri, Dec 11, 2026, 10:00 AM–12:00 PM in California.
      [326, { state: 'SCHEDULED', isCurrent: true, windowStartsAt: '2026-12-11T18:00:00Z', windowEndsAt: '2026-12-11T20:00:00Z' }],
      [300, { state: 'CANCELLED', isCurrent: false, windowStartsAt: '2026-12-08T18:00:00Z', windowEndsAt: '2026-12-08T20:00:00Z' }],
      [290, { state: 'CANCELLED', isCurrent: false, windowStartsAt: '2026-12-03T18:00:00Z', windowEndsAt: '2026-12-03T20:00:00Z' }],
    ]),
    proposals: new Map([
      [120, { status: 'ACCEPTED', optionStarts: ['2026-12-08T18:00:00Z'] }],
      [110, { status: 'REJECTED', optionStarts: ['2026-12-01T16:00:00Z', '2026-11-30T16:00:00Z'] }],
    ]),
  })
  const { latest, earlier, notices } = groupEmailsByTopic(listed)
  assert.deepEqual(latest.map(({ title, subtitle, status, tone, emails: list }) => [title, subtitle, status, tone, list.map((email) => email.id)]), [
    ['Visit', 'Fri, Dec 11, 2026, 10:00 AM–12:00 PM', 'Scheduled', 'success', [9, 7]],
    ['Proposal', 'Offered Tue, Dec 8, 2026', 'Accepted', 'success', [5]],
  ])
  assert.deepEqual(earlier.map(({ subtitle, status, tone }) => [subtitle, status, tone]), [
    ['Tue, Dec 8, 2026, 10:00 AM–12:00 PM', 'Moved or cancelled', 'neutral'],
    ['Thu, Dec 3, 2026, 10:00 AM–12:00 PM', 'Cancelled', 'neutral'],
    ['Offered Mon, Nov 30, 2026 or Tue, Dec 1, 2026', 'Declined', 'neutral'],
  ])
  assert.equal(notices, 1)
  const withNotices = groupEmailsByTopic(listed, { showNotices: true })
  assert.deepEqual(withNotices.latest[1].emails.map((email) => email.id), [8, 5])

  // The proposal still waiting stays on top even when a newer one has no answer yet to show.
  const waiting = withEmailTopics(emails, { proposals: new Map([[110, { status: 'SENT', optionStarts: [] }]]) })
  assert.deepEqual(groupEmailsByTopic(waiting).latest.map((group) => [group.title, group.status, group.tone]), [
    ['Visit', '', 'neutral'],
    ['Proposal', 'Waiting for the customer', 'info'],
  ])
  // An email about neither a visit nor a proposal stays on top as well.
  const [orphan] = withEmailTopics(toEmailHistory([row(1, 'CUSTOMER_CONFIRMATION')]))
  assert.deepEqual(groupEmailsByTopic([orphan]).latest.map((group) => group.title), ['About the request'])
})

test('the Emails list names each email in short, with its weekday, date and time; its whole name and what it is show once chosen', () => {
  const [invitation, reminder, notice] = toEmailHistory([
    row(3, 'APPOINTMENT_PROPOSAL', { proposal_id: '119', occurred_at: '2026-12-07T14:22:00Z' }),
    row(2, 'REMINDER', { kind: 'VISIT', appointment_id: 864 }),
    row(1, 'COORDINATOR_NOTICE', { kind: 'BUILDER_CALL', proposal_id: '119' }),
  ])
  assert.deepEqual([invitation, reminder, notice].map((email) => [email.shortLabel, email.label]), [
    ['Invitation', 'Proposal invitation'],
    ['Visit reminder', 'Visit reminder'],
    ['Call the Builder', 'Call-the-Builder notice to the coordinator'],
  ])
  assert.match(invitation.about, /^The proposal to the customer: the days offered/)
  assert.match(notice.about, /^To the coordinator who sent the proposal: 48 hours passed/)
  const [failed] = toFailedReminders([{ id: 4, kind: 'CUSTOMER_CONFIRMATION', request_id: 1, failed_at: '2026-12-07T14:22:00Z' }])
  assert.deepEqual([failed.shortLabel, failed.label], ['Confirmation', 'Confirmation to the customer'])
  // Monday, 6:22 AM in California: two emails of one day read apart by their time.
  assert.equal(formatLongCaliforniaDate(invitation.at), 'Mon, Dec 7, 2026')
  assert.equal(formatCaliforniaTime(invitation.at), '6:22 AM')
  assert.equal(formatLongCaliforniaDateTime(invitation.at), 'Mon, Dec 7, 2026, 6:22 AM')
  assert.equal(formatLongCaliforniaDate(null), '')
  assert.equal(formatCaliforniaTime(null), '')
})

test('another proposal reminder can go out once a day, counting the invitation and every reminder (D1, D2)', () => {
  // 8:00 AM on Thu, Dec 10 in California.
  const reminderAt = '2026-12-10T16:00:00Z'
  assert.equal(reminderRefusal([{ sent: true, at: reminderAt, name: 'Proposal reminder' }], new Date('2026-12-10T22:00:00Z')),
    'The customer already got the proposal reminder today at 8:00 AM. Another reminder can go out tomorrow.')
  // The California day: 11:30 PM on Dec 10 is still that day, though it is Dec 11 in UTC.
  assert.match(reminderRefusal([{ sent: true, at: reminderAt }], new Date('2026-12-11T07:30:00Z')), /an email about this proposal today/)
  assert.equal(reminderRefusal([{ sent: true, at: reminderAt }], new Date('2026-12-11T08:00:00Z')), '')
  // An invitation sent again today counts too; a failed attempt does not.
  assert.match(reminderRefusal([{ sent: true, at: '2026-12-10T18:30:00Z', name: 'Invitation' }], new Date('2026-12-10T20:00:00Z')),
    /^The customer already got the invitation today at 10:30 AM/)
  assert.equal(reminderRefusal([{ sent: false, at: reminderAt }], new Date('2026-12-10T20:00:00Z')), '')

  const emails = toEmailHistory([
    row(2, 'REMINDER', { proposal_id: '119', occurred_at: reminderAt }),
    row(1, 'APPOINTMENT_PROPOSAL', { proposal_id: '119', occurred_at: '2026-12-09T16:00:00Z' }),
  ])
  const waiting = { status: 'SENT', optionStarts: ['2026-12-14T16:00:00Z'] }
  const today = withResendOptions(emails, { proposals: new Map([[119, waiting]]), now: new Date('2026-12-10T18:00:00Z') })
  assert.deepEqual(today[0].resend, {
    kind: 'PROPOSAL_REMINDER', targetId: 119, applies: true,
    reason: 'The customer already got the proposal reminder today at 8:00 AM. Another reminder can go out tomorrow.',
  })
  assert.equal(today[0].automatic, true)
  assert.equal(today[0].alternative, undefined)
  assert.equal(resendUnavailableNote(today[0]), today[0].resend.reason)
  const tomorrow = withResendOptions(emails, { proposals: new Map([[119, waiting]]), now: new Date('2026-12-11T17:00:00Z') })
  assert.equal(tomorrow[0].resend.reason, '')
  // The customer answered: nothing more to remind.
  const answered = withResendOptions(emails, {
    proposals: new Map([[119, { status: 'ACCEPTED', optionStarts: [] }]]),
    now: new Date('2026-12-11T17:00:00Z'),
  })
  assert.equal(resendUnavailableNote(answered[0]), 'The proposal is no longer waiting for the customer.')
  assert.equal(alternativeButtonLabel(answered[0]), '')
})

test('a reminder sent by a person is "Sent by", a resend is "Sent again by", and each button says what it does', () => {
  const [reminder, confirmation, automatic] = toEmailHistory([
    row(3, 'REMINDER', { proposal_id: '119', resent_by: 'Anelda' }),
    row(2, 'CUSTOMER_CONFIRMATION', { appointment_id: 864, resent_by: 'Anelda' }),
    row(1, 'REMINDER', { proposal_id: '119' }),
  ])
  assert.deepEqual([reminder, confirmation, automatic].map(sentByLabel), ['Sent by Anelda', 'Sent again by Anelda', ''])
  const another = resendWording('PROPOSAL_REMINDER')
  assert.deepEqual([another.action, another.confirm, another.question('a@example.com')],
    ['Send another reminder', 'Send reminder', 'Send another reminder to a@example.com now?'])
  const again = resendWording('CUSTOMER_CONFIRMATION')
  assert.deepEqual([again.action, again.confirm, again.question('')], ['Resend', 'Send again', 'Send it again now?'])
})

test('the waiting proposal lists its emails in order, says what comes next and when another reminder can go out', () => {
  const emails = withResendOptions(toEmailHistory([
    row(4, 'COORDINATOR_NOTICE', { kind: 'BUILDER_CALL', proposal_id: '119', occurred_at: '2026-12-11T16:00:00Z' }),
    row(3, 'REMINDER', { proposal_id: '119', occurred_at: '2026-12-10T17:00:00Z', resent_by: 'Anelda' }),
    row(2, 'REMINDER', { proposal_id: '119', occurred_at: '2026-12-09T17:15:00Z' }),
    row(1, 'APPOINTMENT_PROPOSAL', { proposal_id: '119', occurred_at: '2026-12-08T17:10:00Z' }),
    row(0, 'APPOINTMENT_PROPOSAL', { proposal_id: '118', occurred_at: '2026-12-01T17:10:00Z' }),
  ]))
  assert.deepEqual(proposalEmailTimeline(emails, 119).map(({ id, name, by }) => [id, name, by]), [
    [1, 'Invitation', ''],
    [2, 'Reminder', 'Automatic'],
    [3, 'Reminder', 'Sent by Anelda'],
  ])

  const proposal = { id: 119, status: 'SENT', reminderSentAt: '2026-12-09T17:15:00Z', invitation: null }
  // Before the automatic reminder: not offered, and the next step is that reminder.
  assert.deepEqual(anotherReminderState({ proposal: { ...proposal, reminderSentAt: null }, emails }), { offered: false, reason: '' })
  const waitingFollowUp = { invitation: null, reminder: { severity: 'info', text: 'If there is no answer, a reminder is emailed Wed, Dec 9, 9:15 AM.' } }
  assert.equal(proposalNextStep({ followUp: waitingFollowUp, anotherReminder: { offered: false } }),
    'If there is no answer, a reminder is emailed Wed, Dec 9, 9:15 AM.')
  // Anelda sent one today at 9:00 AM: offered, but it waits until tomorrow.
  assert.deepEqual(anotherReminderState({ proposal, emails, now: new Date('2026-12-10T20:00:00Z') }), {
    offered: true,
    reason: 'The customer already got the proposal reminder today at 9:00 AM. Another reminder can go out tomorrow.',
  })
  assert.equal(anotherReminderState({ proposal, emails, now: new Date('2026-12-11T17:00:00Z') }).reason, '')
  assert.equal(anotherReminderState({ proposal, emails, allStarted: true }).offered, false)
  assert.equal(anotherReminderState({ proposal: { ...proposal, status: 'ACCEPTED' }, emails }).offered, false)

  const after = { invitation: null, reminder: { severity: 'info', text: '' } }
  assert.equal(proposalNextStep({ followUp: after, anotherReminder: { offered: true } }),
    'Nothing more goes out to the customer on its own. If there is still no answer at 48 hours, you get an email to call the Builder.')
  assert.equal(proposalNextStep({ followUp: { ...after, builderCallDue: true }, anotherReminder: { offered: true } }),
    'Nothing more goes out to the customer on its own. Send another reminder or call them.')
  // A warning above already says it.
  assert.equal(proposalNextStep({ followUp: { ...after, invitation: { severity: 'warning' } }, anotherReminder: { offered: false } }), '')
  assert.equal(proposalNextStep({ followUp: after, anotherReminder: { offered: true }, allStarted: true }), '')
})

test('"Send visit details again" sends the visit\'s confirmation, or its visit moved email when it was moved', () => {
  const visit = { state: 'SCHEDULED', isCurrent: true, windowStartsAt: '2026-12-11T18:00:00Z', windowEndsAt: '2026-12-11T20:00:00Z' }
  const listed = withResendOptions(toEmailHistory([
    row(3, 'REMINDER', { kind: 'VISIT', appointment_id: 865, occurred_at: '2026-12-10T23:00:00Z' }),
    row(2, 'VISIT_MOVED', { appointment_id: 865, occurred_at: '2026-12-09T18:00:00Z' }),
    row(1, 'CUSTOMER_CONFIRMATION', { appointment_id: 864, occurred_at: '2026-12-08T18:00:00Z' }),
  ]), { appointments: new Map([[865, visit], [864, { ...visit, isCurrent: false, state: 'CANCELLED' }]]), now: new Date('2026-12-10T23:30:00Z') })
  const moved = visitDetailsEmail(listed, 865)
  assert.deepEqual([moved.id, moved.resend.kind, moved.resend.applies], [2, 'VISIT_MOVED', true])
  // The old visit's confirmation no longer applies; there is nothing to send for a visit without one.
  assert.equal(visitDetailsEmail(listed, 864).resend.applies, false)
  assert.equal(visitDetailsEmail(listed, 900), null)
})

// 14 Dec 2026: Open in "Emails today" shows the Emails window on the email that went out (its
// subject and text as sent), not the request. Example: CS-2023's confirmation, sent again by
// Victor at 11:45 AM California time.
test('Open in Emails today opens the Emails window on the email that went out', () => {
  const rows = [
    row(82, 'CUSTOMER_CONFIRMATION', { appointment_id: 864, occurred_at: '2026-12-14T19:45:35Z', created_by: 'u-7',
      resent_by: 'Victor', subject: 'Your service visit is confirmed', body: 'See you Tuesday.' }),
    row(81, 'REMINDER', { kind: 'VISIT', appointment_id: 864, occurred_at: '2026-12-14T17:00:00Z' }),
    row(80, 'CUSTOMER_CONFIRMATION', { appointment_id: 864, occurred_at: '2026-12-12T18:00:00Z' }),
  ]
  const [line] = toSentToday([rows[0]])
  assert.equal(line.by, 'Sent again by Victor')
  const choice = initialEmailChoice({ emailId: line.id })
  assert.deepEqual(choice, { emailId: 82 })
  const emails = toEmailHistory(rows)
  // It wins over an email that did not go out, which the window opens on otherwise.
  const failed = [{ id: 'failed-3', label: 'Visit reminder' }]
  const opened = resolveEmailChoice(choice, emails, failed).email
  assert.deepEqual([opened.id, opened.subject, opened.text], [82, 'Your service visit is confirmed', 'See you Tuesday.'])
  assert.equal(resolveEmailChoice({ emailId: '80' }, emails).email.id, 80)
  // Not among the request's loaded emails: the window opens on its default.
  assert.equal(resolveEmailChoice({ emailId: 999 }, emails, failed), null)
})

test('the other ways to open the Emails window choose as before', () => {
  const emails = toEmailHistory([
    row(5, 'CUSTOMER_CONFIRMATION', { appointment_id: 864, occurred_at: '2026-12-10T23:05:00Z' }),
    row(3, 'CUSTOMER_CONFIRMATION', { appointment_id: 864, occurred_at: '2026-12-10T23:00:00Z' }),
  ])
  const failed = [{ id: 'failed-1', label: 'Visit reminder' }]
  assert.equal(initialEmailChoice(null), null)
  assert.equal(resolveEmailChoice(null, emails, failed), null)
  assert.deepEqual(initialEmailChoice({ failedId: 'failed-1' }), { failedId: 'failed-1' })
  assert.equal(resolveEmailChoice(initialEmailChoice({ failedId: 'failed-1' }), emails, failed).failed.id, 'failed-1')
  // A visit or proposal opens on its latest email.
  const target = { kind: 'CUSTOMER_CONFIRMATION', targetId: 864 }
  assert.deepEqual(initialEmailChoice(target), { target })
  assert.equal(resolveEmailChoice({ target }, emails, failed).email.id, 5)
  assert.equal(resolveEmailChoice({ emailId: 3 }, emails, failed).email.id, 3)
})
