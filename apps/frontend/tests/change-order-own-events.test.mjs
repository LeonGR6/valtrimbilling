import assert from 'node:assert/strict'
import test from 'node:test'
import {
  calendarEventId,
  calendarEventPath,
  canScheduleChangeOrderEvents,
  describeEventCount,
  describeEventLots,
  eventCreatedNotice,
  eventDateParts,
  eventDayDistance,
  eventWorkByScope,
  eventProblems,
  groupText,
  isOtherLine,
  isSchedulable,
  lineLabel,
  linesNeedingEvent,
  lotsByPlace,
  parseCalendarEventParam,
  toCalendarEvent,
  toChangeOrderEvent,
  toCreateEventRpc,
  toUpdateEventRpc,
  todayKey,
} from '../src/features/change-orders/services/changeOrderEventRecord.js'

const overviewRow = (extra = {}) => ({
  id: 9,
  change_order_id: 5,
  change_order_number: 'CO-0005',
  po_co_number: '1277447-000',
  change_order_status: 'APPROVED',
  job_id: 3,
  job_code: '1295',
  community: 'Indigo',
  builder_id: 2,
  builder_name: 'Olson',
  scheduled_date: '2026-11-26',
  note: 'Bring the ladder',
  created_at: '2026-11-12T10:00:00Z',
  updated_at: '2026-11-12T10:00:00Z',
  lots: [
    { line_id: 101, lot_id: 11, phase_code: '2', building: '1', lot_number: '1', plan_code: 'A', scope_of_work: 'Attic ladder' },
    { line_id: 102, lot_id: 12, phase_code: '2', building: '1', lot_number: '2', plan_code: 'A', scope_of_work: 'Attic ladder' },
    { line_id: 103, lot_id: 13, phase_code: '2', building: '1', lot_number: '3', plan_code: 'B', scope_of_work: 'Attic ladder' },
  ],
  ...extra,
})

test('only Admin, Project Management, Scheduling and Extra / Change Orders schedule, and only an approved Extra / CO', () => {
  for (const role of ['ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING', 'CHANGE_ORDERS']) {
    assert.equal(canScheduleChangeOrderEvents(role), true, role)
  }
  assert.equal(canScheduleChangeOrderEvents(['READ_ONLY', 'CHANGE_ORDERS']), true)
  for (const role of ['ACCOUNTING', 'DRAW_INVOICE', 'READ_ONLY', 'FIELD', undefined]) {
    assert.equal(canScheduleChangeOrderEvents(role), false, String(role))
  }
  assert.equal(isSchedulable('APPROVED'), true)
  for (const status of ['DRAFT', 'PENDING', 'CANCELLED']) assert.equal(isSchedulable(status), false, status)
})

test('a row of the overview is read with its Lots', () => {
  const event = toChangeOrderEvent(overviewRow())
  assert.equal(event.changeOrderNumber, 'CO-0005')
  assert.equal(event.date, '2026-11-26')
  assert.deepEqual(event.lots[0], {
    lineId: 101, lotId: 11, isPlace: false, phase: '2', building: '1', lot: '1', plan: 'A', location: '', scope: 'Attic ladder',
  })
  assert.equal(toChangeOrderEvent(overviewRow({ note: null, lots: null })).note, '')
  assert.deepEqual(toChangeOrderEvent(overviewRow({ lots: null })).lots, [])
})

test('the Lots read by Phase / Building, with their ranges', () => {
  const event = toChangeOrderEvent(overviewRow())
  assert.equal(describeEventLots(event.lots), 'Phase 2, Building 1: Lots 1–3')
  const mixed = [...event.lots, { phase: '3', building: '', lot: '7' }]
  assert.deepEqual(lotsByPlace(mixed), [
    { place: 'Phase 2, Building 1', lots: '1–3', count: 3 },
    { place: 'Phase 3', lots: '7', count: 1 },
  ])
  assert.equal(describeEventLots(mixed), 'Phase 2, Building 1: Lots 1–3 · Phase 3: Lot 7')
})

test('a line needs an event of its own when it is not tied to EXT, DM or HW and is in no event yet, with or without a Lot', () => {
  const lines = [
    { id: 101, isPlace: false, lot: '1', billingEvent: null },
    { id: 102, isPlace: false, lot: '2', billingEvent: 'DM' },
    { id: 103, isPlace: false, lot: '3', billingEvent: null },
    { id: 104, isPlace: true, lot: '', location: 'Sales Office', billingEvent: null },
    // Charged with the DM of a Phase: it does not need its own.
    { id: 105, isPlace: true, lot: '', location: 'Restroom', billingEvent: 'DM' },
  ]
  const events = [{ lots: [{ lineId: 101 }] }]
  assert.deepEqual(linesNeedingEvent(lines, events).map((line) => line.id), [103, 104])
  assert.deepEqual(linesNeedingEvent(lines, []).map((line) => line.id), [101, 103, 104])
  // Once the line without a Lot is in an event, it waits no more.
  assert.deepEqual(linesNeedingEvent(lines, [{ lots: [{ lineId: 101 }, { lineId: 104 }] }]).map((line) => line.id), [103])
})

test('a line without a Lot is read with its place, and named by it everywhere', () => {
  const event = toChangeOrderEvent(overviewRow({
    lots: [
      ...overviewRow().lots,
      { line_id: 104, lot_id: null, phase_code: null, building: null, lot_number: null, plan_code: null, location: 'Sales Office', scope_of_work: 'Baseboards' },
      { line_id: 105, lot_id: null, phase_code: null, building: null, lot_number: null, plan_code: null, location: 'Lot 45', scope_of_work: 'Attic ladder' },
    ],
  }))
  assert.deepEqual(event.lots[3], {
    lineId: 104, lotId: null, isPlace: true, phase: '', building: '', lot: '', plan: '', location: 'Sales Office', scope: 'Baseboards',
  })
  assert.equal(isOtherLine(event.lots[3]), true)
  assert.equal(isOtherLine(event.lots[0]), false)
  assert.deepEqual([lineLabel(event.lots[0]), lineLabel(event.lots[3]), lineLabel(event.lots[4])], ['Lot 1', 'Sales Office', 'Lot 45'])

  // The lines without a Lot are one group, last, with their places as written.
  assert.deepEqual(lotsByPlace(event.lots), [
    { place: 'Phase 2, Building 1', lots: '1–3', count: 3 },
    { place: 'Other lines', lots: 'Sales Office, Lot 45', count: 2, other: true },
  ])
  assert.deepEqual(lotsByPlace(event.lots).map(groupText), ['Lots 1–3', 'Sales Office, Lot 45'])
  assert.equal(describeEventLots(event.lots), 'Phase 2, Building 1: Lots 1–3 · Sales Office, Lot 45')
  assert.equal(describeEventLots(event.lots.slice(3)), 'Sales Office, Lot 45')
  assert.equal(describeEventLots([{ phase: '', building: '', lot: '7' }, event.lots[3]]), 'Lot 7 · Sales Office')
  assert.equal(describeEventLots([]), '')
  // The same for the lines of an Extra / CO, which say `isPlace`.
  assert.equal(describeEventLots([{ isPlace: true, lot: '', location: 'Restroom', phase: '', building: '' }]), 'Restroom')

  // On the Calendar its place is in the text, never among the Lot numbers, and it does not hide the Phase.
  const calendarEvent = toCalendarEvent(event)
  assert.deepEqual(calendarEvent.extendedProps.lotNumbers, ['1', '2', '3'])
  assert.equal(calendarEvent.extendedProps.lotsText, 'Phase 2, Building 1: Lots 1–3 · Sales Office, Lot 45')
  assert.deepEqual([calendarEvent.extendedProps.phase, calendarEvent.extendedProps.building], ['Phase 2', 'Building 1'])
  const onlyPlaces = toCalendarEvent(toChangeOrderEvent(overviewRow({
    lots: [{ line_id: 104, lot_id: null, location: 'Sales Office', scope_of_work: 'Baseboards' }],
  })))
  assert.deepEqual(onlyPlaces.extendedProps.lotNumbers, [])
  assert.equal(onlyPlaces.extendedProps.lotsText, 'Sales Office')
  assert.deepEqual([onlyPlaces.extendedProps.phase, onlyPlaces.extendedProps.building], ['', ''])
  assert.equal(
    eventCreatedNotice(toChangeOrderEvent(overviewRow({ lots: [{ line_id: 104, lot_id: null, location: 'Sales Office' }] }))),
    'CO event created for Sales Office on Thu, Nov 26, 2026. It is on the Production Calendar.',
  )
})

test('an event needs Lots, a date not before today and a note up to 500 characters', () => {
  const today = '2026-11-12'
  assert.deepEqual(eventProblems({ date: '', note: '', lineIds: [] }, { today }).map((p) => p.field), ['lines', 'date'])
  assert.equal(eventProblems({ date: today, note: '', lineIds: [] }, { today })[0].message, 'Choose at least one Lot or line for the event.')
  assert.deepEqual(eventProblems({ date: '2026-11-11', note: '', lineIds: ['1'] }, { today }).map((p) => p.message), [
    'The date cannot be before today.',
  ])
  assert.deepEqual(eventProblems({ date: today, note: 'x'.repeat(501), lineIds: ['1'] }, { today }).map((p) => p.field), ['note'])
  assert.deepEqual(eventProblems({ date: today, note: '', lineIds: ['1'] }, { today }), [])
  // Changing one: no Lots are asked, and a date already saved may stay in the past.
  assert.deepEqual(eventProblems({ date: '2026-11-01', note: '' }, { creating: false, today, savedDate: '2026-11-01' }), [])
  assert.equal(eventProblems({ date: '2026-11-02', note: '' }, { creating: false, today, savedDate: '2026-11-01' }).length, 1)
})

test('the arguments of the database functions', () => {
  assert.deepEqual(toCreateEventRpc('5', { date: '2026-11-26', note: '  Ladder ', lineIds: ['101', '103'] }), {
    p_change_order_id: 5, p_scheduled_date: '2026-11-26', p_line_ids: [101, 103], p_note: 'Ladder',
  })
  assert.deepEqual(toUpdateEventRpc(9, { date: '2026-11-27', note: '   ' }), {
    p_event_id: 9, p_scheduled_date: '2026-11-27', p_note: null,
  })
})

test('what is said once it is created, and the link to the Calendar', () => {
  const event = toChangeOrderEvent(overviewRow())
  assert.equal(
    eventCreatedNotice(event),
    'CO event created for Phase 2, Building 1: Lots 1–3 on Thu, Nov 26, 2026. It is on the Production Calendar.',
  )
  assert.equal(calendarEventPath(9), '/calendar?coEvent=9')
  assert.equal(parseCalendarEventParam('9'), 9)
  assert.equal(parseCalendarEventParam('x9'), null)
  assert.equal(parseCalendarEventParam(null), null)
  assert.equal(todayKey(new Date(2026, 0, 5)), '2026-01-05')
})

test('on the Calendar it is a green all-day event that cannot be dragged and the filters can read', () => {
  const calendarEvent = toCalendarEvent(toChangeOrderEvent(overviewRow()))
  assert.equal(calendarEvent.id, calendarEventId(9))
  assert.equal(calendarEvent.start, '2026-11-26')
  assert.equal(calendarEvent.allDay, true)
  assert.equal(calendarEvent.startEditable, false)
  assert.deepEqual(
    [calendarEvent.extendedProps.activityType, calendarEvent.extendedProps.builder, calendarEvent.extendedProps.community,
      calendarEvent.extendedProps.jobId, calendarEvent.extendedProps.phase, calendarEvent.extendedProps.building],
    ['CHANGE_ORDER', 'Olson', 'Indigo', 3, 'Phase 2', 'Building 1'],
  )
  // Lots in several places: no single Phase / Building.
  const spread = toCalendarEvent(toChangeOrderEvent(overviewRow({
    lots: [...overviewRow().lots, { line_id: 104, lot_id: 14, phase_code: '3', building: null, lot_number: '7' }],
  })))
  assert.deepEqual([spread.extendedProps.phase, spread.extendedProps.building], ['', ''])
  assert.equal(spread.extendedProps.lotsText, 'Phase 2, Building 1: Lots 1–3 · Phase 3: Lot 7')
})

test('the drawer says how far the day is, across months and summer time', () => {
  assert.equal(eventDayDistance('2026-12-03', '2026-12-03'), 'Today')
  assert.equal(eventDayDistance('2026-12-04', '2026-12-03'), 'Tomorrow')
  assert.equal(eventDayDistance('2026-12-02', '2026-12-03'), 'Yesterday')
  assert.equal(eventDayDistance('2026-12-16', '2026-12-03'), 'In 13 days')
  assert.equal(eventDayDistance('2026-11-30', '2026-12-03'), '3 days ago')
  assert.equal(eventDayDistance('2027-03-20', '2027-03-10'), 'In 10 days')
  assert.equal(eventDayDistance('2027-01-01', '2026-12-31'), 'Tomorrow')
  assert.equal(eventDayDistance('', '2026-12-03'), '')
  assert.equal(eventDayDistance('12/16/2026', '2026-12-03'), '')
})

test('the date leaf of the drawer: month, day and the whole date', () => {
  assert.deepEqual(eventDateParts('2026-12-16'), { month: 'DEC', day: '16', long: 'Wednesday, December 16, 2026' })
  assert.deepEqual(eventDateParts('2027-01-05'), { month: 'JAN', day: '5', long: 'Tuesday, January 5, 2027' })
  assert.equal(eventDateParts(''), null)
  assert.equal(eventDateParts(null), null)
})

test('what an event holds, counted', () => {
  const event = toChangeOrderEvent(overviewRow())
  assert.equal(describeEventCount(event.lots), '3 Lots')
  assert.equal(describeEventCount(event.lots.slice(0, 1)), '1 Lot')
  const office = { lineId: 9, isPlace: true, lot: '', location: 'Sales Office' }
  assert.equal(describeEventCount([...event.lots.slice(0, 1), office, { ...office, lineId: 10 }]), '1 Lot · 2 other lines')
  assert.equal(describeEventCount([office]), '1 other line')
  assert.equal(describeEventCount([]), '')
})

test('the work of an event goes by Scope of Work, with its Lots by place and its Plan types', () => {
  const event = toChangeOrderEvent(overviewRow())
  const lots = [
    ...event.lots,
    { lineId: 104, isPlace: false, phase: '3', building: '', lot: '7', plan: 'A', location: '', scope: '  Door stop  ' },
    { lineId: 105, isPlace: false, phase: '3', building: '', lot: '8', plan: '', location: '', scope: '' },
    { lineId: 106, isPlace: true, phase: '', building: '', lot: '', plan: '', location: 'Sales Office', scope: 'Attic ladder' },
  ]
  assert.deepEqual(eventWorkByScope(lots), [
    {
      scope: 'Attic ladder',
      places: [
        { place: 'Phase 2, Building 1', lots: '1–3', count: 3 },
        { place: 'Other lines', lots: 'Sales Office', count: 1, other: true },
      ],
      plans: ['A', 'B'],
      count: 4,
    },
    { scope: 'Door stop', places: [{ place: 'Phase 3', lots: '7', count: 1 }], plans: ['A'], count: 1 },
    { scope: '', places: [{ place: 'Phase 3', lots: '8', count: 1 }], plans: [], count: 1 },
  ])
  assert.deepEqual(eventWorkByScope([]), [])
})
