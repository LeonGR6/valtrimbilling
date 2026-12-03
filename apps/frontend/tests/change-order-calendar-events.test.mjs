import assert from 'node:assert/strict'
import test from 'node:test'
import {
  OWN_EVENT,
  businessDaysLeftText,
  businessDaysText,
  evaluateLots,
  groupEvaluations,
  isCalendarEvent,
  linkedEvents,
  summarizeEvaluations,
  toLotEvent,
  groupLotsByRecord,
  lotEventChooser,
  needsCalendar,
  planEventOf,
  setLotEvents,
  evaluatePlaces,
  linkedPlaces,
  listEventRecords,
  placeLinkKey,
  placeOfferTies,
  placesNeedCalendar,
  recordEvent,
} from '../src/features/change-orders/utils/calendarEvents.js'
import { phaseOptions, placeEventLine } from '../src/features/change-orders/utils/eventText.js'

// Indigo 1295, Phase 2: three buildings, each with its own date for the event.
const row = (lotId, lot, recordId, building) => ({
  lotId: String(lotId), lot: String(lot), recordId: String(recordId), phase: 'Phase 2', building,
})
const rows = [
  row(1, 1, 10, 'Building 1'), row(2, 2, 10, 'Building 1'), row(3, 3, 10, 'Building 1'),
  row(7, 7, 11, 'Building 2'), row(8, 8, 11, 'Building 2'),
  row(14, 14, 12, 'Building 3'),
]
const event = (lotId, type, date, status, extra = {}) => ({
  lotId: String(lotId), type, date, owner: 'SUPERVISOR', status, businessDays: 0, ...extra,
})
const events = [
  event(1, 'DM', '2026-12-01', 'AVAILABLE'), event(2, 'DM', '2026-12-01', 'AVAILABLE'),
  event(3, 'DM', '2026-12-08', 'AVAILABLE'),
  event(7, 'DM', '2026-11-09', 'TOO_CLOSE', { businessDays: 2 }), event(8, 'DM', '2026-11-09', 'TOO_CLOSE', { businessDays: 2 }),
  event(14, 'DM', '2026-08-27', 'PASSED'),
  event(1, 'EXT', '2026-06-22', 'PASSED'),
]

test('the rows of the database become events with the lot id as text', () => {
  assert.deepEqual(toLotEvent({
    lot_id: 41, event_type: 'DM', event_date: '2026-09-22', date_owner: 'TENTATIVE',
    event_status: 'TOO_CLOSE', business_days: 3,
  }), { lotId: '41', type: 'DM', date: '2026-09-22', owner: 'TENTATIVE', status: 'TOO_CLOSE', businessDays: 3 })
  assert.equal(toLotEvent({ lot_id: 1, event_type: 'HW', event_date: '2026-10-09', event_status: 'PASSED' }).owner, '')
})

test('EXT, DM and HW are Calendar events; "Own CO event" is not', () => {
  for (const value of ['EXT', 'DM', 'HW']) assert.equal(isCalendarEvent(value), true, value)
  for (const value of [OWN_EVENT, 'SHUTTER', '', undefined]) assert.equal(isCalendarEvent(value), false, String(value))
  assert.equal(OWN_EVENT, 'NONE')
})

test('with "Own CO event" every lot needs an event of its own and none is tied', () => {
  const evaluations = evaluateLots(rows, { chargeEvent: OWN_EVENT, events })
  assert.equal(evaluations.length, 6)
  assert.equal(evaluations.every((item) => item.status === 'OWN' && !item.linked && item.event === OWN_EVENT), true)
  assert.deepEqual(linkedEvents(evaluations), {})
  assert.deepEqual(summarizeEvaluations(evaluations), { total: 6, linked: 0, own: 6 })
})

test('each lot is evaluated for the event chosen: far away can be charged, close or gone cannot', () => {
  const byLot = Object.fromEntries(
    evaluateLots(rows, { chargeEvent: 'DM', events }).map((item) => [item.row.lotId, item]),
  )

  assert.deepEqual([byLot[1].status, byLot[1].linked, byLot[1].date], ['AVAILABLE', true, '2026-12-01'])
  assert.deepEqual([byLot[7].status, byLot[7].linked, byLot[7].businessDays], ['TOO_CLOSE', false, 2])
  assert.deepEqual([byLot[14].status, byLot[14].linked], ['PASSED', false])
})

test('a lot with no such event on the Calendar is "not scheduled" and is not tied', () => {
  // Only Lot 1 has an EXT event, and it has passed; the rest have none.
  const byLot = Object.fromEntries(
    evaluateLots(rows, { chargeEvent: 'EXT', events }).map((item) => [item.row.lotId, item]),
  )

  assert.deepEqual([byLot[1].status, byLot[1].linked], ['PASSED', false])
  assert.deepEqual([byLot[2].status, byLot[2].linked, byLot[2].date], ['NOT_SCHEDULED', false, ''])
  assert.equal(evaluateLots(rows, { chargeEvent: 'HW', events }).every((item) => item.status === 'NOT_SCHEDULED'), true)
})

test('only the lots that are far enough are sent as charged with the event', () => {
  const evaluations = evaluateLots(rows, { chargeEvent: 'DM', events })

  assert.deepEqual(linkedEvents(evaluations), { 1: 'DM', 2: 'DM', 3: 'DM' })
  assert.deepEqual(summarizeEvaluations(evaluations), { total: 6, linked: 3, own: 3 })
})

test('a tie saved before is kept when its date has since moved close or gone, and is sent again', () => {
  const savedLinks = {
    7: { event: 'DM', date: '2026-11-20' },
    14: { event: 'DM', date: '2026-08-27' },
    8: { event: 'HW', date: '2026-11-20' },
  }
  const byLot = Object.fromEntries(
    evaluateLots(rows, { chargeEvent: 'DM', events, savedLinks }).map((item) => [item.row.lotId, item]),
  )

  assert.deepEqual([byLot[7].linked, byLot[7].kept, byLot[7].status], [true, true, 'TOO_CLOSE'])
  assert.deepEqual([byLot[14].linked, byLot[14].kept, byLot[14].status], [true, true, 'PASSED'])
  // A tie to another event is not a tie to this one.
  assert.deepEqual([byLot[8].linked, byLot[8].kept], [false, false])
  // A lot that can be charged is not "kept": it is just available.
  assert.deepEqual([byLot[1].linked, byLot[1].kept], [true, false])
})

test('a saved tie whose event left the Calendar is kept with the date it had', () => {
  const [lot] = evaluateLots([row(5, 5, 10, 'Building 1')], {
    chargeEvent: 'DM',
    events,
    savedLinks: { 5: { event: 'DM', date: '2026-09-22' } },
  })

  assert.deepEqual([lot.status, lot.linked, lot.kept, lot.date], ['NOT_SCHEDULED', true, true, '2026-09-22'])
})

test('lots are grouped by Phase / Building, and by date inside it, with their ranges', () => {
  const groups = groupEvaluations(evaluateLots(rows, { chargeEvent: 'DM', events }))

  assert.deepEqual(groups.map((group) => group.label), [
    'Phase 2, Building 1', 'Phase 2, Building 2', 'Phase 2, Building 3',
  ])
  // Building 1 has the event on two dates: each with its own lots, earliest first.
  assert.deepEqual(groups[0].parts.map((part) => [part.date, part.lotText, part.status]), [
    ['2026-12-01', '1, 2', 'AVAILABLE'],
    ['2026-12-08', '3', 'AVAILABLE'],
  ])
  assert.deepEqual(groups[1].parts.map((part) => [part.lotText, part.status, part.businessDays]), [['7, 8', 'TOO_CLOSE', 2]])
  assert.deepEqual(groups[2].parts.map((part) => [part.lotText, part.status]), [['14', 'PASSED']])
})

test('three or more whole lots in a row read as a range, and lots with no date come last', () => {
  const many = Array.from({ length: 6 }, (_, index) => row(index + 1, index + 1, 10, 'Building 1'))
  const manyEvents = [1, 2, 3, 4].map((id) => event(id, 'DM', '2026-12-01', 'AVAILABLE'))
  const [group] = groupEvaluations(evaluateLots(many, { chargeEvent: 'DM', events: manyEvents }))

  assert.deepEqual(group.parts.map((part) => [part.lotText, part.status, part.count]), [
    ['1–4', 'AVAILABLE', 4],
    ['5, 6', 'NOT_SCHEDULED', 2],
  ])
})

test('business days are said in singular and plural', () => {
  assert.equal(businessDaysText(1), '1 business day')
  assert.equal(businessDaysText(3), '3 business days')
  assert.equal(businessDaysText(0), '0 business days')
})

test('what is left before a close event is said in business days', () => {
  assert.equal(businessDaysLeftText(3), '3 business days left')
  assert.equal(businessDaysLeftText(1), '1 business day left')
  assert.equal(businessDaysLeftText(0), 'No business days left')
})

test('a Lot follows its own event, else its Plan (Specific Plan Types only), else the one for every Lot', () => {
  const planRows = [
    { lotId: '1', planId: '7' }, { lotId: '2', planId: '7' }, { lotId: '3', planId: '8' }, { lotId: '4', planId: null },
  ]
  const values = {
    chargeEvent: 'DM',
    eventByLot: { 2: 'HW' },
    planRules: { 7: { scope: 'x', amount: '1', event: 'EXT' }, 8: { scope: 'y', amount: '1' } },
  }
  const byPlan = lotEventChooser({ ...values, coverageMode: 'plans' })
  assert.deepEqual(planRows.map(byPlan), ['EXT', 'HW', 'DM', 'DM'])
  // The Plans only count with Specific Plan Types.
  const byLot = lotEventChooser({ ...values, coverageMode: 'lots' })
  assert.deepEqual(planRows.map(byLot), ['DM', 'HW', 'DM', 'DM'])
  assert.equal(lotEventChooser()(planRows[0]), OWN_EVENT)
  assert.equal(planEventOf(values.planRules, '7', 'DM'), 'EXT')
  assert.equal(planEventOf(values.planRules, '8', 'DM'), 'DM')
})

test('each lot is evaluated with its own event, and mixed choices are sent each with its event', () => {
  const chosen = { 1: 'DM', 2: OWN_EVENT, 7: 'DM', 14: 'EXT' }
  const evaluations = evaluateLots(rows, { eventOf: (row) => chosen[row.lotId] ?? OWN_EVENT, events })
  const byLot = Object.fromEntries(evaluations.map((item) => [item.row.lotId, item]))

  assert.deepEqual([byLot[1].event, byLot[1].status, byLot[1].linked], ['DM', 'AVAILABLE', true])
  assert.deepEqual([byLot[2].event, byLot[2].status, byLot[2].linked], [OWN_EVENT, 'OWN', false])
  assert.deepEqual([byLot[7].status, byLot[7].linked], ['TOO_CLOSE', false])
  // Lot 14 has no EXT event: its PASSED DM does not count for EXT.
  assert.deepEqual([byLot[14].event, byLot[14].status], ['EXT', 'NOT_SCHEDULED'])
  assert.deepEqual(linkedEvents(evaluations), { 1: 'DM' })
  assert.equal(needsCalendar(rows, (row) => chosen[row.lotId] ?? OWN_EVENT), true)
  assert.equal(needsCalendar(rows, () => OWN_EVENT), false)
})

test('a Lot set to what it follows anyway keeps nothing of its own', () => {
  const followed = () => 'DM'
  assert.deepEqual(setLotEvents({ 1: 'HW', 2: 'EXT' }, ['1', '3'], 'DM', followed), { 2: 'EXT' })
  assert.deepEqual(setLotEvents({}, ['1', '3'], OWN_EVENT, followed), { 1: OWN_EVENT, 3: OWN_EVENT })
})

test('lots are listed one by one by Phase / Building, with the event they all share or none', () => {
  const evaluations = evaluateLots(rows, { eventOf: (row) => (row.lotId === '8' ? OWN_EVENT : 'DM'), events })
  const groups = groupLotsByRecord(evaluations)
  assert.deepEqual(groups.map((group) => [group.label, group.items.length, group.event]), [
    ['Phase 2, Building 1', 3, 'DM'],
    ['Phase 2, Building 2', 2, ''],
    ['Phase 2, Building 3', 1, 'DM'],
  ])
})

test('a Phase shows when its EXT, DM and HW are, and whether the three passed', async () => {
  const { recordEventDates } = await import('../src/features/change-orders/utils/calendarEvents.js')
  const ev = (lotId, type, date, status) => ({ lotId, type, date, status, owner: '', businessDays: 0 })
  const split = recordEventDates(['1', '2'], [
    ev('1', 'EXT', '2026-09-22', 'PASSED'), ev('2', 'EXT', '2026-09-29', 'PASSED'),
    ev('1', 'DM', '2026-10-03', 'PASSED'), ev('2', 'DM', '2026-10-03', 'AVAILABLE'),
  ])
  assert.deepEqual(split.dates, [
    { type: 'EXT', from: '2026-09-22', to: '2026-09-29', passed: true },
    { type: 'DM', from: '2026-10-03', to: '2026-10-03', passed: false },
    { type: 'HW', from: '', to: '', passed: false },
  ])
  assert.equal(split.allPassed, false)

  const all = recordEventDates(['1'], [
    ev('1', 'EXT', '2026-09-22', 'PASSED'), ev('1', 'DM', '2026-10-03', 'PASSED'), ev('1', 'HW', '2026-11-03', 'PASSED'),
  ])
  assert.equal(all.allPassed, true)
  // A Lot of the Phase without the event is not "passed".
  assert.equal(recordEventDates(['1', '2'], [
    ev('1', 'EXT', '2026-09-22', 'PASSED'), ev('1', 'DM', '2026-10-03', 'PASSED'), ev('1', 'HW', '2026-11-03', 'PASSED'),
  ]).allPassed, false)
})

// Lines without a Lot ---------------------------------------------------------------------------------------

test('the Phases / Buildings a line without a Lot can go with are the records of the Job that have Lots', () => {
  assert.deepEqual(listEventRecords(rows), [
    { id: '10', label: 'Phase 2, Building 1', lotIds: ['1', '2', '3'] },
    { id: '11', label: 'Phase 2, Building 2', lotIds: ['7', '8'] },
    { id: '12', label: 'Phase 2, Building 3', lotIds: ['14'] },
  ])
  assert.deepEqual(listEventRecords([{ lotId: '5', recordId: '9', phase: '', building: '' }]), [
    { id: '9', label: 'No phase', lotIds: ['5'] },
  ])
  assert.deepEqual(listEventRecords(), [])
})

test('the event of a Phase / Building is the earliest one among its Lots', () => {
  // Building 1 has DM on Dec 1 (Lots 1, 2) and Dec 8 (Lot 3).
  assert.equal(recordEvent(['1', '2', '3'], 'DM', events).date, '2026-12-01')
  assert.equal(recordEvent(['3'], 'DM', events).date, '2026-12-08')
  assert.equal(recordEvent(['1', '2', '3'], 'EXT', events).status, 'PASSED')
  assert.equal(recordEvent(['1', '2', '3'], 'HW', events), null)
  assert.equal(recordEvent([], 'DM', events), null)
})

const records = listEventRecords(rows)
const placeLine = (id, extra = {}) => ({ id, location: `Place ${id}`, scope: 'x', amount: '1', ...extra })

test('a line without a Lot follows the event of the Phase / Building chosen for it, like a Lot', () => {
  const evaluations = evaluatePlaces([
    placeLine(1),
    placeLine(2, { event: OWN_EVENT, phaseId: '10' }),
    placeLine(3, { event: 'DM', phaseId: '10' }),
    placeLine(4, { event: 'DM', phaseId: '11' }),
    placeLine(5, { event: 'DM', phaseId: '12' }),
    placeLine(6, { event: 'HW', phaseId: '10' }),
    placeLine(7, { event: 'DM' }),
    placeLine(8, { event: 'DM', phaseId: '999' }),
  ], { records, events })

  assert.deepEqual(evaluations.map((item) => [item.place.id, item.event, item.status, item.date, item.linked]), [
    // Nothing chosen, or "Own CO event": an event of its own, and no Phase.
    [1, OWN_EVENT, 'OWN', '', false],
    [2, OWN_EVENT, 'OWN', '', false],
    [3, 'DM', 'AVAILABLE', '2026-12-01', true],
    [4, 'DM', 'TOO_CLOSE', '2026-11-09', false],
    [5, 'DM', 'PASSED', '2026-08-27', false],
    [6, 'HW', 'NOT_SCHEDULED', '', false],
    // EXT, DM or HW with no Phase, or with one the Job does not have: it cannot be saved like that.
    [7, 'DM', 'NO_PHASE', '', false],
    [8, 'DM', 'NO_PHASE', '', false],
  ])
  assert.equal(evaluations[1].phaseId, '')
  assert.equal(evaluations[3].businessDays, 2)
  assert.deepEqual(linkedPlaces(evaluations), { 3: { event: 'DM', phaseId: '10' } })
  assert.equal(evaluatePlaces().length, 0)
})

test('a tie a line without a Lot already had is kept when the event moved closer, by Phase and event', () => {
  assert.equal(placeLinkKey('11', 'DM'), '11|DM')
  const savedPlaceLinks = { '11|DM': { date: '2026-11-20' }, '999|HW': { date: '2026-10-01' } }
  const evaluations = evaluatePlaces([
    placeLine(1, { event: 'DM', phaseId: '11' }),
    // Another line on the same Phase and event: the same tie.
    placeLine(2, { event: 'DM', phaseId: '11' }),
    // Another event of that Phase is a new tie.
    placeLine(3, { event: 'EXT', phaseId: '11' }),
    // Saved with a Phase that is no longer on the Sequence Sheet: kept, with the date it had.
    placeLine(4, { event: 'HW', phaseId: '999' }),
  ], { records, events, savedPlaceLinks })

  assert.deepEqual(evaluations.map((item) => [item.status, item.kept, item.linked, item.date]), [
    ['TOO_CLOSE', true, true, '2026-11-09'],
    ['TOO_CLOSE', true, true, '2026-11-09'],
    ['NOT_SCHEDULED', false, false, ''],
    ['NOT_SCHEDULED', true, true, '2026-10-01'],
  ])
  assert.deepEqual(linkedPlaces(evaluations), {
    1: { event: 'DM', phaseId: '11' }, 2: { event: 'DM', phaseId: '11' }, 4: { event: 'HW', phaseId: '999' },
  })
})

test('the Calendar is needed as soon as a line without a Lot chooses EXT, DM or HW', () => {
  assert.equal(placesNeedCalendar([placeLine(1), placeLine(2, { event: OWN_EVENT })]), false)
  assert.equal(placesNeedCalendar([placeLine(1), placeLine(2, { event: 'HW' })]), true)
  assert.equal(placesNeedCalendar(), false)
})

test('a new tie of a line without a Lot is something to tell Scheduling, a saved one is not', () => {
  const evaluations = evaluatePlaces([
    placeLine(1, { event: 'DM', phaseId: '10' }),
    placeLine(2, { event: 'DM', phaseId: '11' }),
    placeLine(3, { event: 'DM', phaseId: '12' }),
  ], { records, events, savedPlaceLinks: { '11|DM': { date: '2026-11-20' } } })

  assert.deepEqual(placeOfferTies(evaluations, { '11|DM': { date: '2026-11-20' } }), {
    links: { 'place:10|DM': 'DM', 'place:11|DM': 'DM' },
    savedLinks: { 'place:11|DM': { event: 'DM' } },
  })
  assert.deepEqual(placeOfferTies(), { links: {}, savedLinks: {} })
})

test('what the screen says about the event of a line without a Lot', () => {
  const [own, available, close, passed, none, noPhase] = evaluatePlaces([
    placeLine(1),
    placeLine(2, { event: 'DM', phaseId: '10' }),
    placeLine(3, { event: 'DM', phaseId: '11' }),
    placeLine(4, { event: 'DM', phaseId: '12' }),
    placeLine(5, { event: 'HW', phaseId: '10' }),
    placeLine(6, { event: 'EXT' }),
  ], { records, events })

  assert.equal(placeEventLine(own), 'Its own event, scheduled once approved')
  assert.match(placeEventLine(available), /^DM on Tue, Dec 1, 2026/)
  assert.match(placeEventLine(close), /^DM on Mon, Nov 9, 2026 · 2 business days left · needs an event of its own$/)
  assert.match(placeEventLine(passed), /^DM was on Thu, Aug 27, 2026 · needs an event of its own$/)
  assert.equal(placeEventLine(none), 'HW is not on the Calendar · needs an event of its own')
  assert.equal(placeEventLine(noPhase), 'Choose the Phase / Building whose EXT it goes with')
  const [kept] = evaluatePlaces([placeLine(1, { event: 'DM', phaseId: '11' })], {
    records, events, savedPlaceLinks: { '11|DM': { date: '2026-11-20' } },
  })
  assert.match(placeEventLine(kept), / · kept, it was saved with it$/)
})

test('the Phase picker says when each Phase has the event and whether it can still be charged with', () => {
  const today = new Date(2026, 10, 2)
  assert.deepEqual(phaseOptions(records, 'DM', events, today), [
    { id: '10', label: 'Phase 2, Building 1', note: 'DM on Dec 1' },
    { id: '11', label: 'Phase 2, Building 2', note: 'DM on Nov 9 · too close' },
    { id: '12', label: 'Phase 2, Building 3', note: 'DM was on Aug 27 · passed' },
  ])
  assert.deepEqual(phaseOptions(records, 'HW', events, today).map((option) => option.note), [
    'HW not scheduled', 'HW not scheduled', 'HW not scheduled',
  ])
})
