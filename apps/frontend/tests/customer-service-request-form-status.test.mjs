import assert from 'node:assert/strict'
import test from 'node:test'
import { failedEmailDays } from '../src/features/customer-service/utils/automationHealth.js'
import {
  failedEmailsHeading,
  formStatusText,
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
