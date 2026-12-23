import test from 'node:test'
import assert from 'node:assert/strict'
import customerServiceMockDatabase from './fixtures/customerServiceMockDatabase.mjs'
import { toCustomerServiceIntakeRecord } from '../src/features/customer-service/services/customerServiceIntakeRecord.js'
import {
  newRequestPrototypeSchema,
  requestToPrototypeFormValues,
} from '../src/features/customer-service/utils/newRequestPrototype.js'
import {
  buildRequestReviewSummary,
  canEditRequestInView,
  isNewRequest,
  isCustomerAnswered,
  countWaitingOnValtrim,
  defaultProposalQueue,
  defaultProposalStage,
  filterAndSortRequestInbox,
  findRequestForView,
  customerServiceViewFromPath,
  customerServiceViewPaths,
  inboxFilterOptions,
  inboxPageSizeOptions,
  isRequestAtRisk,
  isRequestOverdue,
  paginateRequestInbox,
  proposalFilterOptions,
  proposalQueueOf,
  proposalSelectionNotice,
  proposalWorkspacePath,
  noticeDuration,
  noticePlacement,
  requestLocationLabel,
  requestPropertyLabel,
  holidayListNotice,
  scheduleErrorNotice,
  requestsForView,
  summarizeRequestInbox,
  waitingOnValtrimText,
} from '../src/features/customer-service/utils/requestInbox.js'
import { setCustomerServiceHolidays } from '../src/features/customer-service/utils/customerServiceScheduling.js'

const requests = customerServiceMockDatabase.requests

test('Proposal Workspace edits only requests still being planned; the other views edit what they show', () => {
  for (const request of requests) {
    assert.equal(canEditRequestInView(request, 'PROPOSALS'), ['READY_TO_PROPOSE', 'NEEDS_CONTACT'].includes(request.workflowStage))
    assert.equal(canEditRequestInView(request, 'REQUESTS'), ['NEEDS_REVIEW', 'READY_TO_PROPOSE'].includes(request.workflowStage))
    assert.equal(canEditRequestInView(request, 'CALENDAR'), ['CONFIRMED', 'WORKING', 'COMPLETED'].includes(request.workflowStage))
  }
  // A request waiting for the customer is not edited in the Proposal Workspace.
  assert.equal(canEditRequestInView({ workflowStage: 'NEEDS_CONTACT' }, 'PROPOSALS'), true)
  assert.equal(canEditRequestInView({ workflowStage: 'AWAITING_CUSTOMER' }, 'PROPOSALS'), false)
  assert.equal(canEditRequestInView(null, 'REQUESTS'), false)
})

test('request inbox summary reflects the mock workflow', () => {
  assert.deepEqual(summarizeRequestInbox(requests), {
    needsReview: 1,
    readyToPropose: 1,
  })
})

test('ready mock requests have the complete information required by review', () => {
  requests.filter((request) => request.workflowStage === 'READY_TO_PROPOSE').forEach((request) => {
    assert.equal(buildRequestReviewSummary(request).isComplete, true)
    assert.equal(request.review.valtrimItemsConfirmed, true)
  })
})

test('request inbox searches only the review queue; proposals search their own queue', () => {
  const matches = filterAndSortRequestInbox(requests, { search: 'Brookfield' })

  assert.equal(matches.length, 1)
  assert.ok(matches.every((request) => request.workflowStage === 'READY_TO_PROPOSE'))
  assert.equal(filterAndSortRequestInbox(requests, { search: 'Magnolia' }).length, 0)
  assert.equal(filterAndSortRequestInbox(requests, { view: 'PROPOSALS', search: 'Magnolia' }).length, 2)
})

test('a request without lot uses its optional address as the location label', () => {
  const request = {
    ...requests[0],
    workflowStage: 'NEEDS_REVIEW',
    address: '1450 W Citrus St, Riverside, CA',
    lotNumber: undefined,
  }

  assert.equal(
    requestLocationLabel(request),
    'Magnolia at Arcadia · 1450 W Citrus St, Riverside, CA',
  )
  assert.equal(
    requestPropertyLabel(request),
    'Magnolia Homes · Magnolia at Arcadia · 1450 W Citrus St, Riverside, CA',
  )
  assert.deepEqual(
    filterAndSortRequestInbox([request], { search: 'Citrus' }),
    [request],
  )
})

test('review inbox prioritizes review before proposal preparation', () => {
  const matches = filterAndSortRequestInbox(requests, {
    sortBy: 'ACTION_REQUIRED',
  })

  assert.deepEqual(
    matches.map((request) => request.workflowStage),
    ['NEEDS_REVIEW', 'READY_TO_PROPOSE'],
  )
})

test('community and priority filters can be combined', () => {
  const matches = filterAndSortRequestInbox(requests, {
    view: 'PROPOSALS',
    area: 'Cielo',
    priority: 'MEDIUM',
  })

  assert.equal(matches.length, 1)
  assert.ok(matches.every((request) => request.community === 'Cielo'))
})

test('Requests exposes exactly two stages and All never exposes later workflow phases', () => {
  assert.deepEqual(inboxFilterOptions.map(({ value }) => value), ['all', 'NEEDS_REVIEW', 'READY_TO_PROPOSE'])
  assert.equal(filterAndSortRequestInbox(requests).length, 2)
  for (const stage of ['AWAITING_CUSTOMER', 'NEEDS_CONTACT', 'CONFIRMED', 'COMPLETED', 'OVERDUE']) {
    assert.deepEqual(filterAndSortRequestInbox(requests, { stage }), [])
  }
  assert.equal(filterAndSortRequestInbox(requests, { stage: 'NEEDS_REVIEW' }).length, 1)
  assert.equal(filterAndSortRequestInbox(requests, { stage: 'READY_TO_PROPOSE' }).length, 1)
})

test('proposal queue includes ready, awaiting and contact requests without changing their stages', () => {
  const before = structuredClone(requests)
  const queue = filterAndSortRequestInbox(requests, { view: 'PROPOSALS' })
  assert.deepEqual(proposalFilterOptions.map(({ value }) => value),
    ['all', 'READY_TO_PROPOSE', 'AWAITING_CUSTOMER', 'CUSTOMER_ANSWERED', 'NEEDS_CONTACT'])
  assert.deepEqual(queue.map(({ workflowStage }) => workflowStage), ['NEEDS_CONTACT', 'NEEDS_CONTACT', 'READY_TO_PROPOSE', 'AWAITING_CUSTOMER'])
  const ready = requests.find((request) => request.workflowStage === 'READY_TO_PROPOSE')
  assert.equal(requestsForView(requests).find((request) => request.id === ready.id), ready)
  assert.equal(queue.find((request) => request.id === ready.id), ready)
  assert.deepEqual(requests, before)
})

test('Workspace starts with ready requests; contact and awaiting are explicit follow-up filters', () => {
  assert.equal(defaultProposalStage, 'READY_TO_PROPOSE')
  const initial = filterAndSortRequestInbox(requests, { view: 'PROPOSALS', stage: defaultProposalStage })
  assert.deepEqual(initial.map(({ requestNumber }) => requestNumber), ['CS-1061'])
  assert.ok(initial.every((request) => request.workflowStage === 'READY_TO_PROPOSE'))
  assert.ok(filterAndSortRequestInbox(requests, { view: 'PROPOSALS', stage: 'NEEDS_CONTACT' })
    .some((request) => request.requestNumber === 'CS-1059'))
  assert.deepEqual(filterAndSortRequestInbox(requests, { view: 'PROPOSALS', stage: 'NEEDS_REVIEW' }), [])
})

test('Workspace fixtures have completed review data and a reason for their current phase', () => {
  for (const request of requestsForView(requests, 'PROPOSALS')) {
    assert.equal(buildRequestReviewSummary(request).isComplete, true, request.requestNumber)
    assert.equal(request.review?.valtrimItemsConfirmed, true, request.requestNumber)
    assert.ok(request.review.completedAt)
    if (request.workflowStage === 'NEEDS_CONTACT') assert.equal(request.customerNeedsContact, true)
    if (request.workflowStage === 'AWAITING_CUSTOMER') {
      assert.equal(request.confirmationStatus, 'Proposal sent')
      assert.ok(request.customerWindow)
    }
    if (request.workflowStage === 'READY_TO_PROPOSE') {
      assert.equal(request.customerNeedsContact, false)
      assert.equal(request.customerWindow, null)
    }
  }
  const overdue = requests.find((request) => request.id === 'mock-1058')
  assert.equal(overdue.workflowStage, 'NEEDS_CONTACT')
  assert.equal(isRequestOverdue(overdue), true)
  assert.ok(requests.every((request) => request.workflowStage !== 'OVERDUE'))
})

test('list, selection and detail resolve the same current phase for each view', () => {
  const reviewed = requests.find((request) => request.workflowStage === 'READY_TO_PROPOSE')
  assert.strictEqual(findRequestForView(requests, reviewed.id, 'PROPOSALS'), reviewed)
  assert.strictEqual(findRequestForView(requests, reviewed.id, 'REQUESTS'), reviewed)
  const pending = { ...reviewed, workflowStage: 'NEEDS_REVIEW' }
  const changed = requests.map((request) => request.id === reviewed.id ? pending : request)
  assert.equal(findRequestForView(changed, reviewed.id, 'PROPOSALS'), null)
  assert.strictEqual(findRequestForView(changed, reviewed.id, 'REQUESTS'), pending)
  for (const request of requestsForView(requests, 'CALENDAR')) {
    assert.ok(['CONFIRMED', 'WORKING', 'COMPLETED'].includes(request.workflowStage))
    assert.equal(findRequestForView(requests, request.id, 'PROPOSALS'), null)
    assert.strictEqual(findRequestForView(requests, request.id, 'CALENDAR'), request)
  }
  assert.equal(findRequestForView(requests, null, 'PROPOSALS'), null)
  assert.equal(findRequestForView(requests, 'unknown', 'PROPOSALS'), null)
})

test('overdue is an additional flag and does not displace the actual request phase', () => {
  for (const workflowStage of ['NEEDS_REVIEW', 'READY_TO_PROPOSE', 'AWAITING_CUSTOMER', 'CONFIRMED', 'NEEDS_CONTACT']) {
    const request = { workflowStage, dueOn: '2026-10-11' }
    assert.equal(isRequestOverdue(request, '2026-10-12'), true)
    assert.equal(request.workflowStage, workflowStage)
  }
  assert.equal(isRequestOverdue({ workflowStage: 'NEEDS_REVIEW', dueOn: '2026-10-12' }, '2026-10-12'), false)
  assert.equal(isRequestOverdue({ workflowStage: 'READY_TO_PROPOSE', dueOn: '2026-10-13' }, '2026-10-12'), false)
  assert.equal(isRequestOverdue({ workflowStage: 'COMPLETED', dueOn: '2026-10-01' }, '2026-10-12'), false)
  assert.equal(isRequestOverdue({ workflowStage: 'CLOSED', dueOn: '2026-10-01' }, '2026-10-12'), false)
  assert.equal(isRequestOverdue({ workflowStage: 'NEEDS_REVIEW' }, '2026-10-12'), false)
  assert.equal(isRequestOverdue({ workflowStage: 'NEEDS_REVIEW', dueOn: 'invalid' }, '2026-10-12'), false)
  assert.equal(isRequestOverdue({ workflowStage: 'OVERDUE' }, '2026-10-12'), true)
})

test('view navigation uses distinct routes and preserves a selected request safely in the URL', () => {
  for (const [view, path] of Object.entries(customerServiceViewPaths)) {
    assert.equal(customerServiceViewFromPath(path), view)
    assert.equal(customerServiceViewFromPath(`${path}/`), view)
  }
  const path = proposalWorkspacePath('test id/?&')
  const parsed = new URL(path, 'http://localhost')
  assert.equal(parsed.pathname, customerServiceViewPaths.PROPOSALS)
  assert.equal(parsed.searchParams.get('request'), 'test id/?&')
})

test('request inbox pagination supports 10, 15 and 20 rows', () => {
  const fixture = Array.from({ length: 32 }, (_, index) => ({ id: index + 1 }))

  assert.deepEqual(inboxPageSizeOptions, [10, 15, 20])
  assert.deepEqual(
    paginateRequestInbox(fixture, 1, 10).items.map((item) => item.id),
    [11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
  )
  assert.equal(paginateRequestInbox(fixture, 1, 15).items.length, 15)
  assert.equal(paginateRequestInbox(fixture, 1, 20).items.length, 12)
})

test('request inbox pagination clamps invalid page and row values', () => {
  const fixture = Array.from({ length: 12 }, (_, index) => ({ id: index + 1 }))
  const result = paginateRequestInbox(fixture, 99, 12)

  assert.equal(result.rowsPerPage, 10)
  assert.equal(result.page, 1)
  assert.deepEqual(result.items.map((item) => item.id), [11, 12])
})

test('review summary identifies complete and incomplete request information', () => {
  const completeRequest = {
    ...requests.find((request) => request.workflowStage === 'NEEDS_REVIEW'),
    serviceTask: 'GENERAL_FIX',
    crewSize: 1,
    requestedWorkItems: [{ description: 'Adjust the bedroom door.' }],
    extractionReviewNotes: ['Service task inferred as General fix.'],
  }
  const completeReview = buildRequestReviewSummary(completeRequest)

  assert.equal(completeReview.isComplete, true)
  assert.equal(completeReview.completedCount, 4)
  assert.deepEqual(completeReview.warnings, ['Service task inferred as General fix.'])

  const incompleteReview = buildRequestReviewSummary({
    ...completeRequest,
    contactPhone: '',
    contactEmail: '',
    address: '',
    latitude: null,
    longitude: null,
  })

  assert.equal(incompleteReview.isComplete, false)
  assert.deepEqual(
    incompleteReview.checks.filter((check) => !check.complete).map((check) => check.id),
    ['customer', 'property'],
  )
})

test('review rejects invalid values and every empty item, not only wholly empty requests', () => {
  const request = requests.find((entry) => entry.workflowStage === 'NEEDS_REVIEW')
  const invalidValues = [
    { contactEmail: 'not-an-email' },
    { contactPhone: '123' },
    // Any name is accepted, as the server and the import keep it (H-07); only its length counts.
    { contactName: 'x'.repeat(101) },
    { serviceTask: '' },
    { workType: 'Unsupported' },
    { latitude: 91, longitude: 0 },
    { estimatedDurationMinutes: 14 },
    // The longest visit is 110 minutes: with the 10 of pickup it fills the customer's 2-hour window.
    { estimatedDurationMinutes: 111 },
    { crewSize: 1.5 },
    { crewSize: 11 },
    { requestedWorkItems: [{ description: 'Valid item' }, { description: ' ' }] },
    { requestedWorkItems: [] },
  ]
  invalidValues.forEach((values) => {
    const invalid = { ...request, ...values }
    const summary = buildRequestReviewSummary(invalid)
    assert.equal(summary.isComplete, false)
    assert.ok(summary.completedCount < 4)
  })
})

test('AI warnings are deduplicated and informative', () => {
  const request = {
    ...requests.find((entry) => entry.workflowStage === 'NEEDS_REVIEW'),
    extractionReviewNotes: ['Confirm inferred task.', 'Confirm inferred task.'],
    aiReviewWarnings: ['Check source.', ''],
  }
  assert.deepEqual(buildRequestReviewSummary(request).warnings, ['Confirm inferred task.', 'Check source.'])
})

test('a request created in the last 24 hours is labeled New', () => {
  const now = new Date('2026-11-24T17:00:00Z') // Tue 9:00 AM in California
  assert.equal(isNewRequest({ createdAt: '2026-11-24T16:53:00Z' }, now), true) // CS-3450 this morning
  assert.equal(isNewRequest({ createdAt: '2026-11-23T22:28:00Z' }, now), true) // yesterday 2:28 PM
  assert.equal(isNewRequest({ createdAt: '2026-11-23T17:00:00Z' }, now), false) // exactly 24 hours
  assert.equal(isNewRequest({ createdAt: '2026-11-12T17:38:00Z' }, now), false)
  assert.equal(isNewRequest({ createdAt: '2026-11-24T18:00:00Z' }, now), false) // a clock in the future
  assert.equal(isNewRequest({}, now), false)
  assert.equal(isNewRequest(null, now), false)
})

test('New requests go first in Action required, the latest on top; other sorts keep their order', () => {
  const now = new Date('2026-11-25T22:00:00Z')
  const request = (requestNumber, workflowStage, dueOn, createdAt) => ({
    id: requestNumber, requestNumber, workflowStage, dueOn, reportedAt: dueOn, createdAt,
  })
  const inbox = [
    request('CS-3401', 'NEEDS_REVIEW', '2026-11-20', '2026-11-12T17:00:00Z'), // overdue
    request('CS-3402', 'READY_TO_PROPOSE', '2026-12-02', '2026-11-25T15:00:00Z'), // new, this morning
    request('CS-3403', 'NEEDS_REVIEW', '2026-12-01', '2026-11-20T17:00:00Z'),
    request('CS-3404', 'NEEDS_REVIEW', '2026-12-02', '2026-11-25T21:30:00Z'), // new, just imported
  ]
  const order = (sortBy) => filterAndSortRequestInbox(inbox, { sortBy, now }).map((entry) => entry.requestNumber)
  assert.deepEqual(order('ACTION_REQUIRED'), ['CS-3404', 'CS-3402', 'CS-3401', 'CS-3403'])
  assert.deepEqual(order('DUE_DATE'), ['CS-3401', 'CS-3403', 'CS-3402', 'CS-3404'])
})

test('the search finds a request by what the list shows: phone, lot, order number and other customers (15 Dec 2026)', () => {
  // As the light list returns them, so the fields are the ones a saved request really has.
  const saved = (id, { property, phone, stage = 'NEEDS_REVIEW', orders = [], others = [] }) => toCustomerServiceIntakeRecord({
    light: true, request: { id, folio: `CS-${id}`, workflow_stage: stage, reported_on: '2026-12-08', due_on: '2026-12-15' },
    community: 'Solana', property, items: [], workflowHistory: [], workOrderNumbers: orders,
    contacts: [{ role: 'PRIMARY', name: 'Ana Ruiz', phone }, ...others.map((contact) => ({ role: 'ADDITIONAL', ...contact }))],
  })
  const requests = [
    saved(2001, { property: { address: '101 Oak St', lot_number: '63' }, phone: '+19515551234' }),
    saved(2002, { property: { lot_number: '70' }, phone: '+525512345678', orders: ['WO-887766'],
      others: [{ name: 'Luis Vega', email: 'luis@example.com', phone: '+19095550000' }] }),
    saved(2003, { property: { address: '103 Oak St' }, phone: null, stage: 'COMPLETED' }),
  ]
  const found = (search, options = {}) => filterAndSortRequestInbox(requests, { search, ...options }).map((entry) => entry.requestNumber)
  for (const phone of ['+1 (951) 555-1234', '(951) 555-1234', '951-555-1234', '951.555.1234', '9515551234', '555-1234']) {
    assert.deepEqual(found(phone), ['CS-2001'], phone)
  }
  for (const search of ['+52 55 1234 5678', 'Lot 70', 'wo-887766', '887766', 'luis vega', 'luis@example.com', '(909) 555-0000']) {
    assert.deepEqual(found(search), ['CS-2002'], search)
  }
  // What it already found stays, and a phone nobody has finds nothing.
  assert.deepEqual(found('101 oak st 63'), ['CS-2001'])
  assert.deepEqual(found('ana ruiz').sort(), ['CS-2001', 'CS-2002'])
  assert.deepEqual(found('(951) 555-9999'), [])
  assert.deepEqual(found('lot 99'), [])
  // Only the tab's own requests, as before.
  assert.deepEqual(found('103 oak'), [])
  assert.deepEqual(found('103 oak', { view: 'HISTORY' }), ['CS-2003'])
})

test('Requests says when the customer answers could not be read; the other tabs keep their notice (15 Dec 2026)', () => {
  const notice = (options) => scheduleErrorNotice({
    view: 'REQUESTS', scheduleError: 'Failed to fetch', scheduleReady: false, requestsError: null, ...options,
  })
  assert.equal(notice({ scheduleError: null }), null)
  assert.deepEqual(notice(), { severity: 'warning',
    text: 'Customer answers could not be loaded, so a customer who already answered may still show here as Ready to propose. Failed to fetch' })
  assert.match(notice({ scheduleReady: true }).text, /^Customer answers could not be refreshed, so a customer who just answered may/)
  assert.equal(notice({ requestsError: 'Failed to fetch' }), null, 'one notice, not two, when nothing could be read')
  for (const view of ['PROPOSALS', 'CALENDAR', 'HISTORY']) {
    // Without a first load nothing is planned (finding 31, 22 Dec 2026); after it, the last one stays.
    assert.deepEqual(notice({ view, requestsError: 'Failed to fetch' }), { severity: 'error',
      text: 'The schedule could not be loaded, so technicians, visits and sent proposals are not shown. Failed to fetch' })
    assert.deepEqual(notice({ view, scheduleReady: true }), { severity: 'error',
      text: 'Appointments and days held by sent proposals could not be refreshed, so a technician may look free when they are not. Retry before planning. Failed to fetch' })
  }
})

test('a holiday list that could not be read says so, once (finding 17, 22 Dec 2026)', () => {
  const holidays = [{ date: '2026-12-25', name: 'Christmas Day' }]
  assert.equal(holidayListNotice({ holidaysFailed: false, holidays: [] }), null)
  assert.equal(holidayListNotice({ holidaysFailed: true, holidays, scheduleError: 'Failed to fetch' }), null)
  assert.equal(holidayListNotice({ holidaysFailed: true, holidays }).severity, 'info')
  assert.deepEqual(holidayListNotice({ holidaysFailed: true, holidays: [] }), { severity: 'warning',
    text: 'The holiday list could not be loaded, so a day Valtrim is closed may look like a business day. Retry before planning.' })
})

test('what was just saved shows inside the window of its request, never in another one (15 Dec 2026)', () => {
  const saved = { severity: 'success', message: 'CS-2003 changes saved.', requestId: 3 }
  const place = (notice, openRequestId = null, windowOpen = openRequestId != null) => noticePlacement({ notice, openRequestId, windowOpen })
  assert.equal(place(null, 3), null)
  assert.equal(place(saved, 3), 'WINDOW')
  assert.equal(place({ ...saved, severity: 'warning' }, '3'), 'WINDOW', 'a name that was not remembered, too')
  // Opened by id from Calendar or History: that window does not count as open for the rest.
  assert.equal(place(saved, 3, false), 'WINDOW')
  assert.equal(place(saved, 4), null)
  assert.equal(place(saved), 'PAGE')
  // Every other notice stays as it was.
  const closed = { severity: 'success', message: 'CS-2003 was closed.' }
  assert.equal(place(closed), 'PAGE')
  assert.equal(place(closed, 3), null)
  assert.equal(place(closed, null, true), null, 'New request or Edit is open')
  assert.equal(place({ ...closed, severity: 'error' }, 3), 'PAGE')
  assert.equal(place({ ...closed, severity: 'warning', overWindow: true }, 3), 'PAGE')
})

test('a warning or an error stays until it is closed; the rest goes away on its own (22 Dec 2026)', () => {
  // The visit was saved, but its confirmation email did not go out.
  assert.equal(noticeDuration({ severity: 'warning', message: 'The confirmation email failed.' }), null)
  assert.equal(noticeDuration({ severity: 'warning', open: { view: 'REQUESTS', requestId: 3 } }), null)
  assert.equal(noticeDuration({ severity: 'error', message: 'Jorge has 2 upcoming visits.' }), null)
  assert.equal(noticeDuration({ severity: 'success', message: 'Draft saved.' }), 3500)
  assert.equal(noticeDuration({ severity: 'success', open: { view: 'REQUESTS', requestId: 3 } }), 10_000, 'time to use its button')
  assert.equal(noticeDuration({ severity: 'info', message: 'CS-2003 was closed.' }), 10_000)
})

test('a request just typed in with an older Reported on is first in the order the list goes back to (15 Dec 2026)', () => {
  const now = new Date('2026-12-15T18:00:00Z')
  const request = (requestNumber, reportedAt, dueOn, createdAt = '2026-12-01T18:00:00Z') => ({
    id: requestNumber, requestNumber, workflowStage: 'NEEDS_REVIEW', reportedAt, dueOn, createdAt,
  })
  const requests = [
    request('CS-2001', '2026-12-14', '2026-12-21'),
    request('CS-2002', '2026-12-07', '2026-12-14'), // overdue
    request('CS-2003', '2026-12-08', '2026-12-21'),
    request('CS-2050', '2026-12-07', '2026-12-21', '2026-12-15T17:59:59Z'), // just saved
  ]
  // No sortBy: the order after Clear and after saving a new request.
  assert.deepEqual(filterAndSortRequestInbox(requests, { now }).map((entry) => entry.requestNumber),
    ['CS-2050', 'CS-2002', 'CS-2003', 'CS-2001'])
})

test('a customer who answered waits apart in Customer answered and goes first there (1 and 9 Dec 2026)', () => {
  const now = new Date('2026-12-01T19:00:00Z')
  const request = (requestNumber, workflowStage, dueOn, latestProposal = null) => ({
    id: requestNumber, requestNumber, workflowStage, dueOn, reportedAt: dueOn, createdAt: '2026-11-20T17:00:00Z',
    ...(latestProposal && { latestProposal }),
  })
  const inbox = [
    request('CS-2497', 'READY_TO_PROPOSE', '2026-12-02'),
    // Picked another day on the proposal page.
    request('CS-4390', 'READY_TO_PROPOSE', '2026-12-07', { status: 'COUNTER_PROPOSED', counterDates: ['2026-12-04'] }),
    // Anelda already sent a new proposal: no longer waiting on Valtrim.
    request('CS-4482', 'AWAITING_CUSTOMER', '2026-12-09', { status: 'SENT' }),
    request('CS-3572', 'NEEDS_REVIEW', '2026-12-03'),
  ]
  const answered = inbox[1]
  assert.equal(isCustomerAnswered(answered), true)
  assert.equal(proposalQueueOf(answered), 'CUSTOMER_ANSWERED')
  // Its stage does not change: it is still Ready to propose for the planner and the server.
  assert.equal(answered.workflowStage, 'READY_TO_PROPOSE')
  assert.equal(proposalQueueOf(inbox[0]), 'READY_TO_PROPOSE')
  assert.equal(proposalQueueOf(inbox[2]), 'AWAITING_CUSTOMER')
  const list = (stage) => filterAndSortRequestInbox(inbox, { view: 'PROPOSALS', stage, now }).map((entry) => entry.requestNumber)
  assert.deepEqual(list('READY_TO_PROPOSE'), ['CS-2497'])
  assert.deepEqual(list('CUSTOMER_ANSWERED'), ['CS-4390'])
  // In all of Proposal Workspace it goes first, in Action required.
  assert.equal(list('all')[0], 'CS-4390')
  // Requests leaves it out (9 Dec 2026): it waits in Proposal Workspace, like Awaiting customer.
  assert.deepEqual(filterAndSortRequestInbox(inbox, { stage: 'READY_TO_PROPOSE', now }).map((entry) => entry.requestNumber),
    ['CS-2497'])
  // CS-2497 is due the next business day, so it is at risk and goes before the review (plan v2 step 3.2).
  assert.deepEqual(filterAndSortRequestInbox(inbox, { now }).map((entry) => entry.requestNumber), ['CS-2497', 'CS-3572'])
  assert.equal(findRequestForView(inbox, 'CS-4390', 'REQUESTS'), null)
  assert.strictEqual(findRequestForView(inbox, 'CS-4390', 'PROPOSALS'), answered)
  // The Requests cards count only what that list shows: Ready to propose 1, not 2.
  assert.deepEqual(summarizeRequestInbox(requestsForView(inbox)), { needsReview: 1, readyToPropose: 1 })
})

test('the Proposal Workspace tab counts the customers waiting for Valtrim and opens on them (9 Dec 2026)', () => {
  const request = (requestNumber, workflowStage, latestProposal = null, closedAt = null) => ({
    id: requestNumber, requestNumber, workflowStage, closedAt, ...(latestProposal && { latestProposal }),
  })
  const answered = request('CS-4390', 'READY_TO_PROPOSE', { status: 'COUNTER_PROPOSED', counterDates: ['2026-12-04'] })
  const call = request('CS-4482', 'NEEDS_CONTACT', { status: 'REJECTED' })
  const others = [
    request('CS-2022', 'READY_TO_PROPOSE'),
    // Waiting for the customer, not for Valtrim.
    request('CS-4483', 'AWAITING_CUSTOMER', { status: 'SENT' }),
    request('CS-3572', 'NEEDS_REVIEW'),
    // Closed without a visit: nobody waits.
    request('CS-4484', 'NEEDS_CONTACT', { status: 'REJECTED' }, '2026-12-05T18:00:00Z'),
  ]
  assert.equal(countWaitingOnValtrim([answered, call, ...others]), 2)
  assert.equal(countWaitingOnValtrim(others), 0)
  // It opens on the most urgent list that has a request: Customer answered, then Needs contact.
  assert.equal(defaultProposalQueue([call, answered, ...others]), 'CUSTOMER_ANSWERED')
  assert.equal(defaultProposalQueue([call, ...others]), 'NEEDS_CONTACT')
  assert.equal(defaultProposalQueue(others), defaultProposalStage)
  assert.equal(waitingOnValtrimText(1), '1 customer waits for Valtrim: confirm the day they picked or call them.')
  assert.equal(waitingOnValtrimText(2), '2 customers wait for Valtrim: confirm the day they picked or call them.')
})

test('a request to review or propose due today or the next business day is at risk and goes up (plan v2 step 3.2)', () => {
  const request = (requestNumber, workflowStage, dueOn) => ({
    id: requestNumber, requestNumber, workflowStage, dueOn, reportedAt: dueOn, createdAt: '2026-11-20T17:00:00Z',
  })
  // Thursday, Dec 3 2026: the next business day is Friday, Dec 4.
  const thursday = '2026-12-03'
  assert.equal(isRequestAtRisk(request('CS-1', 'NEEDS_REVIEW', '2026-12-03'), thursday), true) // due today
  assert.equal(isRequestAtRisk(request('CS-2', 'READY_TO_PROPOSE', '2026-12-04'), thursday), true) // due tomorrow
  assert.equal(isRequestAtRisk(request('CS-3', 'NEEDS_REVIEW', '2026-12-07'), thursday), false) // Monday: two business days
  assert.equal(isRequestAtRisk(request('CS-4', 'NEEDS_REVIEW', '2026-12-02'), thursday), false) // overdue instead
  assert.equal(isRequestOverdue(request('CS-4', 'NEEDS_REVIEW', '2026-12-02'), thursday), true)
  // Other stages are not at risk: a proposal is out or the visit is set.
  for (const stage of ['NEEDS_CONTACT', 'AWAITING_CUSTOMER', 'CONFIRMED', 'COMPLETED']) {
    assert.equal(isRequestAtRisk(request('CS-5', stage, '2026-12-03'), thursday), false)
  }
  assert.equal(isRequestAtRisk({ ...request('CS-6', 'NEEDS_REVIEW', '2026-12-03'), closedAt: '2026-12-02T18:00:00Z' }, thursday), false)
  assert.equal(isRequestAtRisk(request('CS-7', 'NEEDS_REVIEW', null), thursday), false)

  // On Friday, a request due Monday is one business day away: at risk.
  assert.equal(isRequestAtRisk(request('CS-8', 'NEEDS_REVIEW', '2026-12-07'), '2026-12-04'), true)
  // Holidays are skipped: on Wed, Nov 25 the next business day is Fri, Nov 27 (Thanksgiving between).
  setCustomerServiceHolidays([{ date: '2026-11-26', name: 'Thanksgiving Day' }])
  try {
    assert.equal(isRequestAtRisk(request('CS-9', 'NEEDS_REVIEW', '2026-11-27'), '2026-11-25'), true)
  } finally {
    setCustomerServiceHolidays([])
  }

  // Action required: overdue and at-risk reviews and proposals go first, earliest due first.
  const now = new Date('2026-12-03T18:00:00Z') // Thu 10 AM in California
  const inbox = [
    request('CS-3173', 'NEEDS_REVIEW', '2026-12-10'),
    request('CS-4390', 'READY_TO_PROPOSE', '2026-12-04'),
    request('CS-3572', 'NEEDS_REVIEW', '2026-12-03'),
    request('CS-2022', 'READY_TO_PROPOSE', '2026-12-01'),
  ]
  assert.deepEqual(filterAndSortRequestInbox(inbox, { now }).map((entry) => entry.requestNumber),
    ['CS-2022', 'CS-3572', 'CS-4390', 'CS-3173'])
  // The other sorts do not change.
  assert.deepEqual(filterAndSortRequestInbox(inbox, { now, sortBy: 'DUE_DATE' }).map((entry) => entry.requestNumber),
    ['CS-2022', 'CS-3572', 'CS-4390', 'CS-3173'])
})

test('Proposal Workspace says where the request in its link went, or that no request matches it (H-19)', () => {
  const base = { id: 7, requestNumber: 'CS-2022', workflowStage: 'READY_TO_PROPOSE' }
  const notice = (request, id = 7) => proposalSelectionNotice(request ? [request] : [], id)
  assert.equal(notice(base), null)
  assert.equal(notice(null, ''), null)
  assert.deepEqual(notice(null), {
    severity: 'warning', action: 'CLOSE', message: 'No request matches this link. Pick a request from the list.',
  })
  assert.deepEqual(notice({ ...base, closedAt: '2026-12-11T16:00:00Z' }), {
    severity: 'info', action: 'CLOSE', message: 'CS-2022 was closed and appears in History.',
  })
  assert.equal(notice({ ...base, workflowStage: 'CONFIRMED' }).message, 'CS-2022 is confirmed and appears in Calendar.')
  assert.equal(notice({ ...base, workflowStage: 'COMPLETED' }).message, 'CS-2022 is completed and appears in Calendar and History.')
  assert.deepEqual(notice({ ...base, workflowStage: 'NEEDS_REVIEW' }), {
    severity: 'warning', action: 'REQUESTS', message: 'CS-2022 needs review again before a proposal. Review it in Requests.',
  })
})
