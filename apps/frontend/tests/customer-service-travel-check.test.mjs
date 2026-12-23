import test from 'node:test'
import assert from 'node:assert/strict'
import customerServiceMockDatabase from './fixtures/customerServiceMockDatabase.mjs'
import {
  applyAppointmentsToRequests, manualTravelChecks, toPlanningTechnicians,
} from '../src/features/customer-service/utils/appointmentRecords.js'
import { californiaInstant } from '../src/features/customer-service/utils/customerServiceScheduling.js'
import { scheduledDelayMargins, scheduledLegKeys } from '../src/features/customer-service/utils/proposalDraft.js'
import { lateVisitsNote, travelCheckSummary, upcomingTravelCheck } from '../src/features/customer-service/utils/travelCheck.js'

// Thursday 12 Nov 2026 with Jorge (docs/customer-service-proposal-fit-plan.md, section 3):
// CS-2496 8:00–8:30, CS-2022 8:45–9:15 (both 8–10) and CS-2497 10:00–10:45 (10–12).
const roster = [{ id: 4, name: 'Jorge Murillo', isActive: true }, { id: 5, name: 'Helper', isActive: true }]
const technicians = toPlanningTechnicians(roster)
const mockConfirmed = customerServiceMockDatabase.requests.find((request) => request.workflowStage === 'CONFIRMED')
const confirmed = (id, requestNumber) => {
  const request = { ...mockConfirmed, id, requestNumber }
  delete request.technicianIds
  delete request.customerWindow
  delete request.internalSlot
  return request
}
const at = (time) => californiaInstant('2026-11-12', time).toISOString()
const appointment = (requestId, windowStart, windowEnd, workStart, workEnd) => ({
  id: requestId, request_id: requestId, technician_ids: [4],
  window_starts_at: at(windowStart), window_ends_at: at(windowEnd), starts_at: at(workStart), ends_at: at(workEnd),
  pickup_minutes: 10, state: 'SCHEDULED', acceptance: 'CUSTOMER_ACCEPTED_PROPOSAL', updated_at: '2026-11-10T11:00:00Z',
})
const requests = applyAppointmentsToRequests(
  [confirmed(1496, 'CS-2496'), confirmed(1022, 'CS-2022'), confirmed(1497, 'CS-2497')],
  [
    appointment(1496, '08:00', '10:00', '08:00', '08:30'),
    appointment(1022, '08:00', '10:00', '08:45', '09:15'),
    appointment(1497, '10:00', '12:00', '10:00', '10:45'),
  ],
  roster,
)
const check = { targetDate: '2026-11-12', checkedAt: '2026-11-12T00:00:00Z', legs: 2, refreshed: 2, failed: 0 }

test('each scheduled visit of a day has its delay margin from the saved legs', () => {
  const travelMinutes = { '1496>1022': 0, '1022>1497': 23 }
  assert.deepEqual(scheduledDelayMargins({ requests, technicians, date: '2026-11-12', travelMinutes }), {
    1496: 40, 1022: 35, 1497: 65,
  })
  // Another day has no visits.
  assert.deepEqual(scheduledDelayMargins({ requests, technicians, date: '2026-11-13', travelMinutes }), {})
})

test('the traffic check note lists only the visits whose day no longer fits (no minimum since 17 Nov 2026)', () => {
  const quiet = travelCheckSummary({ check, requests, technicians, travelMinutes: { '1496>1022': 0, '1022>1497': 23 } })
  assert.deepEqual([quiet.visits, quiet.late, quiet.unknown, quiet.failedLegs], [3, [], [], 0])

  // Tomorrow's traffic turns CS-2022 → CS-2497 into 92 minutes: CS-2497 starts at 10:57,
  // still inside its window, and CS-2022 can start only 8 min late. Little margin is not a warning.
  const slow = travelCheckSummary({ check, requests, technicians, travelMinutes: { '1496>1022': 0, '1022>1497': 92 } })
  assert.deepEqual(slow.late, [])

  // With 160 minutes CS-2497 would finish 60 min after its window closes at 12:00: it is the
  // customer to call. The two visits before it finish on time, with no margin left (22 Dec 2026).
  const late = { '1496>1022': 0, '1022>1497': 160 }
  const stuck = travelCheckSummary({ check, requests, technicians, travelMinutes: late })
  assert.deepEqual(stuck.late.map((visit) => [visit.requestNumber, visit.margin]), [['CS-2497', -60]])
  assert.deepEqual(scheduledDelayMargins({ requests, technicians, date: '2026-11-12', travelMinutes: late }), {
    1496: 0, 1022: 0, 1497: -60,
  })

  // A leg without minutes leaves the visits before it unknown.
  const pending = travelCheckSummary({ check, requests, technicians, travelMinutes: { '1496>1022': 0 } })
  assert.deepEqual(pending.unknown.map((visit) => visit.requestNumber), ['CS-2022', 'CS-2496'])
})

test('a late visit is listed even if the travel after it is unknown', () => {
  // 80 minutes to CS-2022, from 8:40: it works 10:00–10:30 and finishes, with pickup, at 10:40.
  const margins = scheduledDelayMargins({ requests, technicians, date: '2026-11-12', travelMinutes: { '1496>1022': 80 } })
  assert.deepEqual(margins, { 1496: null, 1022: -40, 1497: 65 })
})

test('the note names each late visit with its own minutes', () => {
  assert.equal(lateVisitsNote([]), '')
  assert.equal(lateVisitsNote([{ requestNumber: 'CS-2497', margin: -60 }]),
    'CS-2497: with this traffic, the visit would finish 60 min after its customer window closes. '
      + 'Tell the customer or move a visit to another technician.')
  assert.equal(lateVisitsNote([{ requestNumber: 'CS-2497', margin: -60 }, { requestNumber: 'CS-2022', margin: -5 }]),
    'CS-2497 (60 min), CS-2022 (5 min): with this traffic, these visits would finish after their customer windows close. '
      + 'Tell the customers or move a visit to another technician.')
})

test('the note shows the next checked date from today on', () => {
  const wednesday = new Date('2026-11-11T17:00:00Z')
  const runs = [
    { targetDate: '2026-11-16', checkedAt: '2026-11-14T00:00:00Z' },
    { targetDate: '2026-11-10', checkedAt: '2026-11-07T00:00:00Z' },
    { targetDate: '2026-11-12', checkedAt: '2026-11-12T00:00:00Z' },
  ]
  assert.equal(upcomingTravelCheck(runs, wednesday).targetDate, '2026-11-12')
  assert.equal(upcomingTravelCheck([], wednesday), null)
})

test('a leg typed by hand below what Google gives is listed, without changing it (P5)', () => {
  assert.deepEqual(scheduledLegKeys({ requests, technicians, date: '2026-11-12' }), ['1496>1022', '1022>1497'])
  const manualChecks = manualTravelChecks([
    // Anelda typed 15 min; the day-before check got 23 from Google at 9:25.
    { from_request_id: 1022, to_request_id: 1497, minutes: 15, source: 'MANUAL', google_minutes: 23 },
    // Typed above Google: nothing to warn.
    { from_request_id: 1496, to_request_id: 1022, minutes: 5, source: 'MANUAL', google_minutes: 0 },
    // Google legs and manual legs never checked are left out.
    { from_request_id: 1497, to_request_id: 1022, minutes: 23, source: 'ROUTES_API', google_minutes: null },
    { from_request_id: 1022, to_request_id: 1496, minutes: 3, source: 'MANUAL', google_minutes: null },
  ])
  assert.deepEqual(manualChecks, {
    '1022>1497': { minutes: 15, googleMinutes: 23 },
    '1496>1022': { minutes: 5, googleMinutes: 0 },
  })
  const summary = travelCheckSummary({
    check, requests, technicians, travelMinutes: { '1496>1022': 5, '1022>1497': 15 }, manualChecks,
  })
  assert.deepEqual(summary.manualBelowGoogle, [
    { key: '1022>1497', from: 'CS-2022', to: 'CS-2497', minutes: 15, googleMinutes: 23 },
  ])
  // The margins still use the typed minutes.
  assert.deepEqual(summary.late, [])
})
