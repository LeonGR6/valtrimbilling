import { canRetryEmailImport, emailImportProblemTitle, filesNotSaved, formatEmailImportDate } from './emailImportProblems.js'
import { emailInboxImportReceipt } from '../services/customerServiceEmailInboxRepository.js'
import { requestLocationLabel } from './requestInbox.js'

export const emailInboxStates = {
  REQUIRES_ACTION: { label: 'Import issue', color: 'warning' },
  PROCESSING: { label: 'Processing', color: 'info' },
  REGISTERED: { label: 'Registered', color: 'success' },
  // Finding H-10 (14 Dec 2026).
  DISMISSED: { label: 'Not a request', color: 'neutral' },
}

const emails = (count) => `${count} Outlook ${count === 1 ? 'email' : 'emails'}`

// Requests shows the Outlook emails only while they need someone (3 Dec 2026): emails to match
// or with an import issue, and emails still being imported. Registered ones are listed in History.
export function emailInboxAttention(counts) {
  if (!counts || (!counts.requiresAction && !counts.processing)) return null
  if (!counts.requiresAction) {
    return { severity: 'info', title: `${emails(counts.processing)} ${counts.processing === 1 ? 'is' : 'are'} being imported`,
      detail: `${counts.processing === 1 ? 'Its request appears' : 'Their requests appear'} in the list when ready.` }
  }
  return { severity: 'warning', title: `${emails(counts.requiresAction)} ${counts.requiresAction === 1 ? 'needs' : 'need'} review`,
    detail: [
      counts.unmatched ? `${counts.unmatched} to match` : null,
      counts.importIssues ? `${counts.importIssues} with an import issue` : null,
      counts.processing ? `${counts.processing} being imported` : null,
    ].filter(Boolean).join(' · ') }
}

export function emailInboxItemState(item) {
  if (item.state === 'REQUIRES_ACTION' && item.sourceKind === 'FOLDER_MESSAGE') return item.reasonCode === 'LINKED_REQUEST_REMOVED'
    ? { label: 'Request link missing', color: 'warning' } : { label: 'Unmatched email', color: 'info' }
  // An old reply or forward the system linked to its conversation's request (1 Dec 2026).
  if (item.state === 'REGISTERED' && item.reasonCode === 'SAME_CONVERSATION') return { label: 'Linked automatically', color: 'success' }
  return emailInboxStates[item.state]
}

// How a registered email got its request, for the Imported emails list in History.
export function importedEmailLinkLabel(item) {
  if (item.state === 'DISMISSED') return `Not a request${item.dismissedBy ? `: marked by ${item.dismissedBy}` : ''}`
  if (item.reasonCode === 'SAME_CONVERSATION') return 'Linked automatically: same conversation'
  if (item.reasonCode === 'CONFIRMED_EXISTING_REQUEST') return 'Matched to an existing request'
  return ''
}

export function emailInboxReason(item) {
  if (item.state === 'DISMISSED') {
    return `Marked as not a request${item.dismissedBy ? ` by ${item.dismissedBy}` : ''}${
      item.dismissedAt ? ` on ${formatEmailImportDate(item.dismissedAt)}` : ''}. It is listed in History, under Imported emails.`
  }
  if (item.state === 'REGISTERED' && item.reasonCode === 'SAME_CONVERSATION') {
    return `Linked automatically: it is part of the same email conversation as ${item.requestFolio || 'its request'}.`
  }
  if (item.state === 'REGISTERED') return item.reasonCode === 'CONFIRMED_EXISTING_REQUEST'
    ? 'This email has a confirmed link to an existing request.' : 'This email has a registered request.'
  if (item.state === 'PROCESSING') return item.nextAttemptAt
    ? 'Another processing attempt is scheduled. The status will update automatically.'
    : 'The request is being prepared. The status will update automatically.'
  if (item.reasonCode === 'NO_IMPORT') return 'This email has no confirmed request link. If its original or forwarded copy already created a request, match it to that request to clear this review.'
  if (item.reasonCode === 'LINKED_REQUEST_REMOVED') return `Request${item.previousRequestFolio ? ` ${item.previousRequestFolio}` : ''} is no longer available. Review the email before matching it again.`
  if (item.reasonCode === 'ANALYSIS_INCOMPLETE') return 'Required details could not be completed. Review the email, then retry the analysis or complete the details.'
  if (item.reasonCode === 'SOURCE_STORAGE_FAILED') return 'The files of this email could not be saved after several tries. Retry to save them, or complete the details with its PDF.'
  if (item.reasonCode === 'RECOVERY_PDF_PENDING') return 'The request exists, but its PDF recovery is incomplete.'
  return emailImportProblemTitle(item.reasonCode)
}

export function canRetryInboxItem(item, now = Date.now()) {
  return item?.sourceKind === 'IMPORT' && item.state === 'REQUIRES_ACTION'
    && canRetryEmailImport(emailInboxImportReceipt(item))
    && (!item.nextAttemptAt || Date.parse(item.nextAttemptAt) <= now)
}

// What can be done with an email in review: the buttons of the list, so nobody has to open its
// details to find them (finding 33, 23 Dec 2026), and of the details.
export function emailInboxActions(item, now = Date.now()) {
  if (item?.state !== 'REQUIRES_ACTION') return []
  return [
    canRetryInboxItem(item, now) && { kind: 'RETRY', label: filesNotSaved(item) ? 'Retry' : 'Retry analysis', primary: true },
    item.sourceKind === 'IMPORT' && { kind: 'RECOVER',
      label: item.reasonCode === 'RECOVERY_PDF_PENDING' ? 'Complete PDF recovery' : 'Complete details' },
    item.sourceKind === 'FOLDER_MESSAGE' && { kind: 'CONFIRM', label: 'Match existing request', primary: true },
    // Finding H-10 (14 Dec 2026): a thank-you reply or an out-of-office leaves review.
    { kind: 'DISMISS', label: 'Not a request' },
  ].filter(Boolean)
}

export const isSameInboxEmail = (left, right) => Boolean(left && right)
  && left.id === right.id && left.sourceKind === right.sourceKind

// Where the details of an email open: under it in the list (15 Dec 2026), because below the whole
// list they were off the screen. They go after the list only when the email is no longer in it, for
// example once it is registered. A reload keeps the list while details are open, so the page does
// not jump to the top; changing the tab or the page closes them first.
export function emailInboxLayout({ items, loading, selected, detailLoading, detailError }, clicked) {
  const opened = selected ?? (detailLoading || detailError ? clicked : null)
  const inList = items.some((item) => isSameInboxEmail(item, opened))
  return { opened, inList, listLoading: loading && !opened }
}

// How Match existing request lists a request, and the text it is searched by. The place is the
// community and the address, or the lot (15 Dec 2026): it read a field saved requests do not
// have, so searching by address found nothing.
export function emailInboxRequestLabel(request) {
  return [request.requestNumber, request.contactName, requestLocationLabel(request)].filter(Boolean).join(' · ')
}

export function emailInboxRequestStage(stage) {
  return ({ NEEDS_REVIEW: 'Awaiting human review', READY_TO_PROPOSE: 'Ready to propose',
    AWAITING_CUSTOMER: 'Awaiting customer response', NEEDS_CONTACT: 'Customer contact needed',
    CONFIRMED: 'Appointment confirmed', WORKING: 'Service in progress', COMPLETED: 'Service completed', CLOSED: 'Request closed' })[stage]
    ?? 'Check the request status'
}
