import assert from 'node:assert/strict'
import test from 'node:test'

import {
  applyHyphenDates,
  followingChanges,
  proposeHyphenDates,
  shortDate,
  toCalendarOrder,
} from '../src/features/calendar/utils/hyphenDates.js'

const today = '2026-12-21'
const jobs = [{
  id: 1, code: '100', community: 'OAK', builder: 'SAMPLE',
  sequenceSheet: { phases: [{ id: 10, name: '1', building: '', lots: [{ id: 25, lotNumber: '25' }, { id: 26, lotNumber: '26' }] }] },
}]
const schedule = (id, date, changes = {}) => ({
  id, variant: 'BASE', date, dateOwner: 'SUPERVISOR', note: '', confirmed: false, lotIds: [25, 26], history: [], ...changes,
})
const activity = (dm = {}, stages = {}) => ({
  id: 5, jobId: 1, phaseId: 10, lotIds: [25, 26], supervisorName: '', superintendentName: '', notes: '',
  stages: [
    { type: 'EXT', schedules: [schedule(1, '2026-10-14')] },
    { type: 'DM', schedules: stages.dm ?? [schedule(2, '2026-12-29', dm)] },
    { type: 'HW', schedules: [schedule(3, '2027-01-12', stages.hw)] },
  ],
})
const order = (lotId, start, changes = {}) => toCalendarOrder({
  order_id: lotId, order_type: 'PurchaseOrder', task_name: 'Finish Carpentry [1]', lot_id: lotId, order_total: 100,
  start_date: start, end_date: '2027-01-14', lines: ['Finish Carpentry'], ...changes,
})
const both = [order(25, '2027-01-11'), order(26, '2027-01-12')]
const propose = (orders, target = activity(), kept = []) => proposeHyphenDates({ orders, activities: [target], jobs, today, kept })
const configuration = { extToDmWeeks: 6, shutterBeforeDmWeeks: 1, dmToHwWeeks: 2 }

test('an event on another date is proposed for the first day Hyphen has any of its Lots', () => {
  const [group] = propose(both)
  assert.deepEqual(group.items.map(({ eventType, from, to, until, reason }) => [eventType, from, to, until, reason]), [
    ['DM', '2026-12-29', '2027-01-11', '2027-01-14', null],
  ])
  assert.equal(shortDate('2027-01-11'), '1/11')
})

test('nothing is proposed when the date fits, is in the past, was kept, or is not contract work', () => {
  assert.deepEqual(propose(both, activity({ date: '2027-01-12' })), [])
  assert.deepEqual(propose([order(25, '2026-12-01'), order(26, '2026-12-01')]), [])
  assert.deepEqual(propose(both, activity(), ['2|2027-01-11']), [])
  assert.equal(propose(both, activity(), ['2|2027-01-08']).length, 1) // Another date was kept, not this one.
  assert.deepEqual(propose([order(25, '2027-01-11', { order_type: 'ExtraPO' })]), [])
  assert.deepEqual(propose([order(25, '2027-01-11', { task_name: 'Warranty Task - Garage' })]), [])
  assert.deepEqual(propose([order(99, '2027-01-11')]), [])
  assert.deepEqual(propose(both, activity({ date: '2026-12-01' })), []) // Done weeks ago.
})

test('what Hyphen should not decide alone says why', () => {
  assert.equal(propose(both, activity({ date: '2026-12-17', confirmed: true }))[0].items[0].reason, 'past')
  assert.equal(propose(both, activity({ confirmed: true }))[0].items[0].reason, 'confirmed')
  const [partial] = propose([both[0]])
  assert.deepEqual([partial.items[0].reason, partial.items[0].coveredCount, partial.items[0].lotCount], ['partial', 1, 2])
})

test('confirming moves the event like dragging it, with a note, and tells what follows', () => {
  const [{ draft, items }] = propose(both)
  const moved = applyHyphenDates(draft, items, { configuration, today })
  assert.equal(moved.dmDate, '2027-01-11')
  assert.equal(moved.dmDateNote, 'Hyphen on 12/21 to 1/11')
  assert.equal(moved.extDate, draft.extDate)
  assert.deepEqual(followingChanges(draft, moved, items), [{ label: 'HW', from: '2027-01-12', to: moved.hwDate }])
  assert.ok(moved.hwDate > '2027-01-11')
  assert.deepEqual(applyHyphenDates(draft, [], { configuration, today }), draft)

  // The Superintendent confirmed the other dates.
  const [confirmed] = propose(both, activity({ confirmed: true }, { hw: { confirmed: true } }))
  const unconfirmed = applyHyphenDates(confirmed.draft, confirmed.items, { configuration, today })
  assert.deepEqual([unconfirmed.dmConfirmed, unconfirmed.hwConfirmed], [false, false])
})

test('a note that is already full is not cut', () => {
  const full = 'x'.repeat(95)
  const [{ draft, items }] = propose(both, activity({ note: full }))
  assert.equal(applyHyphenDates(draft, items, { configuration, today }).dmDateNote, full)
  const [second] = propose(both, activity({ note: 'On 12/9 to 12/29' }))
  assert.equal(applyHyphenDates(second.draft, second.items, { configuration, today }).dmDateNote, 'On 12/9 to 12/29\nHyphen on 12/21 to 1/11')
})

test('a divided event moves only the part of its Lots', () => {
  const divided = activity({}, { dm: [
    schedule(21, '2026-12-29', { variant: 'DIVISION', lotIds: [25] }),
    schedule(22, '2026-12-30', { variant: 'DIVISION', lotIds: [26] }),
  ] })
  const [{ draft, items }] = propose([order(26, '2027-01-12')], divided)
  assert.deepEqual(items.map((item) => [item.scheduleId, item.reason]), [[22, null]])
  const moved = applyHyphenDates(draft, items, { configuration, today })
  assert.deepEqual(moved.dmSplitParts.map((part) => [part.date, part.note]), [['2026-12-29', ''], ['2027-01-12', 'Hyphen on 12/21 to 1/12']])
  assert.deepEqual(followingChanges(draft, moved, items), [])
})
