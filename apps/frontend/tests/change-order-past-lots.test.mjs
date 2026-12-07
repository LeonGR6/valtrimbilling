import assert from 'node:assert/strict'
import test from 'node:test'

import {
  toChangeOrderFormValues,
  toChangeOrderLine,
  toLinesPayload,
  buildPastLotSuggestions,
} from '../src/features/change-orders/services/changeOrderRecord.js'
import { linesNeedingEvent } from '../src/features/change-orders/services/changeOrderEventRecord.js'
import {
  EVENT_STATUS,
  PAST_LOT_EVENT,
  evaluatePlaces,
  linkedPlaces,
} from '../src/features/change-orders/utils/calendarEvents.js'
import { eventBreakdown } from '../src/features/change-orders/utils/changeOrderSummary.js'
import { placeEventLine } from '../src/features/change-orders/utils/eventText.js'

const placeRow = (overrides = {}) => ({
  id: 7,
  line_number: 2,
  lot_id: null,
  location: 'Lot 12',
  scope_of_work: 'Attic ladder',
  amount: '100.25',
  past_lot: true,
  ...overrides,
})

test('a line read from the database says whether it is a Past Lot', () => {
  assert.equal(toChangeOrderLine(placeRow()).pastLot, true)
  assert.equal(toChangeOrderLine(placeRow({ past_lot: false })).pastLot, false)
  assert.equal(toChangeOrderLine(placeRow({ past_lot: undefined })).pastLot, false)
})

test('a Past Lot is sent as past_lot with no event, even when an event was chosen before', () => {
  const places = [
    { id: 1, location: 'Lot 12', scope: 'Attic ladder', amount: '100.25', pastLot: true, event: 'EXT' },
    { id: 2, location: 'Lot 13', scope: 'Attic ladder', amount: '50', event: 'EXT' },
    { id: 3, location: 'Sales Office', scope: 'Locks', amount: '20' },
  ]
  const placeLinks = linkedPlaces(evaluatePlaces(places))
  const payload = toLinesPayload({ lines: [], places, placeLinks })

  assert.deepEqual(payload[0], { location: 'Lot 12', scope_of_work: 'Attic ladder', amount: '100.25', past_lot: true })
  assert.deepEqual(payload[1], { location: 'Lot 13', scope_of_work: 'Attic ladder', amount: '50', billing_event: 'EXT' })
  assert.equal('past_lot' in payload[2], false)
})

test('the form opens a saved Past Lot ticked', () => {
  const order = {
    number: 'CO-0001',
    builderId: 1,
    jobId: 2,
    status: 'DRAFT',
    lines: [
      toChangeOrderLine(placeRow()),
      toChangeOrderLine(placeRow({ id: 8, line_number: 3, location: 'Sales Office', past_lot: false })),
    ],
    planRules: [],
    coverage: { mode: 'lots' },
  }
  const values = toChangeOrderFormValues(order)
  assert.equal(values.placeLines[0].pastLot, true)
  assert.equal(values.placeLines[1].pastLot, undefined)
})

test('a Past Lot needs no event: not in the summary of what needs one, nor waiting for one', () => {
  const evaluations = evaluatePlaces([
    { id: 1, location: 'Lot 12', scope: 'x', amount: '1', pastLot: true },
    { id: 2, location: 'Sales Office', scope: 'x', amount: '1' },
  ])
  assert.equal(evaluations[0].status, EVENT_STATUS.PAST_LOT)
  assert.equal(evaluations[0].event, PAST_LOT_EVENT)
  assert.equal(evaluations[0].linked, false)
  assert.match(placeEventLine(evaluations[0]), /Past Lot/u)

  const breakdown = eventBreakdown([], evaluations)
  assert.deepEqual(breakdown.parts.map((part) => [part.label, part.count]), [['Own event', 1], ['Past Lot', 1]])
  assert.equal(breakdown.needOwn, 0)

  const lines = [
    { id: 1, pastLot: true, billingEvent: null },
    { id: 2, pastLot: false, billingEvent: null },
  ]
  assert.deepEqual(linesNeedingEvent(lines, []).map((line) => line.id), [2])
})

test('Draw & Invoice lists Draft, Pending and Approved Extras / COs with Past Lots, not invoiced, approved first', () => {
  const order = (id, number, status, extra = {}) => ({ id, number, status, invoicePackageId: null, totalAmount: 100, ...extra })
  const orders = [
    order(1, 'CO-0073', 'DRAFT'),
    order(2, 'CO-0010', 'APPROVED'),
    order(3, 'CO-0011', 'APPROVED', { invoicePackageId: 9 }),
    order(4, 'CO-0012', 'CANCELLED'),
    order(5, 'CO-0013', 'PENDING'),
    order(6, 'CO-0014', 'APPROVED'),
  ]
  const line = (id, changeOrderId, lineNumber, amount) => ({
    id, change_order_id: changeOrderId, line_number: lineNumber, location: `Lot ${id}`, scope_of_work: 'Door', amount,
  })
  const lines = [line(11, 1, 2, '10.10'), line(10, 1, 1, '20.20'), line(12, 2, 1, 5), line(13, 3, 1, 5), line(14, 4, 1, 5), line(15, 5, 1, 7)]

  const listed = buildPastLotSuggestions(orders, lines)
  assert.deepEqual(listed.map((item) => [item.number, item.ready]), [
    ['CO-0010', true], ['CO-0013', false], ['CO-0073', false],
  ])
  const draft = listed.find((item) => item.number === 'CO-0073')
  assert.equal(draft.pastLotCount, 2)
  assert.equal(draft.pastLotAmount, 30.3)
  assert.deepEqual(draft.lines.map((item) => item.location), ['Lot 10', 'Lot 11'])
})
