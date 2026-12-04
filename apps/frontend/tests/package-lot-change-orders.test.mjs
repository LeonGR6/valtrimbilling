import assert from 'node:assert/strict'
import test from 'node:test'
import {
  describeLotChangeOrderEvent,
  groupPackageLotChangeOrders,
  savedPackageLotIds,
  toPackageLotChangeOrderRow,
} from '../src/features/change-orders/utils/packageLotChangeOrders.js'

const row = (lotId, lotNumber, changeOrderId, number, amount, event, extra = {}) => toPackageLotChangeOrderRow({
  lot_id: lotId,
  lot_number: lotNumber,
  change_order_id: changeOrderId,
  change_order_number: number,
  po_co_number: null,
  line_number: 1,
  location: `Lot ${lotNumber}`,
  scope_of_work: 'Garage door',
  amount: String(amount),
  billing_event: event,
  ...extra,
})

test('a row of package_lot_change_orders is read with its amount and event', () => {
  assert.deepEqual(row(7, '99', 47, 'CO-0047', '125.50', 'EXT', { po_co_number: 'PO 12' }), {
    lotId: '7',
    lotNumber: '99',
    changeOrderId: '47',
    number: 'CO-0047',
    poCoNumber: 'PO 12',
    lineNumber: 1,
    location: 'Lot 99',
    scope: 'Garage door',
    amount: 125.5,
    event: 'EXT',
  })
  assert.equal(row(7, '99', 47, 'CO-0047', 10, null).event, null)
  assert.equal(row(7, '99', 47, 'CO-0047', 10, 'OTHER').event, null)
})

test('the lines of one Extra / CO for one Lot become one entry, by Lot and then CO number', () => {
  const items = groupPackageLotChangeOrders([
    row(8, '100', 47, 'CO-0047', 20, 'DM'),
    row(7, '99', 48, 'CO-0048', 5, null, { scope_of_work: 'Stop' }),
    row(7, '99', 47, 'CO-0047', 0.1, 'HW', { line_number: 2 }),
    row(7, '99', 47, 'CO-0047', 0.2, 'EXT', { scope_of_work: 'Frame' }),
  ])

  assert.deepEqual(items.map((item) => [item.lotNumber, item.number, item.amount, item.events, item.ownEvent, item.scopes]), [
    ['99', 'CO-0047', 0.3, ['EXT', 'HW'], false, ['Garage door', 'Frame']],
    ['99', 'CO-0048', 5, [], true, ['Stop']],
    ['100', 'CO-0047', 20, ['DM'], false, ['Garage door']],
  ])
  assert.deepEqual(groupPackageLotChangeOrders(), [])
})

test('the notice says which event an entry goes with', () => {
  assert.equal(describeLotChangeOrderEvent({ events: ['EXT'], ownEvent: false }), 'goes with EXT')
  assert.equal(describeLotChangeOrderEvent({ events: ['EXT', 'HW'], ownEvent: false }), 'goes with EXT and HW')
  assert.equal(describeLotChangeOrderEvent({ events: ['EXT', 'DM', 'HW'], ownEvent: true }), 'goes with EXT, DM and HW; part needs an event of its own')
  assert.equal(describeLotChangeOrderEvent({ events: [], ownEvent: true }), 'needs an event of its own')
})

test('the Lots of a saved Package are the Lots of all its lines, once each, and none once it is cancelled', () => {
  const record = {
    status: 'DRAFT',
    persistedDrawLines: [{ lotId: 12 }, { lotId: 3 }, { lotId: 12 }],
    persistedHardwareLines: [{ lotId: 3 }],
    persistedUtilityLines: [{ lotId: null }, { lotId: 40 }],
    persistedOptionLines: [{ lotId: '7' }],
  }
  assert.deepEqual(savedPackageLotIds(record), ['3', '7', '12', '40'])
  assert.deepEqual(savedPackageLotIds({ ...record, status: 'CANCELLED' }), [])
  assert.deepEqual(savedPackageLotIds({ status: 'DRAFT' }), [])
  assert.deepEqual(savedPackageLotIds(undefined), [])
})
