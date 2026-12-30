import test from 'node:test'
import assert from 'node:assert/strict'
import customerServiceMockDatabase from './fixtures/customerServiceMockDatabase.mjs'
import { applyAppointmentsToRequests, toPlanningTechnicians } from '../src/features/customer-service/utils/appointmentRecords.js'
import { californiaInstant } from '../src/features/customer-service/utils/customerServiceScheduling.js'
import {
  askedDaySlot, businessDaysLeft, customerDaysNote, deadlineLabel, earliestAvailableSlot, finalDaysSlot, insertionDetails, nearbySlotSuggestions,
  proposalAlternatives, recommendSlot, secondOptionSlot, suggestionLegsToCheck, technicianSets, techniciansByPreference,
} from '../src/features/customer-service/utils/nearbySlotSuggestions.js'
import {
  fitStatus, fitStatusLabels, getPrototypePlanningTechnicians, suggestionStartDate, timeOnSameDay, validatePrototypeProposalDraft,
} from '../src/features/customer-service/utils/proposalDraft.js'

const roster = [
  { id: 4, name: 'Jorge Murillo', isActive: true },
  { id: 5, name: 'Helper', isActive: true },
]
const technicians = toPlanningTechnicians(roster)
const mockConfirmed = customerServiceMockDatabase.requests.find((request) => request.workflowStage === 'CONFIRMED')
const confirmed = (id) => {
  const request = { ...mockConfirmed, id, requestNumber: `SR-${id}` }
  delete request.technicianIds
  delete request.customerWindow
  delete request.internalSlot
  return request
}
// 60 minutes, one person, medium priority.
const ready = {
  ...customerServiceMockDatabase.requests.find((request) => request.workflowStage === 'READY_TO_PROPOSE'),
  id: 20, requestNumber: 'SR-20', customerUnavailableDates: [], dueOn: '2026-11-13', priority: 'MEDIUM',
  updatedAt: '2026-11-05T10:00:00Z',
}
// 30 minutes: after SR-10 the 8:00–10:00 window still leaves more than the 15-minute margin.
const quick = { ...ready, estimatedDurationMinutes: 30 }
// Friday 6 Nov 2026, 9:00 AM in California.
const now = new Date('2026-11-06T17:00:00Z')

const at = (date, time) => californiaInstant(date, time).toISOString()
const appointment = (requestId, technicianIds, date, windowStart, windowEnd, workStart, workEnd) => ({
  id: requestId, request_id: requestId, technician_ids: technicianIds,
  window_starts_at: at(date, windowStart), window_ends_at: at(date, windowEnd),
  starts_at: at(date, workStart), ends_at: at(date, workEnd), pickup_minutes: 10,
  state: 'SCHEDULED', acceptance: 'CUSTOMER_ACCEPTED_PROPOSAL', updated_at: '2026-11-05T11:00:00Z',
})
// Monday 9 Nov: Jorge has SR-10 at 8:00–8:30 and SR-11 at 10:30–11:15.
const monday = [
  appointment(10, [4], '2026-11-09', '08:00', '10:00', '08:00', '08:30'),
  appointment(11, [4], '2026-11-09', '10:00', '12:00', '10:30', '11:15'),
]
const visit = (requestId, date, start, technicianIds = ['4']) => ({
  kind: 'VISIT', requestId: String(requestId), requestNumber: `SR-${requestId}`, date, start, technicianIds,
})
const nearMonday = [visit(10, '2026-11-09', '08:00'), visit(11, '2026-11-09', '10:30')]

// These grouping tests plan for Monday from Friday, so they leave out the two business
// days of notice (17 Nov 2026); the notice has its own tests below.
function plan({ request = ready, appointments = monday, extraRequests = [], candidates = nearMonday, drivingById, travelMinutes = {} }) {
  const requests = applyAppointmentsToRequests(
    [confirmed(10), confirmed(11), ...extraRequests, request], appointments, roster,
  )
  return {
    requests,
    result: nearbySlotSuggestions({
      request, requests, technicians, candidates, drivingById, travelMinutes, now, leadBusinessDays: 0,
    }),
  }
}

// A day held for a proposal, as the service_proposal_holds view returns it.
const held = (requestId, optionNumber, technicianIds, date, windowStart, windowEnd, workStart, workEnd) => ({
  option_id: requestId * 10 + optionNumber, option_number: optionNumber, proposal_id: requestId,
  sent_at: '2026-11-05T11:00:00Z', request_id: requestId, technician_ids: technicianIds,
  window_starts_at: at(date, windowStart), window_ends_at: at(date, windowEnd),
  starts_at: at(date, workStart), ends_at: at(date, workEnd), pickup_minutes: 10,
})

test('a day held for a proposal waiting for the customer anchors a nearby request (B8)', () => {
  const waiting = { ...ready, id: 12, requestNumber: 'SR-12', workflowStage: 'AWAITING_CUSTOMER' }
  const requests = applyAppointmentsToRequests(
    [confirmed(10), waiting, quick],
    [appointment(10, [4], '2026-11-09', '08:00', '10:00', '08:00', '08:30')],
    roster,
    [held(12, 1, [4], '2026-11-10', '08:00', '10:00', '08:00', '08:30')],
  )
  const heldDay = { ...visit(12, '2026-11-10', '08:00'), awaitingCustomer: true, optionNumber: 1, technicianNames: ['Jorge Murillo'] }
  const result = nearbySlotSuggestions({
    request: quick, requests, technicians, candidates: [heldDay, visit(10, '2026-11-09', '08:00')],
    drivingById: { 10: { drivingMiles: 2, band: 'GREEN' }, 12: { drivingMiles: 2, band: 'GREEN' } },
    travelMinutes: { '10>20': 5, '12>20': 5 }, now, leadBusinessDays: 0,
  })
  // Same driving miles: the scheduled visit first, because the held day may be released.
  assert.deepEqual(result.suggestions.map((slot) => [slot.anchor.requestNumber, slot.fits, slot.date, slot.internalStart]), [
    ['SR-10', true, '2026-11-09', '08:45'],
    ['SR-12', true, '2026-11-10', '08:45'],
  ])
  // Alone, the held day is the recommended slot, and the reason says what happens if it is released.
  const alone = nearbySlotSuggestions({
    request: quick, requests, technicians, candidates: [heldDay],
    drivingById: { 12: { drivingMiles: 2, band: 'GREEN' } }, travelMinutes: { '12>20': 5 }, now, leadBusinessDays: 0,
  })
  assert.equal(recommendSlot({ plan: alone }).reason, 'Next to SR-12, a nearby proposal waiting for its customer: option 1 '
    + 'is held for Jorge Murillo. If that customer picks another day, this visit still fits on its own.')
})

test('technician combinations of the crew size, in roster order', () => {
  assert.deepEqual(technicianSets(['4', '5', '6'], 1), [['4'], ['5'], ['6']])
  assert.deepEqual(technicianSets(['4', '5', '6'], 2), [['4', '5'], ['4', '6'], ['5', '6']])
  assert.deepEqual(technicianSets(['4'], 2), [])
  assert.equal(technicianSets(Array.from({ length: 12 }, (_, index) => String(index)), 3).length, 30)
})

test('the request goes right after the nearby visit with its technician and the extra driving it adds', () => {
  const { requests, result } = plan({
    request: quick,
    drivingById: { 10: { drivingMiles: 2, band: 'GREEN' }, 11: { drivingMiles: 12, band: 'ORANGE' } },
    // SR-10 → SR-20 5 min, SR-20 → SR-11 15 min, and SR-10 → SR-11 was 12 min.
    travelMinutes: { '10>20': 5, '20>11': 15, '10>11': 12 },
  })
  // Only Near or Medium visits are used: SR-11 is Far.
  assert.equal(result.suggestions.length, 1)
  const [slot] = result.suggestions
  assert.deepEqual(
    [slot.anchor.requestNumber, slot.fits, slot.date, slot.windowStart, slot.internalStart, slot.internalEnd, slot.pickupEnd],
    ['SR-10', true, '2026-11-09', '08:00', '08:45', '09:15', '09:25'],
  )
  assert.deepEqual(slot.technicianNames, ['Jorge Murillo'])
  assert.equal(slot.extraMinutes, 8) // 5 + 15 − 12
  // It can start 35 min late: work and pickup until 9:25, and the 10:00 window closes.
  assert.equal(slot.margin, 35)
  assert.equal(slot.travelPending, false)
  assert.equal(slot.warning, null)
  assert.deepEqual(slot.travelLegs.map((leg) => leg.key), ['10>20', '20>11'])

  // Using it is a normal valid draft for the same rules the server applies.
  const values = {
    technicianIds: slot.technicianIds, date: slot.date, windowStart: slot.windowStart, internalStart: slot.internalStart,
    travelMinutes: { '10>20': 5, '20>11': 15 },
  }
  assert.equal(validatePrototypeProposalDraft({ requestId: 20, values, requests, technicians, now }).isValid, true)

  // The earliest slot is always shown too: Friday 9:05 (it is 9:00) with the first free technician.
  assert.deepEqual(
    [result.earliest.date, result.earliest.internalStart, result.earliest.technicianNames],
    ['2026-11-06', '09:05', ['Jorge Murillo']],
  )
})

test('a slot whose travel is still unknown fits with pending travel and no extra minutes yet', () => {
  const { result } = plan({ request: quick, drivingById: { 10: { drivingMiles: 0, band: 'GREEN' } } })
  const [slot] = result.suggestions
  assert.equal(slot.fits, true)
  // Right when SR-10's pickup ends; the leg is still unknown.
  assert.equal(slot.internalStart, '08:40')
  assert.equal(slot.travelPending, true)
  assert.equal(slot.extraMinutes, null)
  assert.equal(slot.margin, null)
})

test('a drive that leaves no room next to the nearby visit does not fit', () => {
  const { result } = plan({
    drivingById: { 10: { drivingMiles: 9, band: 'YELLOW' } },
    travelMinutes: { '10>20': 25, '20>11': 15, '10>11': 12 },
  })
  // Leaves SR-10 at 8:40, 25 min of driving: 9:05, but work plus pickup must end by 10:00.
  assert.equal(result.suggestions[0].fits, false)
})

test('a slot with little margin is still offered: pessimistic travel and pickup are enough (17 Nov 2026)', () => {
  // 60 minutes after SR-10: 8:45–9:45, pickup until 9:55, and the window closes at 10:00.
  const { requests, result } = plan({
    drivingById: { 10: { drivingMiles: 2, band: 'GREEN' } },
    travelMinutes: { '10>20': 5, '20>11': 15, '10>11': 12 },
  })
  const [slot] = result.suggestions
  assert.deepEqual([slot.fits, slot.internalStart, slot.margin], [true, '08:45', 5])

  // The same time typed by hand is a valid draft, without a margin warning.
  const values = { technicianIds: ['4'], date: '2026-11-09', windowStart: '08:00', internalStart: '08:45', travelMinutes: { '10>20': 5, '20>11': 15 } }
  const draft = validatePrototypeProposalDraft({ requestId: 20, values, requests, technicians, now })
  assert.equal(draft.isValid, true)
  assert.equal(draft.delay.margin, 5)
  assert.deepEqual(draft.warnings.filter((warning) => warning.field === 'margin'), [])
})

test('between two slots with the same extra driving, the earlier one stays', () => {
  // Like CS-2497 on Thursday: SR-10 is 10:00–10:45 in the 10:00–12:00 window, 8 min away.
  const { result } = plan({
    request: quick,
    appointments: [appointment(10, [4], '2026-11-09', '10:00', '12:00', '10:00', '10:45')],
    candidates: [visit(10, '2026-11-09', '10:00')],
    drivingById: { 10: { drivingMiles: 3, band: 'GREEN' } },
    travelMinutes: { '10>20': 8 },
  })
  // It arrives at 11:03. With starts every 5 minutes (P3, 12 Nov 2026) the first start is
  // 11:05, with 15 min of margin; later starts add the same driving and lose margin.
  const [slot] = result.suggestions
  assert.deepEqual([slot.fits, slot.windowStart, slot.internalStart, slot.extraMinutes, slot.margin], [true, '10:00', '11:05', 8, 15])
})

test('the margins of the day and how much extra driving each leg absorbs', () => {
  const requests = applyAppointmentsToRequests([confirmed(10), confirmed(11), quick], monday, roster)
  const values = { technicianIds: ['4'], date: '2026-11-09', windowStart: '08:00', internalStart: '08:45', travelMinutes: { '10>20': 5, '20>11': 15 } }
  const { delay } = validatePrototypeProposalDraft({ requestId: 20, values, requests, technicians, now })
  // SR-20 ends with pickup at 9:25 (35 min before 10:00); SR-11 ends at 11:25 (35 before 12:00).
  assert.deepEqual(delay, {
    margin: 35,
    ownSlack: 35,
    entryMargins: { '10-4': 35, '11-4': 35 },
    legAbsorbs: { '10>20': 35, '20>11': 85 },
  })
  // Without the leg to SR-11 the margin is unknown; the own slack still bounds it.
  const pending = validatePrototypeProposalDraft({
    requestId: 20, values: { ...values, travelMinutes: { '10>20': 5 } }, requests, technicians, now,
  })
  assert.deepEqual([pending.delay.margin, pending.delay.ownSlack], [null, 35])
})

test('the three nearest Near or Medium visits are used, nearest first', () => {
  const candidates = [
    visit(10, '2026-11-09', '08:00'), visit(11, '2026-11-09', '10:30'),
    visit(12, '2026-11-10', '08:00'), visit(13, '2026-11-11', '08:00'),
  ]
  const { result } = plan({
    candidates,
    drivingById: {
      10: { drivingMiles: 4, band: 'GREEN' }, 11: { drivingMiles: 9, band: 'YELLOW' },
      12: { drivingMiles: 1, band: 'GREEN' }, 13: { drivingMiles: 3, band: 'GREEN' },
    },
  })
  assert.deepEqual(result.suggestions.map((slot) => slot.anchor.requestNumber), ['SR-12', 'SR-13', 'SR-10'])
})

test('a crew of two adds a free technician with a warning, and nobody free means no suggestion', () => {
  const pair = { ...quick, crewSize: 2 }
  const { result } = plan({ request: pair, drivingById: { 10: { drivingMiles: 2, band: 'GREEN' } } })
  const [slot] = result.suggestions
  assert.equal(slot.fits, true)
  assert.deepEqual(slot.technicianNames, ['Jorge Murillo', 'Helper'])
  assert.equal(slot.warning, 'Needs a second technician: Helper is available that day.')

  // Helper is busy all Monday morning: no second person, no suggestion.
  const busy = plan({
    request: pair,
    extraRequests: [confirmed(14)],
    appointments: [...monday, appointment(14, [5], '2026-11-09', '08:00', '10:00', '08:00', '09:50')],
    drivingById: { 10: { drivingMiles: 2, band: 'GREEN' } },
  })
  assert.equal(busy.result.suggestions[0].fits, false)
})

test('a high priority request follows the same rules as any other request (D3, 10 Nov 2026)', () => {
  const urgent = { ...quick, priority: 'HIGH' }
  const { result } = plan({ request: urgent, drivingById: { 10: { drivingMiles: 2, band: 'GREEN' } } })
  // Friday is free, but it still groups next to the nearby visit on Monday.
  assert.equal(result.earliest.date, '2026-11-06')
  const [slot] = result.suggestions
  assert.deepEqual([slot.fits, slot.date, slot.internalStart], [true, '2026-11-09', '08:40'])
  // And its final days are the due date, Friday 13.
  assert.equal(result.finalDays.date, '2026-11-13')
})

test('the earliest slot keeps the technician registered first while he has room that day', () => {
  // Jorge is busy Friday 10:00–10:30; Helper is free at 10:00, but Jorge still has room at 10:40.
  const requests = applyAppointmentsToRequests(
    [confirmed(12), ready], [appointment(12, [4], '2026-11-06', '10:00', '12:00', '10:00', '10:30')], roster,
  )
  const earliest = earliestAvailableSlot({ request: ready, requests, technicians, now })
  assert.deepEqual([earliest.date, earliest.internalStart, earliest.technicianNames], ['2026-11-06', '10:40', ['Jorge Murillo']])

  // Jorge busy the rest of Friday: Helper takes it.
  const full = applyAppointmentsToRequests(
    [confirmed(12), ready], [appointment(12, [4], '2026-11-06', '10:00', '12:00', '09:00', '15:00')], roster,
  )
  const other = earliestAvailableSlot({ request: ready, requests: full, technicians, now })
  assert.deepEqual([other.date, other.technicianNames], ['2026-11-06', ['Helper']])
})

test('the extra driving compares with the direct drive it replaces, at the same departure', () => {
  // SR-10 → SR-20 → SR-11 for Jorge, leaving SR-10 at 8:40 AM on Monday 9 Nov.
  const departure = at('2026-11-09', '08:40')
  const validation = {
    travelLegs: [
      { key: '10>20', fromRequestId: '10', toRequestId: '20', fromLabel: 'SR-10', toLabel: 'SR-20', minutes: 5, technicianNames: ['Jorge Murillo'], departureAt: departure },
      { key: '20>11', fromRequestId: '20', toRequestId: '11', fromLabel: 'SR-20', toLabel: 'SR-11', minutes: 15, technicianNames: ['Jorge Murillo'], departureAt: at('2026-11-09', '09:25') },
    ],
  }
  const details = (travelMinutes) => insertionDetails({
    validation, requestId: '20', anchorId: '10', technicianName: 'Jorge Murillo', travelMinutes,
  })
  // The direct drive SR-10 → SR-11 leaves at the same 8:40 AM as SR-10 → SR-20.
  const saved = details({ '10>11': 12 })
  assert.deepEqual(saved.baselineLeg, {
    key: '10>11', fromRequestId: '10', toRequestId: '11', fromLabel: 'SR-10', toLabel: 'SR-11',
    technicianNames: ['Jorge Murillo'], minutes: 12, departureAt: departure,
  })
  assert.equal(saved.extraMinutes, 8) // 5 + 15 − 12
  // With traffic at 8:40 the direct drive takes 18: the visit adds only 2 minutes.
  assert.equal(details({ '10>11': 18 }).extraMinutes, 2)
  // Unknown direct drive: unknown extra minutes, never a guess.
  const unknown = details({})
  assert.deepEqual([unknown.extraMinutes, unknown.baselineLeg.minutes], [null, null])
  // At the end of the day there is no direct drive to replace.
  const last = insertionDetails({
    validation: { travelLegs: [validation.travelLegs[0]] }, requestId: '20', anchorId: '10', technicianName: 'Jorge Murillo',
  })
  assert.deepEqual([last.extraMinutes, last.baselineLeg], [5, null])
})

test('the suggestion legs, the direct drive and the earliest slot legs are checked once each', () => {
  const { result } = plan({
    request: quick,
    drivingById: { 10: { drivingMiles: 2, band: 'GREEN' } },
    travelMinutes: { '10>20': 5, '20>11': 15, '10>11': 12 },
  })
  const [slot] = result.suggestions
  assert.equal(slot.baselineLeg.key, '10>11')
  assert.equal(slot.baselineLeg.departureAt, at('2026-11-09', '08:40'))
  assert.deepEqual(suggestionLegsToCheck(result).map((leg) => leg.key), ['10>20', '20>11', '10>11'])

  // A slot that does not fit asks for nothing; the earliest slot's legs are added last.
  const earliest = { travelLegs: [{ key: '20>12' }, { key: '10>20' }] }
  assert.deepEqual(
    suggestionLegsToCheck({ earliest, suggestions: [{ fits: false }, slot] }).map((leg) => leg.key),
    ['10>20', '20>11', '10>11', '20>12'],
  )
})

test('the earliest slot brings its travel legs so their traffic can be checked', () => {
  // Only Jorge: Friday 9:05–9:35, pickup until 9:45, before SR-12 at 10:00.
  const requests = applyAppointmentsToRequests(
    [confirmed(12), quick], [appointment(12, [4], '2026-11-06', '10:00', '12:00', '10:00', '10:30')], roster,
  )
  const earliest = earliestAvailableSlot({ request: quick, requests, technicians: [technicians[0]], now })
  assert.deepEqual([earliest.date, earliest.internalStart, earliest.travelPending], ['2026-11-06', '09:05', true])
  assert.deepEqual(earliest.travelLegs.map((leg) => [leg.key, leg.minutes, leg.departureAt]), [
    ['20>12', null, at('2026-11-06', '09:45')],
  ])
  // Once Google gives 3 minutes it fits without pending travel.
  const known = earliestAvailableSlot({ request: quick, requests, technicians: [technicians[0]], travelMinutes: { '20>12': 3 }, now })
  assert.deepEqual([known.internalStart, known.travelPending], ['09:05', false])
})

// Final days and grouping (docs/customer-service-proposal-fit-plan.md, section 4), with
// the decisions of 10 Nov 2026: the due date first (D1), a nearby visit within the due
// date first (D2) and HIGH like any other (D3). Monday 16 Nov 2026, 7:00 AM California.
const monday16 = new Date('2026-11-16T15:00:00Z')
const fitRequest = (id, requestNumber, dueOn, extra = {}) => ({ ...quick, id, requestNumber, dueOn, ...extra })
// CS-A arrives Monday 16 and is due Monday 23; CS-B is due Wednesday 25 (a 7-day due
// date); CS-C is due Tuesday 24.
const csA = fitRequest(31, 'CS-A', '2026-11-23')
const csB = fitRequest(32, 'CS-B', '2026-11-25')
const csC = fitRequest(33, 'CS-C', '2026-11-24')
// CS-A registered on its final day, Monday 23 at 8:00–8:30 with Jorge.
const registeredA = { ...confirmed(31), requestNumber: 'CS-A' }
const csAOnMonday = appointment(31, [4], '2026-11-23', '08:00', '10:00', '08:00', '08:30')

function finalDaysPlan({ request, appointments = [], extraRequests = [], candidates = [], drivingById = {}, travelMinutes = {} }) {
  const requests = applyAppointmentsToRequests([...extraRequests, request], appointments, roster)
  return nearbySlotSuggestions({ request, requests, technicians, candidates, drivingById, travelMinutes, now: monday16 })
}

test('business days left after a slot count only the days the customer can use', () => {
  assert.equal(businessDaysLeft({ date: '2026-11-20', dueOn: '2026-11-23' }), 1)
  assert.equal(businessDaysLeft({ date: '2026-11-23', dueOn: '2026-11-23' }), 0)
  assert.equal(businessDaysLeft({ date: '2026-11-17', dueOn: '2026-11-25' }), 6)
  assert.equal(businessDaysLeft({ date: '2026-11-20', dueOn: '2026-11-23', unavailableDates: ['2026-11-23'] }), 0)
  assert.equal(deadlineLabel({ date: '2026-11-20', request: csA, now: monday16 }), 'Due Mon, Nov 23 · 1 business day left')
  assert.equal(deadlineLabel({ date: '2026-11-23', request: csA, now: monday16 }), 'Due Mon, Nov 23 · last on-time day')
  assert.equal(deadlineLabel({ date: '2026-11-17', request: fitRequest(34, 'CS-D', '2026-11-13'), now: monday16 }), 'Overdue since Fri, Nov 13')
})

test('CS-A goes to its due date first (D1)', () => {
  const plan = finalDaysPlan({ request: csA })
  assert.deepEqual(
    [plan.finalDays.date, plan.finalDays.internalStart, plan.finalDays.technicianNames, plan.finalDays.sharesDay],
    ['2026-11-23', '08:00', ['Jorge Murillo'], false],
  )
  assert.deepEqual(plan.suggestions, [])
  // The earliest time stays visible, two business days after Monday 16: Wednesday 18.
  assert.deepEqual([plan.earliest.date, plan.earliest.internalStart], ['2026-11-18', '08:00'])
})

test('CS-B joins CS-A on Monday 23 because it is near and within its due date (D2)', () => {
  const plan = finalDaysPlan({
    request: csB, appointments: [csAOnMonday], extraRequests: [registeredA],
    candidates: [visit(31, '2026-11-23', '08:00')],
    drivingById: { 31: { drivingMiles: 4, band: 'GREEN' } },
    travelMinutes: { '31>32': 8 },
  })
  // CS-A ends with pickup at 8:40; 8 min of driving: 8:50–9:20, 30 min of margin.
  const [slot] = plan.suggestions
  assert.deepEqual(
    [slot.fits, slot.date, slot.internalStart, slot.technicianNames, slot.extraMinutes, slot.margin],
    [true, '2026-11-23', '08:50', ['Jorge Murillo'], 8, 30],
  )
  assert.equal(deadlineLabel({ date: slot.date, request: csB, now: monday16 }), 'Due Wed, Nov 25 · 2 business days left')
  // Its own final days are still shown after it: Wednesday 25.
  assert.equal(plan.finalDays.date, '2026-11-25')
})

test('CS-C does not join CS-A when it is Far, and goes to its own final days', () => {
  const plan = finalDaysPlan({
    request: csC, appointments: [csAOnMonday], extraRequests: [registeredA],
    candidates: [visit(31, '2026-11-23', '08:00')],
    drivingById: { 31: { drivingMiles: 15, band: 'ORANGE' } },
  })
  assert.deepEqual(plan.suggestions, [])
  assert.deepEqual([plan.finalDays.date, plan.finalDays.internalStart], ['2026-11-24', '08:00'])

  // If the customer cannot on Tuesday 24 it steps back to Monday 23. Jorge works next to
  // the Far CS-A that day, so the free Helper is suggested instead.
  const blocked = finalDaysPlan({
    request: { ...csC, customerUnavailableDates: ['2026-11-24'] },
    appointments: [csAOnMonday], extraRequests: [registeredA],
    drivingById: { 31: { drivingMiles: 15, band: 'ORANGE' } },
  })
  assert.deepEqual(
    [blocked.finalDays.date, blocked.finalDays.internalStart, blocked.finalDays.technicianNames],
    ['2026-11-23', '08:00', ['Helper']],
  )
})

test('a final day taken by visits that are not nearby steps back one business day', () => {
  // Both technicians have a visit on Tuesday 24 that is not Near or Medium.
  const far = { ...confirmed(40), requestNumber: 'SR-40' }
  const busyTuesday = [appointment(40, [4, 5], '2026-11-24', '10:00', '12:00', '10:00', '10:30')]
  const plan = finalDaysPlan({ request: csC, extraRequests: [far], appointments: busyTuesday })
  assert.deepEqual([plan.finalDays.date, plan.finalDays.internalStart], ['2026-11-23', '08:00'])

  // When that visit is Near, the final day is used next to it with enough margin.
  const near = finalDaysPlan({
    request: csC, extraRequests: [far], appointments: busyTuesday,
    drivingById: { 40: { drivingMiles: 2, band: 'GREEN' } },
    travelMinutes: { '33>40': 5, '40>33': 5 },
  })
  assert.deepEqual(
    [near.finalDays.date, near.finalDays.internalStart, near.finalDays.sharesDay, near.finalDays.margin],
    ['2026-11-24', '08:00', true, 80],
  )
  assert.deepEqual(near.finalDays.travelLegs.map((leg) => leg.key), ['33>40'])
})

test('a customer who cannot on the due date gets the day before it', () => {
  const request = { ...csA, customerUnavailableDates: ['2026-11-23'] }
  const plan = finalDaysPlan({ request })
  assert.equal(plan.finalDays.date, '2026-11-20')
  assert.equal(deadlineLabel({ date: '2026-11-20', request, now: monday16 }), 'Due Mon, Nov 23 · last on-time day')
})

test('a high priority request also goes to its final days (D3)', () => {
  const plan = finalDaysPlan({ request: { ...csA, priority: 'HIGH' } })
  assert.equal(plan.finalDays.date, '2026-11-23')
})

test('an overdue request has no final days: the earliest time is the suggestion', () => {
  const overdue = fitRequest(34, 'CS-D', '2026-11-13')
  const plan = finalDaysPlan({ request: overdue })
  assert.deepEqual([plan.finalDays, plan.overdue], [null, true])
  assert.equal(plan.earliest.date, '2026-11-18')
  const requests = applyAppointmentsToRequests([overdue], [], roster)
  assert.equal(finalDaysSlot({ request: overdue, requests, technicians, now: monday16 }), null)
})

test('the draft and every suggestion use one of three states (block R5)', () => {
  assert.equal(fitStatus({ fits: true, travelPending: false }), 'FITS')
  assert.equal(fitStatus({ fits: true, travelPending: true }), 'TRAVEL_PENDING')
  assert.equal(fitStatus({ fits: false, travelPending: true }), 'DOESNT_FIT')
  assert.deepEqual(fitStatusLabels, { FITS: 'Fits', TRAVEL_PENDING: 'Fits once travel is calculated', DOESNT_FIT: "Doesn't fit" })
})

test('the recommended slot follows the approved order and says why in plain words (review of 13 Nov 2026)', () => {
  // A nearby visit with room comes first.
  const grouped = finalDaysPlan({
    request: csB, appointments: [csAOnMonday], extraRequests: [registeredA],
    candidates: [{ ...visit(31, '2026-11-23', '08:00'), requestNumber: 'CS-A', technicianNames: ['Jorge Murillo'] }],
    drivingById: { 31: { drivingMiles: 4, band: 'GREEN' } },
    travelMinutes: { '31>32': 8 },
  })
  const nextTo = recommendSlot({ plan: grouped, groupingMiles: 10 })
  assert.equal(nextTo.kind, 'NEXT_TO')
  assert.equal(nextTo.slot, grouped.suggestions[0])
  assert.equal(nextTo.reason, 'Next to CS-A, a nearby visit already scheduled for Jorge Murillo.')

  // Nothing nearby: the final days, saying that nothing was close.
  const alone = finalDaysPlan({ request: csA })
  const finalDays = recommendSlot({ plan: alone, groupingMiles: 10 })
  assert.deepEqual([finalDays.kind, finalDays.slot.date], ['FINAL_DAYS', '2026-11-23'])
  assert.equal(finalDays.reason, 'No visit is scheduled or held within 10 driving miles before the due date. It goes on the latest '
    + 'on-time day with room, so earlier days stay open to group nearby requests.')
  assert.match(recommendSlot({ plan: alone, hasCoordinates: false }).reason, /^No coordinates, so nearby visits cannot be checked\./u)

  // A nearby visit without room is named as the reason the final days are used.
  const full = recommendSlot({ plan: { ...alone, suggestions: [{ fits: false, anchor: { requestNumber: 'CS-A' } }] } })
  assert.match(full.reason, /^No time fits next to the nearby visits\./u)

  // Overdue: the earliest time.
  const overdue = recommendSlot({ plan: finalDaysPlan({ request: fitRequest(34, 'CS-D', '2026-11-13') }) })
  assert.deepEqual([overdue.kind, overdue.slot.date], ['EARLIEST', '2026-11-18'])
  assert.equal(overdue.reason, 'This request is overdue, so the earliest available time comes first.')

  // Nothing fits at all.
  assert.equal(recommendSlot({ plan: { suggestions: [], finalDays: null, earliest: null, overdue: false } }), null)
})

test('suggestions start two business days after today, or on a sooner due date as short notice (17 Nov 2026)', () => {
  assert.deepEqual(suggestionStartDate({ today: '2026-11-16', dueOn: '2026-11-23' }), { date: '2026-11-18', leadDate: '2026-11-18' })
  // Friday → Tuesday; Saturday → Tuesday.
  assert.equal(suggestionStartDate({ today: '2026-11-20' }).date, '2026-11-24')
  assert.equal(suggestionStartDate({ today: '2026-11-21' }).date, '2026-11-24')
  // Due Tuesday 17 while planning on Monday 16: the due date, before the usual lead.
  assert.deepEqual(suggestionStartDate({ today: '2026-11-16', dueOn: '2026-11-17' }), { date: '2026-11-17', leadDate: '2026-11-18' })
  // Already overdue: the usual lead.
  assert.equal(suggestionStartDate({ today: '2026-11-16', dueOn: '2026-11-13' }).date, '2026-11-18')

  // A nearby visit tomorrow is too soon to group with; the final days stay.
  const csE = fitRequest(35, 'CS-E', '2026-11-23')
  const registeredF = { ...confirmed(36), requestNumber: 'CS-F' }
  const soon = finalDaysPlan({
    request: csE, extraRequests: [registeredF],
    appointments: [appointment(36, [4], '2026-11-17', '08:00', '10:00', '08:00', '08:30')],
    candidates: [visit(36, '2026-11-17', '08:00')],
    drivingById: { 36: { drivingMiles: 2, band: 'GREEN' } },
  })
  assert.deepEqual([soon.startsOn, soon.suggestions, soon.finalDays.date, soon.finalDays.shortNotice], ['2026-11-18', [], '2026-11-23', false])

  // Due tomorrow: the due date is suggested, marked as short notice.
  const tomorrow = finalDaysPlan({ request: fitRequest(37, 'CS-G', '2026-11-17') })
  assert.deepEqual([tomorrow.finalDays.date, tomorrow.finalDays.shortNotice], ['2026-11-17', true])
  assert.deepEqual([tomorrow.earliest.date, tomorrow.earliest.shortNotice], ['2026-11-17', true])
})

test('on a day without nearby visits the technician registered first is suggested, not the first by name', () => {
  // The planner lists technicians by name: Helper before Jorge Murillo.
  const byName = getPrototypePlanningTechnicians(roster)
  assert.deepEqual(byName.map((person) => person.name), ['Helper', 'Jorge Murillo'])
  assert.deepEqual(techniciansByPreference(byName).map((person) => person.name), ['Jorge Murillo', 'Helper'])
  const requests = applyAppointmentsToRequests([csA], [], roster)
  const result = nearbySlotSuggestions({ request: csA, requests, technicians: byName, now: monday16 })
  assert.deepEqual(result.finalDays.technicianNames, ['Jorge Murillo'])
  assert.deepEqual(result.earliest.technicianNames, ['Jorge Murillo'])
})

// The second day of a proposal (block B, decisions of 19 Nov 2026), planning on Monday 16.
function secondDay({ request, firstDate, appointments = [], extraRequests = [], drivingById = {} }) {
  const requests = applyAppointmentsToRequests([...extraRequests, request], appointments, roster)
  return secondOptionSlot({ request, requests, technicians, firstDate, drivingById, now: monday16 })
}

test('the second day is the due date, or the business day before it when the first option takes it', () => {
  // CS-A is due Monday 23. With the due date first, Friday 20 is the second day.
  const onDueDate = secondDay({ request: csA, firstDate: '2026-11-23' })
  assert.deepEqual(
    [onDueDate.kind, onDueDate.slot.date, onDueDate.slot.internalStart, onDueDate.slot.technicianNames],
    ['FINAL_DAYS', '2026-11-20', '08:00', ['Jorge Murillo']],
  )
  assert.equal(onDueDate.reason,
    'The latest other on-time day with room, so the customer still has a day on time if Mon, Nov 23 does not work.')
  // A first option planned by hand on Friday 20 leaves the due date for the second day.
  assert.equal(secondDay({ request: csA, firstDate: '2026-11-20' }).slot.date, '2026-11-23')
  // A day the customer cannot is skipped too: Thursday 19.
  const unavailable = secondDay({ request: { ...csA, customerUnavailableDates: ['2026-11-20'] }, firstDate: '2026-11-23' })
  assert.equal(unavailable.slot.date, '2026-11-19')
})

test('next to a nearby visit before the due date, the second day is the due date', () => {
  // CS-B joins CS-A on Monday 23 and is due Wednesday 25.
  const second = secondDay({
    request: csB, firstDate: '2026-11-23', appointments: [csAOnMonday], extraRequests: [registeredA],
    drivingById: { 31: { drivingMiles: 4, band: 'GREEN' } },
  })
  assert.deepEqual([second.kind, second.slot.date, second.slot.shortNotice], ['FINAL_DAYS', '2026-11-25', false])
})

test('without other room on the final days, the second day is the earliest other day before the due date', () => {
  // Both technicians have a visit that is not nearby on Wednesday 18, Thursday 19 and Friday 20.
  const far = [40, 41, 42].map((id) => ({ ...confirmed(id), requestNumber: `SR-${id}` }))
  const busy = ['2026-11-18', '2026-11-19', '2026-11-20']
    .map((date, index) => appointment(40 + index, [4, 5], date, '10:00', '12:00', '10:00', '10:30'))
  const second = secondDay({ request: csA, firstDate: '2026-11-23', appointments: busy, extraRequests: far })
  assert.deepEqual([second.kind, second.slot.date, second.slot.internalStart], ['EARLIEST', '2026-11-18', '08:00'])
  assert.equal(second.reason, 'The final days have no other room, so this is the earliest other day that fits before the due date.')
  // Its travel to the visit after it is checked with traffic like the other suggestions.
  assert.deepEqual(suggestionLegsToCheck({ suggestions: [], second: second.slot }).map((leg) => leg.key), ['31>40'])
})

test('without another on-time day the proposal offers one day, never one after the due date', () => {
  // Due Wednesday 18: two business days after Monday 16, it is the only day on time.
  const second = secondDay({ request: fitRequest(38, 'CS-H', '2026-11-18'), firstDate: '2026-11-18' })
  assert.deepEqual([second.kind, second.slot], ['NONE', null])
  assert.equal(second.reason, 'No other day before the due date has room, so the proposal offers only Wed, Nov 18.')
})

test('an overdue request gets the earliest other day with room', () => {
  const overdue = fitRequest(34, 'CS-D', '2026-11-13')
  const second = secondDay({ request: overdue, firstDate: '2026-11-18' })
  assert.deepEqual([second.kind, second.slot.date], ['EARLIEST', '2026-11-19'])
  assert.equal(second.reason, 'This request is overdue, so this is the earliest other day with room.')
  assert.equal(secondDay({ request: overdue, firstDate: '' }), null)
})

test('a proposal keeps up to three other days for the same technicians, skipping the offered ones', () => {
  // From Friday 6, the suggestions start Tuesday 10 (two business days to answer); the
  // request is due Friday 13. Tuesday and Wednesday are the offered days.
  const alternatives = proposalAlternatives({
    request: ready, requests: [ready], technicians, technicianIds: ['4'], skipDates: ['2026-11-10', '2026-11-11'], now,
  })
  assert.deepEqual(alternatives, [
    { date: '2026-11-12', windowStart: '08:00', workStart: '08:00', technicianIds: [4] },
    { date: '2026-11-13', windowStart: '08:00', workStart: '08:00', technicianIds: [4] },
  ])
  assert.deepEqual(proposalAlternatives({
    request: ready, requests: [ready], technicians, technicianIds: ['4'],
    skipDates: ['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13'], now,
  }), [])
})

// "Find a time this day" (25 Nov 2026): same day and technicians, the chosen window first.
const jorgeId = () => technicians.find((person) => person.name === 'Jorge Murillo').id
const sameDay = ({ appointments, extraRequests, values }) => {
  const requests = applyAppointmentsToRequests([...extraRequests, quick], appointments, roster)
  const slot = timeOnSameDay({ requestId: quick.id, values, requests, technicians, now })
  return slot && { windowStart: slot.windowStart, internalStart: slot.internalStart }
}
const mondayValues = (extra = {}) => ({
  technicianIds: [jorgeId()], date: '2026-11-09', windowStart: '08:00', internalStart: '08:00', travelMinutes: {}, ...extra,
})

test('a collision moves to the first time that fits that day, counting the drive once it is known', () => {
  const base = { appointments: monday, extraRequests: [confirmed(10), confirmed(11)] }
  // SR-10 takes 8:00–8:40 with pickup. Travel still unknown: right after it, pending.
  assert.deepEqual(sameDay({ ...base, values: mondayValues() }), { windowStart: '08:00', internalStart: '08:40' })
  // With 15 minutes from SR-10 the drive is counted.
  assert.deepEqual(
    sameDay({ ...base, values: mondayValues({ travelMinutes: { '10>20': 15, '20>11': 20 } }) }),
    { windowStart: '08:00', internalStart: '08:55' },
  )
})

test('the chosen window is tried first, then the earliest other window', () => {
  // Jorge has SR-12 at noon; the morning is free, but the chosen 12–2 window still has room.
  const noon = { appointments: [appointment(12, [4], '2026-11-09', '12:00', '14:00', '12:00', '12:30')], extraRequests: [confirmed(12)] }
  assert.deepEqual(
    sameDay({ ...noon, values: mondayValues({ windowStart: '12:00', internalStart: '12:00', travelMinutes: { '12>20': 10 } }) }),
    { windowStart: '12:00', internalStart: '12:50' },
  )
  // The 10–12 window has no room around SR-11, so it goes to the earliest other window.
  assert.deepEqual(
    sameDay({
      appointments: monday, extraRequests: [confirmed(10), confirmed(11)],
      values: mondayValues({ windowStart: '10:00', internalStart: '10:30', travelMinutes: { '10>20': 15, '20>11': 20, '11>20': 10 } }),
    }),
    { windowStart: '08:00', internalStart: '08:55' },
  )
})

test('no room that day for the technician gives nothing: the day and technician are not changed', () => {
  const full = { appointments: [appointment(13, [4], '2026-11-09', '08:00', '14:00', '08:00', '15:00')], extraRequests: [confirmed(13)] }
  assert.equal(sameDay({ ...full, values: mondayValues() }), null)
  assert.equal(sameDay({ ...full, values: mondayValues({ date: '' }) }), null)
})

// Finding 1 of 29 Dec 2026, rule approved on 30 Dec 2026: the planner suggested again the days the
// customer had declined and ignored the ones they asked for. Today is Friday 6 Nov: suggestions
// start on Tuesday 10 and the due date is Friday 13.
const offered = (...days) => days.map((date) => ({ window_starts_at: at(date, '08:00') }))
const answer = (overrides = {}) => ({
  id: 70, request_id: 20, status: 'COUNTER_PROPOSED', sent_at: '2026-11-04T17:00:00Z', responded_at: '2026-11-05T17:00:00Z',
  response_via: 'COORDINATOR', counter_dates: ['2026-11-10'], counter_day_part: null, alternatives: [],
  service_proposal_options: offered('2026-11-12', '2026-11-13'), ...overrides,
})
const answered = (rows, { appointments = [], extraRequests = [], request = ready } = {}) => {
  const requests = applyAppointmentsToRequests([...extraRequests, request], appointments, roster, [], rows)
  const current = requests.at(-1)
  const search = { request: current, requests, technicians, now }
  return { ...search, search, plan: nearbySlotSuggestions(search) }
}
const rejected = (...days) => answer({ status: 'REJECTED', counter_dates: null, service_proposal_options: offered(...days) })

test('a day the customer declined is not suggested again', () => {
  assert.equal(answered([]).plan.finalDays.date, '2026-11-13')
  const { plan: after, request, search } = answered([rejected('2026-11-13', '2026-11-10')])
  assert.equal(after.finalDays.date, '2026-11-12')
  assert.equal(after.earliest.date, '2026-11-11')
  assert.equal(recommendSlot({ plan: after }).slot.date, '2026-11-12')
  // Nor as the second day, nor among the other days of the proposal page.
  assert.equal(secondOptionSlot({ ...search, firstDate: '2026-11-12' }).slot.date, '2026-11-11')
  assert.deepEqual(proposalAlternatives({ ...search, technicianIds: ['4'] }).map((slot) => slot.date), ['2026-11-11', '2026-11-12'])
  assert.equal(deadlineLabel({ date: '2026-11-11', request, now }), 'Due Fri, Nov 13 · 1 business day left')
  assert.equal(customerDaysNote(after), 'The customer declined Tue, Nov 10 and Fri, Nov 13, so those days are not suggested.')
  // The coordinator can still choose it by hand.
  assert.equal(validatePrototypeProposalDraft({
    requestId: 20, requests: search.requests, technicians, now,
    values: { technicianIds: ['4'], date: '2026-11-13', windowStart: '08:00', internalStart: '08:00' },
  }).isValid, true)
})

test('with every on-time day declined nothing is suggested, never a day after the due date', () => {
  const { plan: after, search } = answered([rejected('2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13')])
  assert.equal(recommendSlot({ plan: after }), null)
  assert.equal(secondOptionSlot({ ...search, firstDate: '2026-11-13' }).slot, null)
})

test('a nearby visit on a declined day is not used, and the reason says so', () => {
  const setup = {
    request: quick, extraRequests: [confirmed(10)],
    appointments: [appointment(10, [4], '2026-11-11', '08:00', '10:00', '08:00', '08:30')],
  }
  const nearby = { candidates: [visit(10, '2026-11-11', '08:00')], drivingById: { 10: { drivingMiles: 2, band: 'GREEN' } }, travelMinutes: { '10>20': 5 } }
  assert.equal(recommendSlot({ plan: nearbySlotSuggestions({ ...answered([], setup).search, ...nearby }) }).kind, 'NEXT_TO')
  const after = nearbySlotSuggestions({ ...answered([rejected('2026-11-11')], setup).search, ...nearby })
  assert.deepEqual(after.suggestions, [])
  const recommended = recommendSlot({ plan: after })
  assert.equal(recommended.slot.date, '2026-11-13')
  assert.match(recommended.reason, /^The nearby visits are on days the customer declined\./)
})

test('the days the customer asked for come first, at the time of day they asked for', () => {
  const { plan: after, search } = answered([answer({ counter_dates: ['2026-11-10', '2026-11-11'], counter_day_part: 'MIDDAY' })])
  const recommended = recommendSlot({ plan: after })
  assert.deepEqual([recommended.kind, recommended.slot.date, recommended.slot.windowStart], ['ASKED', '2026-11-10', '10:00'])
  assert.equal(recommended.reason, 'The customer asked for this day.')
  // The other day they asked for is the second one, before the final days.
  const second = secondOptionSlot({ ...search, firstDate: '2026-11-10' })
  assert.deepEqual([second.kind, second.slot.date, second.slot.windowStart], ['ASKED', '2026-11-11', '10:00'])
  assert.equal(second.reason, 'The customer asked for Wed, Nov 11.')
  assert.equal(customerDaysNote(after), 'The customer declined Thu, Nov 12 and Fri, Nov 13, so those days are not suggested.')
})

test('another asked day with room at that time goes before another time of the first one', () => {
  const busy = {
    extraRequests: [confirmed(10), confirmed(11)],
    appointments: [
      appointment(10, [4], '2026-11-10', '10:00', '12:00', '10:00', '11:50'),
      appointment(11, [5], '2026-11-10', '10:00', '12:00', '10:00', '11:50'),
    ],
  }
  const both = answered([answer({ counter_dates: ['2026-11-10', '2026-11-11'], counter_day_part: 'MIDDAY' })], busy)
  assert.deepEqual([both.plan.asked.date, both.plan.asked.windowStart], ['2026-11-11', '10:00'])
  // Only that day: another time, and the reason asks to confirm it.
  const single = answered([answer({ counter_dates: ['2026-11-10'], counter_day_part: 'MIDDAY' })], busy)
  assert.equal(single.plan.asked.date, '2026-11-10')
  assert.notEqual(single.plan.asked.windowStart, '10:00')
  assert.match(recommendSlot({ plan: single.plan }).reason, /no room at the time of day they asked for \(midday\)/)
})

test('an asked day that is too soon or after the due date is not suggested, and the note says it', () => {
  const { plan: after, search } = answered([answer({ counter_dates: ['2026-11-09', '2026-11-16'] })])
  assert.equal(after.asked, null)
  assert.equal(recommendSlot({ plan: after }).slot.date, '2026-11-11')
  assert.match(customerDaysNote(after), /The customer asked for Mon, Nov 9 and Mon, Nov 16, but those days have no room, or are too soon or after the due date\.$/)
  assert.equal(askedDaySlot({ ...search, fromDate: '2026-11-10' }), null)
})

test('the day picked on the proposal page is recommended as it is held, even with short notice', () => {
  const { plan: after } = answered([answer({
    response_via: 'CUSTOMER_LINK', counter_dates: ['2026-11-09'], counter_day_part: 'AFTERNOON',
    alternatives: [{ date: '2026-11-09', windowStart: '12:00', workStart: '12:15', technicianIds: [5] }],
  })])
  const recommended = recommendSlot({ plan: after })
  assert.deepEqual([recommended.slot.date, recommended.slot.internalStart, recommended.slot.technicianIds], ['2026-11-09', '12:15', ['5']])
  assert.match(recommended.reason, /^The customer picked this day on the proposal page/)
})

test('a picked day that lost its hold is only a day the customer asked for', () => {
  const picked = answer({
    response_via: 'CUSTOMER_LINK', counter_dates: ['2026-11-11'], counter_day_part: 'AFTERNOON',
    alternatives: [{ date: '2026-11-11', windowStart: '12:00', workStart: '12:15', technicianIds: [5] }],
  })
  const notSent = answer({ id: 71, status: 'CANCELLED', sent_at: '2026-11-05T18:00:00Z', counter_dates: null, invitation_failed_at: '2026-11-05T18:00:05Z' })
  const recommended = recommendSlot({ plan: answered([notSent, picked]).plan })
  assert.deepEqual([recommended.slot.date, recommended.slot.internalStart, recommended.slot.technicianIds], ['2026-11-11', '12:00', ['4']])
  assert.equal(recommended.reason, 'The customer asked for this day.')
})

test('an overdue request also starts with the days the customer asked for', () => {
  const { plan: after } = answered([answer({ counter_dates: ['2026-11-12'], service_proposal_options: offered('2026-11-10') })],
    { request: { ...ready, dueOn: '2026-11-04' } })
  assert.equal(after.overdue, true)
  assert.equal(after.earliest.date, '2026-11-11')
  assert.deepEqual([recommendSlot({ plan: after }).kind, recommendSlot({ plan: after }).slot.date], ['ASKED', '2026-11-12'])
})

test('once a visit handled the answer, the asked days no longer come first but the declined ones stay out', () => {
  const { plan: after } = answered([answer({ answer_handled_at: '2026-11-05T18:00:00Z' })])
  assert.equal(after.asked, null)
  assert.equal(recommendSlot({ plan: after }).slot.date, '2026-11-11')
})
