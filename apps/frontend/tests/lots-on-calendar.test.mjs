import assert from 'node:assert/strict'
import test from 'node:test'
import { calendarChangeMessage, lotsOnCalendar, toCalendarChange } from '../src/features/sequence-sheets/utils/lotsOnCalendar.js'

const error = (detail, hint = 'LOTS_ON_CALENDAR') => ({ code: '23514', message: 'On the Calendar', hint, details: detail })
const EXT = { type: 'EXT', variant: 'BASE', date: '2027-01-19' }

test('the events the Lots leave and join are named with their dates', () => {
  assert.deepEqual(lotsOnCalendar(error(JSON.stringify({
    lots: 'Lot 24', events: [EXT, { type: 'HW', variant: 'LOCK_UP', date: '2027-03-10' }], cancels_activity: false,
  }))), { removed: { lots: 'Lot 24', events: ['EXT, Jan 19, 2027', 'HW lock-up, Mar 10, 2027'] }, added: null, cancelsActivity: false })
  assert.deepEqual(
    lotsOnCalendar(error(JSON.stringify({ added: { lots: 'Lot 30', events: [EXT] }, cancels_activity: false }))),
    { removed: null, added: { lots: 'Lot 30', events: ['EXT, Jan 19, 2027'] }, cancelsActivity: false },
  )
})

test('any other error is left as it is', () => {
  assert.equal(lotsOnCalendar(error('{"lots":"Lot 24"}', null)), null)
  assert.equal(lotsOnCalendar(error('not json')), null)
  assert.equal(lotsOnCalendar(error('null')), null)
  assert.equal(lotsOnCalendar(null), null)
})

test('the message after saving says what changed in the Calendar', () => {
  assert.equal(calendarChangeMessage(null), '')
  assert.equal(calendarChangeMessage(toCalendarChange(null)), '')
  assert.equal(calendarChangeMessage(toCalendarChange({ lots: 'Lot 24', events: [], added: { lots: 'Lot 30', events: [] } })),
    ' Lot 24 removed from the Calendar. Lot 30 added to the Calendar.')
})
