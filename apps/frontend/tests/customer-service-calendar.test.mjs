import test from 'node:test'
import assert from 'node:assert/strict'
import {
  countCalendarWeeks,
  createHeldServiceCalendarEvents,
  createInitialServiceCalendarEvents,
  createServiceCalendarEventsFromRequests,
  createServiceCalendarEvent,
  filterServiceCalendarEvents,
  formatWorkTypes,
  getServiceCalendarEventDisplayMode,
  getServiceCalendarViewDescription,
  getServiceEventTone,
  getServiceTechnicianFilterOptions,
  getServiceWorkTypeFilterOptions,
  resolveServiceCustomerWindow,
  serviceCalendarInitialView,
  serviceCalendarStatusFilterOptions,
  serviceCalendarViewOptions,
  serviceCustomerWindowOptions,
  servicePeriodSummaryText,
  serviceWorkTypeOptions,
  summarizeServicePeriod,
} from '../src/features/customer-service/data/serviceCalendarEvents.js'
import { normalizeServiceWorkTypes } from '../src/features/customer-service/data/workTypes.js'
import { prototypeWorkTypeOptions } from '../src/features/customer-service/utils/newRequestPrototype.js'

test('service work types render single and combined labels', () => {
  assert.equal(formatWorkTypes(['HW']), 'Hardware')
  assert.equal(formatWorkTypes(['HW', 'WS']), 'Hardware & Woodwork')
  assert.equal(formatWorkTypes(['Exterior Frames', 'Shelving']), 'Exterior Frames & Shelving')
  assert.equal(formatWorkTypes([]), 'Work type pending')
})

test('mock service visits stay in the reference week and use two-hour customer windows', () => {
  const events = createInitialServiceCalendarEvents(new Date(2026, 8, 17))
  const combinedVisit = events.find((event) => event.id === 'service-cs-1045')

  assert.equal(combinedVisit.start, '2026-09-14T08:00:00')
  assert.equal(combinedVisit.end, '2026-09-14T10:00:00')
  assert.deepEqual(combinedVisit.extendedProps.workTypes, ['Hardware', 'Woodwork'])
})

test('a new service visit maps a request into a calendar event', () => {
  const event = createServiceCalendarEvent({
    request: {
      id: 19,
      requestNumber: 'CS-1099',
      contactName: 'Leon Test',
      community: 'Cedar Grove',
      lotNumber: '18',
      street: '18 Test Street',
      city: 'Temecula',
      state: 'CA',
      postalCode: '92592',
      issue: 'Hardware adjustment',
    },
    date: '2026-09-24',
    start: '09:00',
    end: '11:00',
    status: 'SCHEDULED',
    workTypes: ['HW', 'WS'],
    technicianId: 3,
    technician: 'Mike Rodriguez',
    notes: 'Call first.',
  })

  assert.equal(event.start, '2026-09-24T08:00:00')
  assert.equal(event.end, '2026-09-24T10:00:00')
  assert.deepEqual(event.extendedProps.internalSlot, { start: '09:00', end: '11:00' })
  assert.equal(event.extendedProps.calendarType, 'CUSTOMER_SERVICE')
  assert.equal(event.extendedProps.requestNumber, 'CS-1099')
  assert.deepEqual(event.extendedProps.workTypes, ['Hardware', 'Woodwork'])
})

test('confirmed prototype requests map into calendar events while proposals stay hidden', () => {
  const events = createServiceCalendarEventsFromRequests([
    {
      id: 'mock-confirmed',
      requestNumber: 'CS-2001',
      workflowStage: 'CONFIRMED',
      workType: 'Hardware',
      customerWindow: { date: '2026-10-08', start: '10:00', end: '12:00' },
      internalSlot: { start: '10:30', end: '11:30' },
      technicianName: 'Hilario Najera',
      contactName: 'Test Customer',
      community: 'Andara',
      lotNumber: '9',
      issue: 'Door adjustment',
    },
    {
      id: 'mock-proposal',
      requestNumber: 'CS-2002',
      workflowStage: 'AWAITING_CUSTOMER',
      workType: 'Woodwork',
      customerWindow: { date: '2026-10-09', start: '08:00', end: '10:00' },
      internalSlot: { start: '09:00', end: '10:00' },
      technicianName: 'Jorge Murillo',
    },
  ])

  assert.equal(events.length, 1)
  assert.equal(events[0].id, 'service-mock-confirmed')
  assert.equal(events[0].start, '2026-10-08T10:00:00')
  assert.equal(events[0].end, '2026-10-08T12:00:00')
  assert.deepEqual(events[0].extendedProps.internalSlot, { start: '10:30', end: '11:30' })
  assert.equal(events[0].extendedProps.status, 'CONFIRMED')
  assert.deepEqual(events[0].extendedProps.workTypes, ['Hardware'])
})

test('calendar and New Request share the current work type choices', () => {
  assert.equal(serviceWorkTypeOptions, prototypeWorkTypeOptions)
  assert.deepEqual(serviceWorkTypeOptions, [
    { value: 'Exterior Frames', label: 'Exterior Frames' },
    { value: 'Doors', label: 'Doors' },
    { value: 'Moldings', label: 'Moldings' },
    { value: 'Hardware', label: 'Hardware' },
    { value: 'Weatherstripping', label: 'Weatherstripping' },
    { value: 'Shelving', label: 'Shelving' },
    { value: 'Multiple work types', label: 'Multiple work types' },
  ])
  assert.deepEqual(getServiceWorkTypeFilterOptions([]), serviceWorkTypeOptions)
})

test('a confirmed multi-technician prototype visit is shown once and filters for either assigned technician', () => {
  const technicianIds = ['prototype-Jorge Murillo', 'prototype-Hilario Najera']
  const events = createServiceCalendarEventsFromRequests([{
    id: 'crew-calendar-test', workflowStage: 'CONFIRMED', workType: 'Doors',
    technicianIds, technicianName: 'Jorge Murillo',
    customerWindow: { date: '2026-10-14', start: '08:00', end: '10:00' },
  }])
  assert.equal(events.length, 1)
  assert.deepEqual(events[0].extendedProps.technicianIds, technicianIds)
  assert.equal(events[0].extendedProps.technician, 'Jorge Murillo, Hilario Najera')
  for (const technician of technicianIds) assert.equal(filterServiceCalendarEvents(events, { technician }).length, 1)
  assert.equal(filterServiceCalendarEvents(events, { technician: 'not-assigned' }).length, 0)
})

test('an in-progress visit stays on the calendar and visits sharing a window keep their own work times', () => {
  const shared = { workType: 'Doors', technicianIds: ['prototype-Jorge Murillo'], customerWindow: { date: '2026-10-14', start: '08:00', end: '10:00' } }
  const events = createServiceCalendarEventsFromRequests([
    { ...shared, id: 'working-visit', workflowStage: 'WORKING', internalSlot: { start: '08:00', end: '08:30' } },
    { ...shared, id: 'later-visit', workflowStage: 'CONFIRMED', internalSlot: { start: '08:50', end: '09:20' } },
    { ...shared, id: 'pending-visit', workflowStage: 'AWAITING_CUSTOMER', internalSlot: { start: '09:30', end: '09:50' } },
  ])
  assert.deepEqual(events.map((event) => event.extendedProps.status), ['WORKING', 'CONFIRMED'])
  assert.ok(events.every((event) => event.start === '2026-10-14T08:00:00' && event.end === '2026-10-14T10:00:00'))
  assert.deepEqual(events.map((event) => event.extendedProps.internalSlot), [
    { start: '08:00', end: '08:30' }, { start: '08:50', end: '09:20' },
  ])
  assert.equal(getServiceEventTone('WORKING'), 'confirmed')
  assert.equal(filterServiceCalendarEvents(events, { status: 'WORKING' }).length, 1)
})

test('work categories normalize current names and historical codes without guessing', () => {
  assert.deepEqual(normalizeServiceWorkTypes(' hardware '), ['Hardware'])
  assert.deepEqual(normalizeServiceWorkTypes('WS'), ['Woodwork'])
  assert.deepEqual(normalizeServiceWorkTypes('HW_WS'), ['Hardware', 'Woodwork'])
  assert.deepEqual(
    normalizeServiceWorkTypes(['HW', 'Hardware', 'ws', 'Woodwork', ' doors ', 'Unknown category', '', null, 7]),
    ['Hardware', 'Woodwork', 'Doors', 'Unknown category'],
  )
  assert.deepEqual(normalizeServiceWorkTypes(null), [])
  assert.deepEqual(normalizeServiceWorkTypes(undefined), [])
  for (const { value } of serviceWorkTypeOptions) {
    assert.deepEqual(normalizeServiceWorkTypes(value), [value])
  }
})

function confirmedRequestsForEveryCategory() {
  return serviceWorkTypeOptions.map(({ value }, index) => ({
    id: `category-${index}`,
    requestNumber: `CS-${3000 + index}`,
    workflowStage: 'CONFIRMED',
    workType: value,
    customerWindow: { date: '2026-10-12', start: '08:00', end: '10:00' },
    technicianId: index % 2 + 1,
    technicianName: `Technician ${index % 2 + 1}`,
  }))
}

test('confirmed requests of every work type choice appear and filter individually', () => {
  const requests = confirmedRequestsForEveryCategory()
  const originalRequests = structuredClone(requests)
  const events = createServiceCalendarEventsFromRequests(requests)

  assert.equal(events.length, serviceWorkTypeOptions.length)
  assert.deepEqual(filterServiceCalendarEvents(events), events)
  assert.deepEqual(getServiceWorkTypeFilterOptions(events), serviceWorkTypeOptions)
  for (const [index, { value }] of serviceWorkTypeOptions.entries()) {
    const filtered = filterServiceCalendarEvents(events, { workType: value })
    assert.equal(filtered.length, 1, `${value} must be selectable and visible`)
    assert.equal(filtered[0].extendedProps.requestId, requests[index].id)
    assert.deepEqual(filtered[0].extendedProps.workTypes, [value])
    assert.equal(filtered[0].title, `CS · ${value}`)
  }
  assert.deepEqual(requests, originalRequests, 'mapping must not change request data')
})

test('combined historical categories match either category and remain visible by default', () => {
  const [request] = confirmedRequestsForEveryCategory()
  const events = createServiceCalendarEventsFromRequests([{ ...request, workType: 'HW_WS' }])
  const options = getServiceWorkTypeFilterOptions(events)

  assert.equal(filterServiceCalendarEvents(events).length, 1)
  assert.equal(filterServiceCalendarEvents(events, { workType: 'Hardware' }).length, 1)
  assert.equal(filterServiceCalendarEvents(events, { workType: 'Woodwork' }).length, 1)
  assert.equal(filterServiceCalendarEvents(events, { workType: 'Weatherstripping' }).length, 0)
  assert.equal(filterServiceCalendarEvents(events, { workType: 'Shelving' }).length, 0)
  assert.deepEqual(options.at(-1), { value: 'Woodwork', label: 'Woodwork (legacy)' })
})

test('uncategorized and unrecognized events are not silently hidden with initial filters', () => {
  const events = [
    { id: 'legacy', extendedProps: { workTypes: ['WS', 'HW'] } },
    { id: 'unknown', extendedProps: { workTypes: ['Special category'] } },
    { id: 'pending', extendedProps: {} },
  ]
  const options = getServiceWorkTypeFilterOptions(events)

  assert.equal(filterServiceCalendarEvents(events).length, 3)
  assert.equal(options.filter(({ value }) => value === 'Hardware').length, 1)
  assert.deepEqual(options.at(-1), { value: 'Special category', label: 'Special category' })
  assert.deepEqual(filterServiceCalendarEvents(events, { workType: 'Special category' }), [events[1]])
  assert.deepEqual(filterServiceCalendarEvents(events, { workType: 'Hardware' }), [events[0]])
})

test('category filtering combines with technician and status filters and resets to all', () => {
  const events = createServiceCalendarEventsFromRequests(confirmedRequestsForEveryCategory())
  const target = events[0]
  const filters = { workType: 'Exterior Frames', technician: '1', status: 'CONFIRMED' }

  assert.deepEqual(filterServiceCalendarEvents(events, filters), [target])
  assert.deepEqual(filterServiceCalendarEvents(events, { ...filters, technician: '2' }), [])
  assert.deepEqual(filterServiceCalendarEvents(events, { ...filters, status: 'COMPLETED' }), [])
  assert.equal(
    filterServiceCalendarEvents(events, { workType: 'all' }).length,
    serviceWorkTypeOptions.length,
  )
})

test('service appointment statuses map to distinct visual tones', () => {
  assert.equal(getServiceEventTone('SCHEDULED'), 'scheduled')
  assert.equal(getServiceEventTone('CONFIRMED'), 'confirmed')
  assert.equal(getServiceEventTone('OVERDUE'), 'overdue')
  assert.equal(getServiceEventTone('COMPLETED'), 'completed')
  assert.equal(getServiceEventTone('CANCELLED'), 'cancelled')
  assert.equal(getServiceEventTone('AWAITING_CUSTOMER'), 'awaiting')
})

test('service calendar exposes month, week, day and list views (Year removed 2 Dec 2026)', () => {
  assert.deepEqual(
    serviceCalendarViewOptions.map(({ value }) => value),
    ['dayGridMonth', 'timeGridWeek', 'timeGridDay', 'listWeek'],
  )
})

test('the calendar opens in Week and sums up the period shown (package 2, 30 Nov 2026)', () => {
  assert.equal(serviceCalendarInitialView, 'timeGridWeek')
  const event = (requestId, date, status, calendarType = 'CUSTOMER_SERVICE') => ({
    start: `${date}T08:00:00`, extendedProps: { calendarType, requestId, status },
  })
  const events = [
    event(1, '2026-11-30', 'CONFIRMED'),
    event(2, '2026-12-01', 'WORKING'),
    event(3, '2026-12-02', 'COMPLETED'),
    event(4, '2026-12-03', 'CONFIRMED'),
    // One proposal holding two days is one request awaiting the customer.
    event(5, '2026-12-02', 'AWAITING_CUSTOMER'),
    event(5, '2026-12-04', 'AWAITING_CUSTOMER'),
    // Outside the week, and production events, are not counted.
    event(6, '2026-12-07', 'CONFIRMED'),
    event(7, '2026-12-01', 'SCHEDULED', 'PRODUCTION'),
  ]
  const week = { start: '2026-11-30', end: '2026-12-07' }
  const summary = summarizeServicePeriod(events, week)
  assert.deepEqual(summary, { visits: 4, working: 1, completed: 1, awaiting: 1 })
  assert.equal(
    servicePeriodSummaryText(summary, { ...week, viewType: 'timeGridWeek', title: 'Nov 30 – Dec 4, 2026', today: '2026-11-30' }),
    'This week: 4 visits · 1 in progress · 1 completed · 1 awaiting customer',
  )
  // Another period shows its own title; a day shows "Today" while it is today.
  const empty = summarizeServicePeriod(events, { start: '2026-12-14', end: '2026-12-21' })
  assert.equal(
    servicePeriodSummaryText(empty, {
      start: '2026-12-14', end: '2026-12-21', viewType: 'timeGridWeek', title: 'Dec 14 – 18, 2026', today: '2026-11-30',
    }),
    'Dec 14 – 18, 2026: 0 visits',
  )
  const day = { start: '2026-11-30', end: '2026-12-01' }
  assert.equal(
    servicePeriodSummaryText(summarizeServicePeriod(events, day), {
      ...day, viewType: 'timeGridDay', title: 'November 30, 2026', today: '2026-11-30',
    }),
    'Today: 1 visit',
  )
  assert.match(
    servicePeriodSummaryText(summary, { ...week, viewType: 'dayGridMonth', title: 'November 2026', today: '2026-11-30' }),
    /^This month: /,
  )
})

test('calendar views select event density appropriate for their grid', () => {
  assert.equal(getServiceCalendarEventDisplayMode('dayGridMonth'), 'compact')
  assert.equal(getServiceCalendarEventDisplayMode('listWeek'), 'list')
  assert.equal(getServiceCalendarEventDisplayMode('timeGridDay'), 'timed')
  assert.match(getServiceCalendarViewDescription('timeGridWeek'), /two-hour customer window/)
})

test('customer service uses the approved two-hour proposal windows', () => {
  assert.deepEqual(
    serviceCustomerWindowOptions.map(({ start, end, exceptional }) => ({
      start,
      end,
      exceptional,
    })),
    [
      { start: '08:00', end: '10:00', exceptional: false },
      { start: '10:00', end: '12:00', exceptional: false },
      { start: '12:00', end: '14:00', exceptional: false },
    ],
  )
  assert.deepEqual(resolveServiceCustomerWindow('10:30', '11:30'), {
    start: '10:00',
    end: '12:00',
    label: '10:00 AM–12:00 PM',
    exceptional: false,
    derived: true,
  })
})


test('days held by a proposal waiting for the customer appear as tentative events', () => {
  const request = {
    id: 31, requestNumber: 'CS-3049', workType: 'Shelving', contactName: 'Fit Test Customer',
    community: 'Harvest', lotNumber: 'TEST-8', address: '200 Test Court', workflowStage: 'AWAITING_CUSTOMER',
    proposalHolds: [
      { optionNumber: 1, date: '2026-11-25', windowStart: '08:00', windowEnd: '10:00', start: '08:00', end: '08:30', technicianIds: ['82'] },
      { optionNumber: 2, date: '2026-11-30', windowStart: '10:00', windowEnd: '12:00', start: '10:15', end: '10:45', technicianIds: ['83'] },
    ],
  }
  const technicians = [{ id: '82', name: 'Jorge Murillo' }, { id: '83', name: 'Hilario Najera' }]
  const events = createHeldServiceCalendarEvents([request, { id: 32, proposalHolds: [] }, { id: 33 }], technicians)
  assert.deepEqual(events.map((event) => [event.id, event.start, event.end]), [
    ['held-31-1', '2026-11-25T08:00:00', '2026-11-25T10:00:00'],
    ['held-31-2', '2026-11-30T10:00:00', '2026-11-30T12:00:00'],
  ])
  const [first] = events
  assert.equal(first.extendedProps.status, 'AWAITING_CUSTOMER')
  assert.equal(first.extendedProps.technician, 'Jorge Murillo')
  assert.deepEqual([first.extendedProps.proposalOption, first.extendedProps.proposalOptions], [1, 2])
  assert.deepEqual(first.extendedProps.internalSlot, { start: '08:00', end: '08:30' })
  assert.equal(first.extendedProps.appointment, null)
  // They filter like visits: by status and by either technician.
  assert.deepEqual(filterServiceCalendarEvents(events, { status: 'AWAITING_CUSTOMER' }).length, 2)
  assert.deepEqual(filterServiceCalendarEvents(events, { status: 'CONFIRMED' }).length, 0)
  assert.deepEqual(filterServiceCalendarEvents(events, { technician: '83' }).map((event) => event.id), ['held-31-2'])
})

test('the Technician filter keeps the technician chosen when their last visit leaves the Calendar', () => {
  const roster = [{ id: '82', name: 'Jorge Murillo' }, { id: '83', name: 'Hilario Najera' }, { id: '84', name: 'Former Technician' }]
  const visit = (id, people) => ({ id, extendedProps: { assignedTechnicians: people } })
  const events = [visit('a', [roster[0]]), visit('b', [roster[0], roster[1]])]
  const options = (...args) => getServiceTechnicianFilterOptions(...args).map(({ value, label }) => [value, label])
  // Only who has a visit, once each, by name.
  assert.deepEqual(options(events, roster), [['83', 'Hilario Najera'], ['82', 'Jorge Murillo']])
  // Hilario's only visit was cancelled while he was chosen: he stays, so the filter is not blank.
  assert.deepEqual(options([events[0]], roster, '83'), [['83', 'Hilario Najera'], ['82', 'Jorge Murillo']])
  assert.deepEqual(options([events[0]], roster, 'all'), [['82', 'Jorge Murillo']])
  // Also a deactivated technician, and before any visit loads.
  assert.deepEqual(options([], roster, '84'), [['84', 'Former Technician']])
  assert.deepEqual(options([], [], '99'), [['99', 'Unknown technician']])
})

test('the Status filter offers only what a Calendar event can be (H-16)', () => {
  const window = { date: '2026-10-14', start: '08:00', end: '10:00' }
  const visits = createServiceCalendarEventsFromRequests(['CONFIRMED', 'WORKING', 'COMPLETED', 'AWAITING_CUSTOMER', 'CANCELLED', 'NEEDS_REVIEW']
    .map((workflowStage, index) => ({ id: `request-${index}`, workType: 'Doors', workflowStage, customerWindow: window })))
  const held = { ...visits[0], id: 'held-1', extendedProps: { ...visits[0].extendedProps, status: 'AWAITING_CUSTOMER' } }
  const events = [...visits, held]
  const statuses = new Set(events.map((event) => event.extendedProps.status))
  assert.deepEqual(serviceCalendarStatusFilterOptions.map(({ value, label }) => [value, label]), [
    ['CONFIRMED', 'Confirmed'], ['AWAITING_CUSTOMER', 'Awaiting customer'], ['WORKING', 'In progress'], ['COMPLETED', 'Completed'],
  ])
  // Every option finds what it names, and every status an event can have is an option.
  for (const { value } of serviceCalendarStatusFilterOptions) {
    assert.ok(filterServiceCalendarEvents(events, { status: value }).length > 0, value)
  }
  assert.deepEqual([...statuses].sort(), serviceCalendarStatusFilterOptions.map(({ value }) => value).sort())
})

test('the Month view knows how many weeks it shows, so they fill the calendar', () => {
  const day = (year, month, date) => new Date(year, month - 1, date)
  // February 2027 starts on a Monday: four weeks, with weekends (Mon 1 to Sun 28) and without.
  assert.equal(countCalendarWeeks(day(2027, 2, 1), day(2027, 3, 1)), 4)
  assert.equal(countCalendarWeeks(day(2027, 2, 1), day(2027, 2, 27)), 4)
  assert.equal(countCalendarWeeks(day(2026, 11, 30), day(2027, 1, 2)), 5)
  assert.equal(countCalendarWeeks(day(2027, 4, 26), day(2027, 6, 7)), 6)
  // November has a day of 25 hours, and March one of 23.
  const hour = 3_600_000
  assert.equal(countCalendarWeeks(new Date(0), new Date(42 * 24 * hour + hour)), 6)
  assert.equal(countCalendarWeeks(new Date(0), new Date(35 * 24 * hour - hour)), 5)
})
