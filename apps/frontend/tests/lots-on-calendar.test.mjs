import assert from 'node:assert/strict'
import test from 'node:test'
import { toSequenceSheetPhaseRpc } from '../src/features/sequence-sheets/services/sequenceSheetRecord.js'
import { lotsOnCalendar } from '../src/features/sequence-sheets/utils/lotsOnCalendar.js'

const error = (detail, hint = 'LOTS_ON_CALENDAR') => ({ code: '23514', message: 'Lot 24 cannot be removed: it is on the Calendar', hint, details: detail })

test('the events a removed Lot is in are named with their dates', () => {
  assert.deepEqual(lotsOnCalendar(error(JSON.stringify({
    lots: 'Lot 24',
    events: [{ type: 'EXT', variant: 'BASE', date: '2027-01-19' }, { type: 'HW', variant: 'LOCK_UP', date: '2027-03-10' }],
    cancels_activity: false,
  }))), { lots: 'Lot 24', events: ['EXT, Jan 19, 2027', 'HW lock-up, Mar 10, 2027'], cancelsActivity: false })
})

test('any other error is left as it is', () => {
  assert.equal(lotsOnCalendar(error('{"lots":"Lot 24"}', null)), null)
  assert.equal(lotsOnCalendar(error('not json')), null)
  assert.equal(lotsOnCalendar(null), null)
})

test('the Calendar is only touched when the person agreed', () => {
  const phase = { phaseName: 'model', building: '', lots: [{ id: 1, lotNumber: '12', planId: 2, optionIds: [] }] }
  assert.ok(!('p_remove_from_calendar' in toSequenceSheetPhaseRpc(1, 2, phase)))
  assert.equal(toSequenceSheetPhaseRpc(1, 2, phase, { removeFromCalendar: true }).p_remove_from_calendar, true)
})
