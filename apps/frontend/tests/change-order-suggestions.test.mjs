import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildChangeOrderSuggestions,
  changeOrderLineDates,
  describeChangeOrderEvents,
} from '../src/features/change-orders/utils/changeOrderSuggestions.js'

// Monday 2026-12-07. A monthly cutoff on the 10th is 4 business days away; on the 25th, far away.
const asOfDate = '2026-12-07'
const monthly = (id, day) => ({ id, builderId: id, frequency: 'MONTHLY', anyDate: false, cutoffDay: day })
const jobs = [
  { id: 1, code: '1001', billingSetupVersionId: 'near', isActive: true },
  { id: 2, code: '1002', billingSetupVersionId: 'far', isActive: true },
  { id: 3, code: '1003', billingSetupVersionId: 'any', isActive: true },
]
const versions = [monthly('near', 10), monthly('far', 25), { id: 'any', anyDate: true }]
const order = (id, jobId, extra = {}) => ({
  id, jobId, number: `CO-${id}`, status: 'APPROVED', invoicePackageId: null, totalAmount: 100, lineCount: 1, ...extra,
})

test('the date of a line is its own CO event, else the EXT / DM / HW it goes with; none when it has neither', () => {
  const dates = changeOrderLineDates({
    lines: [
      { id: 1, change_order_id: 9, billing_event: null },
      { id: 2, change_order_id: 9, billing_event: 'EXT', billing_event_date: '2026-12-05' },
      { id: 3, change_order_id: 9, billing_event: 'DM', billing_event_date: null },
      { id: 4, change_order_id: 9, billing_event: null },
    ],
    events: [{ id: 50, scheduled_date: '2026-12-04' }],
    eventLots: [{ event_id: 50, line_id: 1 }],
  })
  assert.deepEqual(dates['9'], [
    { lineId: 1, event: 'OWN', date: '2026-12-04' },
    { lineId: 2, event: 'EXT', date: '2026-12-05' },
    { lineId: 3, event: 'DM', date: '' },
    { lineId: 4, event: 'OWN', date: '' },
  ])
  assert.equal(
    describeChangeOrderEvents(dates['9'], (value) => value),
    'Own event 2026-12-04 · EXT 2026-12-05',
  )
})

test('an approved Extra / CO is suggested when all its work is done by the Builder cutoff', () => {
  const lineDates = {
    10: [{ lineId: 1, event: 'OWN', date: '2026-12-04' }],
    11: [{ lineId: 2, event: 'OWN', date: '2026-12-15' }],
    12: [{ lineId: 3, event: 'OWN', date: '2026-11-20' }],
    13: [{ lineId: 4, event: 'OWN', date: '2026-12-01' }],
    14: [{ lineId: 5, event: 'OWN', date: '2026-12-08' }],
    15: [{ lineId: 6, event: 'OWN', date: '2026-12-01' }, { lineId: 7, event: 'EXT', date: '' }],
    16: [{ lineId: 8, event: 'OWN', date: '2026-12-01' }],
    17: [{ lineId: 9, event: 'OWN', date: '2026-12-01' }],
  }
  const { suggestions, waiting } = buildChangeOrderSuggestions({
    orders: [
      order(10, 1), // done Dec 4, cutoff Dec 10 (4 business days): suggested
      order(11, 1), // done Dec 15, after the cutoff: not yet
      order(12, 2), // done Nov 20, by the last cutoff (Nov 25): missed cutoff
      order(13, 2), // done Dec 1, after Nov 25 and the next cutoff is far: waits
      order(14, 3), // any date, done tomorrow: not yet
      order(15, 1), // a line without a date: waiting
      order(16, 1, { invoicePackageId: 7 }), // already has its Package
      order(17, 3), // any date, done: suggested
    ],
    lineDates,
    jobs,
    jobBillingSetupVersions: versions,
    asOfDate,
  })

  assert.deepEqual(
    suggestions.map((item) => [item.order.number, item.mode, item.cutoffDate, item.isMissedCutoff]),
    [
      ['CO-10', 'CUTOFF', '2026-12-10', false],
      ['CO-17', 'ANY_DATE', null, false],
      ['CO-12', 'CUTOFF', '2026-11-25', true],
    ],
  )
  assert.equal(suggestions[0].businessDaysRemaining, 4)
  assert.equal(suggestions[0].readyDate, '2026-12-04')
  assert.deepEqual(waiting.map((item) => [item.order.number, item.undated]), [['CO-15', 1]])
})

test('a credit, a Draft and an inactive Job are never suggested', () => {
  const { suggestions } = buildChangeOrderSuggestions({
    orders: [order(20, 1, { totalAmount: -5 }), order(21, 1, { status: 'DRAFT' }), order(22, 4)],
    lineDates: {
      20: [{ lineId: 1, event: 'OWN', date: '2026-12-01' }],
      21: [{ lineId: 2, event: 'OWN', date: '2026-12-01' }],
      22: [{ lineId: 3, event: 'OWN', date: '2026-12-01' }],
    },
    jobs: [...jobs, { id: 4, code: '1004', billingSetupVersionId: 'near', isActive: false }],
    jobBillingSetupVersions: versions,
    asOfDate,
  })
  assert.deepEqual(suggestions, [])
})
