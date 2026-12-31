import assert from 'node:assert/strict'
import test from 'node:test'
import { failedEmailDays } from '../src/features/customer-service/utils/automationHealth.js'
import {
  failedEmailsHeading,
  formStatusText,
  readyToProposeNotice,
  planningLockedText,
} from '../src/features/customer-service/utils/requestFormStatus.js'

test('the status beside the buttons counts the fields to review once Save was tried', () => {
  assert.deepEqual(
    formStatusText({ showValidationSummary: true, errorCount: 1, isValid: false, canSaveIncomplete: false }),
    { color: 'error.main', text: '1 field needs attention.' },
  )
  assert.deepEqual(
    formStatusText({ showValidationSummary: true, errorCount: 3, isValid: false, canSaveIncomplete: true }),
    { color: 'error.main', text: '3 fields need attention.' },
  )
})

test('a valid form says whether it saves for review or as it is', () => {
  assert.deepEqual(
    formStatusText({ showValidationSummary: true, errorCount: 0, isValid: true, canSaveIncomplete: false }),
    { color: 'success.main', text: 'Ready to save.' },
  )
  assert.deepEqual(
    formStatusText({ showValidationSummary: false, errorCount: 0, isValid: true, canSaveIncomplete: true }),
    { color: 'success.main', text: 'Ready to save for review; remaining planning can be completed later.' },
  )
})

test('before Save is tried, errors are not counted', () => {
  assert.deepEqual(
    formStatusText({ showValidationSummary: false, errorCount: 2, isValid: false, canSaveIncomplete: false }),
    { color: 'text.secondary', text: 'Select Save to check the information entered.' },
  )
})

test('the failed emails heading says one or how many', () => {
  assert.equal(
    failedEmailsHeading(1),
    `An automatic email of this request failed in the last ${failedEmailDays} days. Fix the cause and resend it, or tell the person by phone.`,
  )
  assert.match(failedEmailsHeading(2), /^2 automatic emails of this request failed/)
})

test('View request says what happened to a Ready to propose request (9 Dec 2026)', () => {
  const ready = (latestProposal = null) => ({
    id: 1, requestNumber: 'CS-4390', workflowStage: 'READY_TO_PROPOSE', ...(latestProposal && { latestProposal }),
  })
  // Never proposed: the review line and "No appointment has been proposed".
  assert.deepEqual(readyToProposeNotice(ready()), { showsReview: true, neverProposed: true, answer: null })

  // The customer picked another day on the proposal page: their answer, not the review line.
  const picked = readyToProposeNotice(ready({
    status: 'COUNTER_PROPOSED', counterDates: ['2026-12-04'], counterDayPart: 'MORNING', customerNote: '',
    alternatives: [{ date: '2026-12-04', windowStart: '08:00', workStart: '08:00', technicianIds: [7] }],
  }))
  assert.equal(picked.showsReview, false)
  assert.equal(picked.neverProposed, false)
  assert.equal(picked.answer.title, 'The customer picked another day')
  assert.match(picked.answer.detail, /Dec 4/)

  // They asked for other dates.
  const asked = readyToProposeNotice(ready({
    status: 'COUNTER_PROPOSED', counterDates: ['2026-12-10', '2026-12-11'], counterDayPart: 'MORNING', customerNote: 'After 9',
  }))
  assert.equal(asked.showsReview, false)
  assert.equal(asked.answer.title, 'The customer asked for other dates')
  assert.equal(asked.answer.note, 'After 9')

  // The coordinator cancelled the proposal: the review line, the reason, and no "never proposed".
  const cancelled = readyToProposeNotice(ready({ status: 'CANCELLED', cancelReason: 'Wrong address' }))
  assert.equal(cancelled.showsReview, true)
  assert.equal(cancelled.neverProposed, false)
  assert.equal(cancelled.answer.title, 'The last proposal was cancelled')
  assert.equal(cancelled.answer.detail, 'Wrong address')
})

test('a locked request says how to move its visit only while Move visit is offered (16 Dec 2026)', () => {
  const now = new Date('2026-12-16T18:00:00Z')
  const confirmed = {
    workflowStage: 'CONFIRMED', appointment: { state: 'SCHEDULED' },
    customerWindow: { date: '2026-12-18', start: '08:00', end: '10:00' },
  }
  const move = /To change its day or technician, open the visit in Calendar and select Move visit\.$/
  const text = (request, options = {}) => planningLockedText(request, { readOnly: true, completed: false, now, ...options })
  assert.match(text(confirmed), move)
  assert.match(text(confirmed, { readOnly: false }), /Only Priority and Internal notes can be edited\. To change its day/)
  // No visit to move: a sent proposal, a finished window and a completed visit.
  for (const request of [
    { workflowStage: 'AWAITING_CUSTOMER' },
    { ...confirmed, customerWindow: { ...confirmed.customerWindow, date: '2026-12-15' } },
    { ...confirmed, workflowStage: 'COMPLETED', appointment: { state: 'COMPLETED' } },
  ]) {
    assert.match(text(request), /locked to preserve the planning\.$/)
    assert.doesNotMatch(text(request), /not implemented/)
  }
  assert.match(text({ workflowStage: 'COMPLETED' }, { readOnly: false, completed: true }), /Only Internal notes can be edited\.$/)
})
