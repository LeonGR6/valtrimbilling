import { failedEmailDays } from './automationHealth.js'
import { canChangeVisit } from './customerServiceVisitChanges.js'
import { latestProposalAnswer } from './proposalAnswers.js'
import { isCustomerAnswered } from './requestInbox.js'

// Texts of the frame of the request window (M9 block 6, 8 Dec 2026).

// The line beside the buttons: what Save would do with the form as it is.
export function formStatusText({ showValidationSummary, errorCount, isValid, canSaveIncomplete }) {
  if (showValidationSummary && errorCount > 0) {
    return {
      color: 'error.main',
      text: `${errorCount} ${errorCount === 1 ? 'field needs' : 'fields need'} attention.`,
    }
  }
  if (isValid) {
    return {
      color: 'success.main',
      text: canSaveIncomplete ? 'Ready to save for review; remaining planning can be completed later.' : 'Ready to save.',
    }
  }
  return { color: 'text.secondary', text: 'Select Save to check the information entered.' }
}

export function failedEmailsHeading(count) {
  return `${count === 1 ? 'An automatic email' : `${count} automatic emails`} of this request failed in the last ${failedEmailDays} days. Fix the cause and resend it, or tell the person by phone.`
}

// Why the data of a request with a proposal or a visit is locked, and how to change the visit: only
// while the Calendar offers Move visit for it (16 Dec 2026).
export function planningLockedText(request, { readOnly, completed, now = new Date() }) {
  return [
    'This request already has a proposal or confirmed appointment. Its property, customer, work items, duration, crew '
      + 'and source are locked to preserve the planning.',
    readOnly ? null : completed ? 'Only Internal notes can be edited.' : 'Only Priority and Internal notes can be edited.',
    canChangeVisit(request, now) ? 'To change its day or technician, open the visit in Calendar and select Move visit.' : null,
  ].filter(Boolean).join(' ')
}

// What View request says about a Ready to propose request (9 Dec 2026). A customer who
// answered shows their answer, as in Proposal Workspace, in place of the review line; a
// cancelled proposal shows under it; "No appointment has been proposed" only when none was sent.
export function readyToProposeNotice(request) {
  return {
    showsReview: !isCustomerAnswered(request),
    neverProposed: !request?.latestProposal,
    answer: latestProposalAnswer(request, 'READY_TO_PROPOSE'),
  }
}
