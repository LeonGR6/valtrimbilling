import {
  newRequestPrototypeSchema,
  requestToPrototypeFormValues,
} from './newRequestPrototype.js'
import { formatPhoneNumber } from '../../../utils/phoneNumbers.js'
import { getCustomerServiceClock } from './dates.js'
import { proposalStartDate } from './customerServiceScheduling.js'
import { isOpenCounterProposal } from './proposalAnswers.js'

export const requestViewStages = {
  REQUESTS: ['NEEDS_REVIEW', 'READY_TO_PROPOSE'],
  PROPOSALS: ['READY_TO_PROPOSE', 'AWAITING_CUSTOMER', 'NEEDS_CONTACT'],
  CALENDAR: ['CONFIRMED', 'WORKING', 'COMPLETED'],
  // Completed requests to look up after the visit (decided 25 Nov 2026), and requests
  // closed without one (Reschedule block, decision D2).
  HISTORY: ['COMPLETED', 'CLOSED'],
}

export const defaultProposalStage = 'READY_TO_PROPOSE'

export const customerServiceViewPaths = {
  REQUESTS: '/customer-service',
  PROPOSALS: '/customer-service/proposals',
  CALENDAR: '/customer-service/calendar',
  HISTORY: '/customer-service/history',
}

export function customerServiceViewFromPath(pathname) {
  return Object.keys(customerServiceViewPaths)
    .find((view) => customerServiceViewPaths[view] === pathname.replace(/\/$/u, '')) ?? 'REQUESTS'
}

export function proposalWorkspacePath(requestId) {
  return `${customerServiceViewPaths.PROPOSALS}?request=${encodeURIComponent(requestId)}`
}

export const requestWorkflowStages = {
  NEEDS_REVIEW: {
    label: 'Needs review',
    color: 'warning',
    nextAction: 'Review request',
  },
  READY_TO_PROPOSE: {
    label: 'Ready to propose',
    color: 'info',
    nextAction: 'Open Proposal Workspace',
  },
  AWAITING_CUSTOMER: {
    label: 'Awaiting customer',
    color: 'secondary',
    nextAction: 'View proposal',
  },
  CONFIRMED: {
    label: 'Confirmed',
    color: 'success',
    nextAction: 'View confirmation',
  },
  NEEDS_CONTACT: {
    label: 'Needs contact',
    color: 'warning',
    nextAction: 'Contact customer',
  },
  // Not stored: a Ready to propose request the customer answered (see isCustomerAnswered).
  CUSTOMER_ANSWERED: {
    label: 'Customer answered',
    // Its own theme color (styles/theme.js), so it is not mistaken for New.
    color: 'answered',
    nextAction: 'Confirm the day',
  },
  OVERDUE: {
    label: 'Overdue',
    color: 'error',
    nextAction: 'Resolve overdue request',
  },
  // The visit window is under way: the server moves a Confirmed request here on its own and
  // to Completed when the window ends. Before 14 Dec 2026 it had no entry, so the request
  // window said "Needs review" and History → Imported emails showed "—". Green like Confirmed,
  // which the Calendar uses for it too.
  WORKING: {
    label: 'In progress',
    color: 'success',
    nextAction: 'View visit',
  },
  // Green, like Completed in the History table (3 Dec 2026).
  COMPLETED: {
    label: 'Completed',
    color: 'success',
    nextAction: 'View completed request',
  },
  // Closed without a visit: shown from closedAt, not stored as a stage.
  CLOSED: {
    label: 'Closed',
    color: 'neutral',
    nextAction: 'View closed request',
  },
}

export const inboxFilterOptions = [
  { value: 'all', label: 'All requests' },
  { value: 'NEEDS_REVIEW', label: 'Needs review' },
  { value: 'READY_TO_PROPOSE', label: 'Ready to propose' },
]

export const proposalFilterOptions = [
  { value: 'all', label: 'All proposals' },
  { value: 'READY_TO_PROPOSE', label: 'Ready to propose' },
  { value: 'AWAITING_CUSTOMER', label: 'Awaiting customer' },
  { value: 'CUSTOMER_ANSWERED', label: 'Customer answered' },
  { value: 'NEEDS_CONTACT', label: 'Needs contact' },
]

export const inboxSortOptions = [
  { value: 'ACTION_REQUIRED', label: 'Action required' },
  { value: 'DUE_DATE', label: 'Due date' },
  { value: 'NEWEST', label: 'Newest first' },
]

export const inboxPageSizeOptions = [10, 15, 20]
// History's two tables (completed or closed requests, and imported emails) also offer 5 per
// page and open with it (decided 14 Dec 2026). Requests and Proposal Workspace keep 10, 15 and 20.
export const historyPageSizeOptions = [5, ...inboxPageSizeOptions]

export function effectiveRequestWorkflowStage(request) {
  if (request?.closedAt) return 'CLOSED'
  return request?.workflowStage || 'NEEDS_REVIEW'
}

// The customer answered a proposal and it is Valtrim's turn (decided 1 Dec 2026): they picked
// another day on the proposal page, or asked for other dates by email or phone. The request
// stays Ready to propose in the database; Proposal Workspace lists it apart as Customer
// answered, and the default order puts it first, until a new proposal or a visit answers it.
// A visit that answered it and was cancelled later does not bring it back (H-03, 14 Dec 2026).
export function isCustomerAnswered(request) {
  return effectiveRequestWorkflowStage(request) === 'READY_TO_PROPOSE'
    && isOpenCounterProposal(request?.latestProposal)
}

// The Proposal Workspace list a request belongs to: its stage, or Customer answered.
export function proposalQueueOf(request) {
  return isCustomerAnswered(request) ? 'CUSTOMER_ANSWERED' : effectiveRequestWorkflowStage(request)
}

// Requests leaves out a Ready to propose request the customer answered: it waits in Proposal
// Workspace, like Awaiting customer and Needs contact, so each list shows one step of the
// process (decided 9 Dec 2026).
export function requestsForView(requests, view = 'REQUESTS') {
  const stages = requestViewStages[view] ?? []
  return requests.filter((request) => stages.includes(effectiveRequestWorkflowStage(request))
    && !(view === 'REQUESTS' && isCustomerAnswered(request)))
}

// The Proposal Workspace lists where the customer waits for Valtrim: confirm the day they
// picked or the dates they asked for, or call them (9 Dec 2026). Most urgent first.
export const waitingOnValtrimQueues = ['CUSTOMER_ANSWERED', 'NEEDS_CONTACT']

// The number beside the Proposal Workspace tab.
export function countWaitingOnValtrim(requests) {
  return requests.filter((request) => waitingOnValtrimQueues.includes(proposalQueueOf(request))).length
}

// The hint over that number.
export function waitingOnValtrimText(count) {
  return `${count} ${count === 1 ? 'customer waits' : 'customers wait'} for Valtrim: confirm the day they picked or call them.`
}

// The list Proposal Workspace opens on: the first one where a customer waits for Valtrim,
// otherwise Ready to propose.
export function defaultProposalQueue(requests) {
  return waitingOnValtrimQueues.find((queue) => requests.some((request) => proposalQueueOf(request) === queue))
    ?? defaultProposalStage
}

// Resolve the current record, not a saved dialog snapshot from another workflow phase.
export function findRequestForView(requests, requestId, view = 'REQUESTS') {
  if (requestId == null) return null
  return requestsForView(requests, view)
    .find((request) => String(request.id) === String(requestId)) ?? null
}

// Each view edits the requests it shows, except the Proposal Workspace, which edits only
// the requests still being planned: Ready to propose and Needs contact (decided 24 Nov
// 2026). Awaiting customer is not edited there; scheduled visits keep priority and notes.
const editableStagesByView = {
  REQUESTS: requestViewStages.REQUESTS,
  PROPOSALS: ['READY_TO_PROPOSE', 'NEEDS_CONTACT'],
  CALENDAR: requestViewStages.CALENDAR,
  // Only the internal notes of a completed request, as from the Calendar. A closed request
  // is not edited: the server refuses it.
  HISTORY: ['COMPLETED'],
}

export function canEditRequestInView(request, view = 'REQUESTS') {
  return Boolean(request) && (editableStagesByView[view] ?? []).includes(effectiveRequestWorkflowStage(request))
}

// Why the editor can no longer save: the request changed while it was open (a proposal was
// sent, it was closed, or it went back to review) and left what this tab edits. The editor
// stays open with this, so nothing typed is lost without asking (finding H-02, 14 Dec 2026).
export function editUnavailableMessage(request) {
  return `${request?.requestNumber ?? 'This request'} changed while you were editing and can no longer be edited here. `
    + 'These changes cannot be saved: close the editor to see it as it is now.'
}

export const customerServiceViewNames = {
  REQUESTS: 'Requests',
  PROPOSALS: 'Proposal Workspace',
  CALENDAR: 'Calendar',
  HISTORY: 'History',
}

// What Proposal Workspace says when the request in its link (?request=) is not one it shows:
// { severity, message, action } with action CLOSE (forget it) or REQUESTS (go review it); null
// while it shows it. Before 14 Dec 2026 every case said "It may require review again", also for
// a closed request or a link to none (finding H-19).
export function proposalSelectionNotice(requests, requestId) {
  if (requestId == null || requestId === '' || findRequestForView(requests, requestId, 'PROPOSALS')) return null
  const request = requests.find((entry) => String(entry.id) === String(requestId))
  if (!request) {
    return { severity: 'warning', action: 'CLOSE', message: 'No request matches this link. Pick a request from the list.' }
  }
  const folio = request.requestNumber
  const stage = effectiveRequestWorkflowStage(request)
  if (stage === 'CLOSED') return { severity: 'info', action: 'CLOSE', message: `${folio} was closed and appears in History.` }
  if (stage === 'COMPLETED') return { severity: 'success', action: 'CLOSE', message: `${folio} is completed and appears in Calendar and History.` }
  if (['CONFIRMED', 'WORKING'].includes(stage)) {
    return { severity: 'success', action: 'CLOSE', message: `${folio} is confirmed and appears in Calendar.` }
  }
  return { severity: 'warning', action: 'REQUESTS', message: `${folio} needs review again before a proposal. Review it in Requests.` }
}

// The tab that shows a request, for the notice of a request that left the tab on screen
// ("Open in Requests", finding H-02); null when none does.
export function requestHomeView(request) {
  return Object.keys(customerServiceViewNames)
    .find((view) => findRequestForView([request], request?.id, view)) ?? null
}

// A request created in the last 24 hours is labeled New in the lists, so a request that
// just arrived from an email stands out (decided 24 Nov 2026).
export const newRequestHours = 24

export function isNewRequest(request, now = new Date()) {
  const age = now.getTime() - Date.parse(request?.createdAt ?? '')
  return Number.isFinite(age) && age >= 0 && age < newRequestHours * 3_600_000
}

export function isRequestOverdue(request, today = getCustomerServiceClock().date) {
  const stage = effectiveRequestWorkflowStage(request)
  if (['COMPLETED', 'CLOSED'].includes(stage)) return false
  return stage === 'OVERDUE'
    || (typeof request.dueOn === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(request.dueOn)
      && request.dueOn < today)
}

// Plan v2 step 3.2 (3 Dec 2026): a request still in review or ready to propose that is due
// today or on the next business day is at risk of being late. It shows an orange At risk
// label and goes up in the default order with the overdue ones of those stages, so it is
// proposed before its due date passes. Holidays count as in the due date itself.
const dueDateStages = new Set(['NEEDS_REVIEW', 'READY_TO_PROPOSE'])

function dueByNextBusinessDay(request, today) {
  return dueDateStages.has(effectiveRequestWorkflowStage(request))
    && typeof request.dueOn === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(request.dueOn)
    && request.dueOn <= proposalStartDate({ today, leadBusinessDays: 1 }).leadDate
}

export function isRequestAtRisk(request, today = getCustomerServiceClock().date) {
  return dueByNextBusinessDay(request, today) && request.dueOn >= today
}

function hasText(value) {
  return Boolean(String(value ?? '').trim())
}

export function buildRequestReviewSummary(request) {
  const formValues = requestToPrototypeFormValues(request)
  // Imported metadata is an immutable external reference, not an editable
  // business requirement. An original long subject must not prevent approval.
  const validation = newRequestPrototypeSchema.safeParse(request.emailImportId
    ? { ...formValues, sourceEmailFrom: '', sourceEmailSubject: '' }
    : formValues)
  const issues = validation.success ? [] : validation.error.issues
  if (request.prototypeOnly === false && !/^[1-9][0-9]*$/.test(String(request.jobId ?? ''))) {
    issues.push({ path: ['jobId'], message: 'Select an active Project / Job before approving.' })
  }
  const checks = [
    {
      id: 'customer',
      label: 'Customer information',
      fields: ['contactName', 'contactPhoneCountry', 'contactPhone', 'contactEmail',
        'additionalContacts',
        'additionalContactName', 'additionalContactPhoneCountry', 'additionalContactPhone',
        'additionalContactEmail', 'sourceEmailFrom', 'sourceEmailSubject'],
      completeDetail: 'Customer name and at least one contact method are available.',
    },
    {
      id: 'property',
      label: 'Property and location',
      fields: ['builderName', 'jobId', 'community', 'lotNumber', 'address', 'coordinates'],
      completeDetail: 'Builder, Project / Job and coordinates are available.',
    },
    {
      id: 'work',
      label: 'Service scope',
      fields: ['serviceKind', 'workType', 'serviceTask', 'requestedWorkItems'],
      completeDetail: 'Service classification and requested work are available.',
    },
    {
      id: 'planning',
      label: 'Duration and crew',
      fields: ['reportedAt', 'priority', 'estimatedDurationMinutes', 'crewSize', 'internalNotes'],
      completeDetail: 'Estimated duration and crew size are available.',
    },
  ].map((check) => {
    const fieldIssues = new Map()
    issues.filter((issue) => check.fields.includes(issue.path[0])).forEach((issue) => {
      const field = issue.path.join('.')
      if (!fieldIssues.has(field)) fieldIssues.set(field, issue)
    })
    const messages = [...fieldIssues.values()]
      .map((issue) => issue.path[0] === 'requestedWorkItems' && typeof issue.path[1] === 'number'
        ? `Item ${issue.path[1] + 1}: ${issue.message}`
        : issue.message)
    return {
      ...check,
      complete: messages.length === 0,
      incompleteDetail: messages.join(' '),
    }
  })
  const warnings = [
    ...(Array.isArray(request.extractionReviewNotes) ? request.extractionReviewNotes : []),
    ...(Array.isArray(request.aiReviewWarnings) ? request.aiReviewWarnings : []),
  ].filter(hasText)

  return {
    checks,
    completedCount: checks.filter((check) => check.complete).length,
    isComplete: issues.length === 0,
    warnings: [...new Set(warnings)],
  }
}

// sizeOptions: the page sizes the table offers; a size it does not offer becomes its first one.
export function paginateRequestInbox(requests, page = 0, rowsPerPage = 10, sizeOptions = inboxPageSizeOptions) {
  const resolvedRowsPerPage = sizeOptions.includes(rowsPerPage)
    ? rowsPerPage
    : sizeOptions[0]
  const totalPages = Math.max(1, Math.ceil(requests.length / resolvedRowsPerPage))
  const resolvedPage = Math.min(
    Math.max(0, Math.floor(Number(page) || 0)),
    totalPages - 1,
  )
  const start = resolvedPage * resolvedRowsPerPage

  return {
    items: requests.slice(start, start + resolvedRowsPerPage),
    page: resolvedPage,
    rowsPerPage: resolvedRowsPerPage,
    totalPages,
  }
}

const actionRank = {
  OVERDUE: 0,
  NEEDS_CONTACT: 1,
  NEEDS_REVIEW: 2,
  READY_TO_PROPOSE: 3,
  AWAITING_CUSTOMER: 4,
  CONFIRMED: 5,
  COMPLETED: 6,
}

export function requestLocationLabel(request) {
  const locationDetail = request.address || (
    request.lotNumber ? `Lot ${request.lotNumber}` : ''
  )
  return [request.community, locationDetail].filter(Boolean).join(' · ')
}

export function requestPropertyLabel(request) {
  return [request.builderName, requestLocationLabel(request)]
    .filter(Boolean)
    .join(' · ')
}

// In Proposal Workspace, Ready to propose leaves out the requests the customer answered.
function matchesStageFilter(request, filter, view) {
  if (filter === 'all') return true
  if (view === 'PROPOSALS') return proposalQueueOf(request) === filter
  return effectiveRequestWorkflowStage(request) === filter
}

export function summarizeRequestInbox(requests) {
  return {
    needsReview: requests.filter(
      (request) => effectiveRequestWorkflowStage(request) === 'NEEDS_REVIEW',
    ).length,
    readyToPropose: requests.filter(
      (request) => effectiveRequestWorkflowStage(request) === 'READY_TO_PROPOSE',
    ).length,
  }
}

// What each tab says when the visits and proposals could not be read. Requests plans nothing, but
// the customers' answers come with them: without one, a request whose customer answered waits here
// as Ready to propose instead of in Proposal Workspace (15 Dec 2026). When the requests could not
// be read either, Requests shows only that notice.
export function scheduleErrorNotice({ view, scheduleError, scheduleReady, requestsError }) {
  if (!scheduleError) return null
  if (view !== 'REQUESTS') {
    return {
      severity: 'error',
      // Without a first load nothing is planned or shown as free (finding 31, 22 Dec 2026).
      text: scheduleReady
        ? 'Appointments and days held by sent proposals could not be refreshed, so a technician may look free when they '
          + `are not. Retry before planning. ${scheduleError}`
        : `The schedule could not be loaded, so technicians, visits and sent proposals are not shown. ${scheduleError}`,
    }
  }
  if (requestsError) return null
  return {
    severity: 'warning',
    text: `${scheduleReady
      ? 'Customer answers could not be refreshed, so a customer who just answered'
      : 'Customer answers could not be loaded, so a customer who already answered'} may still show here as Ready to propose. ${scheduleError}`,
  }
}

// When the holiday list could not be read (finding 17, 22 Dec 2026). The last one loaded stays in
// use; without any, Christmas would look like a business day. The schedule's own error says more.
export function holidayListNotice({ holidaysFailed, holidays = [], scheduleError }) {
  if (!holidaysFailed || scheduleError) return null
  return holidays.length
    ? { severity: 'info', text: 'The holiday list could not be refreshed, so the last one loaded is used.' }
    : {
      severity: 'warning',
      text: 'The holiday list could not be loaded, so a day Valtrim is closed may look like a business day. Retry before planning.',
    }
}

// Where a notice shows. What was just saved in a request says so inside its window, at the top,
// while that window is open (15 Dec 2026): at the bottom it waited until the window closed, and
// over the window it would cover its buttons. Any other notice waits for the windows to close,
// except an error or one about the window itself (overWindow).
export function noticePlacement({ notice, openRequestId, windowOpen }) {
  if (!notice) return null
  if (notice.requestId != null && openRequestId != null && String(notice.requestId) === String(openRequestId)) return 'WINDOW'
  return !windowOpen || notice.severity === 'error' || notice.overWindow ? 'PAGE' : null
}

// How long a notice stays: a warning or an error until it is closed (22 Dec 2026), because it says
// something did not happen. One with a button stays long enough to use it.
export function noticeDuration(notice) {
  if (['warning', 'error'].includes(notice?.severity)) return null
  return notice?.severity === 'success' && !notice.open ? 3500 : 10_000
}

const requestPhones = (request) => [request.contactPhone, ...(request.additionalContacts ?? []).map((contact) => contact.phone)]
  .map(formatPhoneNumber).filter(Boolean)

// What the search reads. The phone as the list shows it, the lot with its word, the Builder's
// order numbers and the other customers go after the fields it already read, so nothing that was
// found before is lost (15 Dec 2026).
function requestSearchText(request) {
  return [
    request.requestNumber,
    request.builderName,
    request.community,
    request.address,
    request.lotNumber,
    request.contactName,
    request.contactPhone,
    request.contactEmail,
    request.issue,
    request.description,
    request.serviceKind,
    request.sourceEmail?.subject,
    request.latitude,
    request.longitude,
    request.lotNumber ? `Lot ${request.lotNumber}` : null,
    ...(request.workOrderNumbers ?? []),
    ...(request.additionalContacts ?? []).flatMap((contact) => [contact.name, contact.email, contact.phone]),
    ...requestPhones(request),
  ]
    .filter((value) => value !== null && value !== undefined)
    .join(' ')
    .toLowerCase()
}

// A phone written any way, with or without the area code: 951-555-1234, (951) 555-1234 or 555-1234.
function searchedPhoneDigits(query) {
  const digits = query.replace(/\D/g, '')
  return digits.length >= 7 && /^[\d\s()+.-]+$/.test(query) ? digits : ''
}

export function filterAndSortRequestInbox(
  requests,
  {
    search = '',
    stage = 'all',
    area = 'all',
    priority = 'all',
    sortBy = 'ACTION_REQUIRED',
    view = 'REQUESTS',
    now = new Date(),
  } = {},
) {
  const query = search.trim().toLowerCase()
  const phoneDigits = searchedPhoneDigits(query)
  const matchesSearch = (request) => !query || requestSearchText(request).includes(query)
    || (Boolean(phoneDigits) && requestPhones(request).some((phone) => phone.replace(/\D/g, '').includes(phoneDigits)))
  const scopedRequests = requestsForView(requests, view)
  const matching = scopedRequests.filter((request) => (
    matchesSearch(request) &&
    matchesStageFilter(request, stage, view) &&
    (area === 'all' || request.community === area) &&
    (priority === 'all' || request.priority === priority)
  ))

  return matching.sort((left, right) => {
    if (sortBy === 'NEWEST') {
      return compareKnownDates(left.reportedAt, right.reportedAt, true)
    }
    if (sortBy === 'DUE_DATE') {
      return compareKnownDates(left.dueOn, right.dueOn)
    }
    // A customer who answered waits for Valtrim, so those go first of all (1 Dec 2026).
    const answered = Number(isCustomerAnswered(right)) - Number(isCustomerAnswered(left))
    if (answered) return answered
    // New requests go first, the latest on top, so a request just imported from an email
    // can be checked right away (decided 25 Nov 2026).
    const leftIsNew = isNewRequest(left, now)
    const rightIsNew = isNewRequest(right, now)
    if (leftIsNew || rightIsNew) {
      return Number(rightIsNew) - Number(leftIsNew) || Date.parse(right.createdAt) - Date.parse(left.createdAt)
    }
    // Then the requests to review or propose that are overdue or at risk, earliest due first
    // (plan v2 step 3.2).
    const today = getCustomerServiceClock(now).date
    const leftDue = dueByNextBusinessDay(left, today)
    const rightDue = dueByNextBusinessDay(right, today)
    if (leftDue !== rightDue) return Number(rightDue) - Number(leftDue)
    if (leftDue) {
      const byDueDate = compareKnownDates(left.dueOn, right.dueOn)
      if (byDueDate) return byDueDate
    }
    return (
      actionRank[effectiveRequestWorkflowStage(left)]
        - actionRank[effectiveRequestWorkflowStage(right)] ||
      compareKnownDates(left.dueOn, right.dueOn) ||
      right.requestNumber.localeCompare(left.requestNumber, undefined, {
        numeric: true,
      })
    )
  })
}

function compareKnownDates(left, right, descending = false) {
  // Missing source dates are not today's date and do not imply a deadline.
  // Keep undated requests visible after known dates, without calling methods on null.
  if (!left || !right) return Number(Boolean(right)) - Number(Boolean(left))
  return descending ? right.localeCompare(left) : left.localeCompare(right)
}
