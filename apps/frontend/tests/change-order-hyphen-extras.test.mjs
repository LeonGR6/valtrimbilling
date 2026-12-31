import assert from 'node:assert/strict'
import test from 'node:test'

import {
  describeCreatedExtras,
  extraKind,
  extraScope,
  groupHyphenExtras,
  toCreateExtrasPayload,
  toHyphenExtra,
} from '../src/features/change-orders/utils/hyphenExtras.js'

// Sample values, no real person.
const extra = (changes = {}) => toHyphenExtra({
  order_id: 1, po_number: 'PO_1', order_type: 'ExtraPO', status: 'OPEN', has_original: true, order_total: '-260.00',
  notes: ['Repaint 3 doors.'], lot: '0072', job_id: 5, job_code: '100', community: 'OAK', dismissed: false,
  lines: [{ description: '_Back Charge EPO' }], change_orders: [], without_po: null, ...changes,
})
const co = (changes = {}) => ({ id: 9, number: 'CO-0009', status: 'PENDING', amount: '614.84', job_code: '100', community: 'OAK', lots: '72', ...changes })
const keysOf = (order) => Object.entries(groupHyphenExtras([order])).filter(([, items]) => items.length > 0).map(([key]) => key)

test('only extra work is offered: not the contract, not a warranty visit at $0', () => {
  assert.equal(extraKind(extra()), 'BACK_CHARGE')
  assert.equal(extraKind(extra({ order_total: 614.84 })), 'EXTRA')
  assert.equal(extraKind(extra({ order_total: 0 })), null)
  const contract = (description) => extraKind(extra({ order_type: 'PurchaseOrder', order_total: 29.3, lines: [{ description }] }))
  assert.equal(contract('_Lot 75 - (2) Spring Hinges - CO 3'), 'EXTRA')
  assert.equal(contract('Jamb made onsite - CO #2'), 'EXTRA')
  assert.equal(contract('Finish Carpentry - Lot: 0025 Pln: AD7  Ele: 38 - POWDERRM'), null)
  assert.equal(contract('Int Millwork & Fin Hdw - Lot: 0048'), null)
  assert.equal(contract('Base Model'), null)
  // The contract with a new price: the Change Order it names only tells why. Its Draw bills it.
  assert.equal(contract('Base Model, CarpFin, Install Ext Frames, C/O #1:  Purchasing - Trade/Price Chang-PO Price Update'), null)
  // A receipt alone has no amount.
  assert.equal(extraKind(extra({ has_original: false, order_total: null })), null)
})

test('the Scope says what the builder wrote, and a back charge without a reason is told', () => {
  assert.deepEqual(extraScope(extra()), { scope: 'Back charge: Repaint 3 doors.', hasReason: true })
  assert.deepEqual(extraScope(extra({ notes: [] })), { scope: 'Back charge', hasReason: false })
  assert.equal(extraScope(extra({ notes: [], lines: [{ description: '_Lot 75 - (2) Spring Hinges - CO 3' }] })).scope, 'Lot 75 - (2) Spring Hinges - CO 3')
})

test('an order goes to one place, by its Extra / CO', () => {
  assert.deepEqual(keysOf(extra()), ['ready'])
  assert.deepEqual(keysOf(extra({ job_id: null })), ['waiting'])
  assert.deepEqual(keysOf(extra({ dismissed: true })), ['dismissed'])
  assert.deepEqual(keysOf(extra({ status: 'CANCELLED' })), [])
  assert.deepEqual(keysOf(extra({ po_number: null })), [])

  const same = { order_total: 614.84 }
  assert.deepEqual(keysOf(extra({ ...same, change_orders: [co()] })), [])
  assert.deepEqual(keysOf(extra({ ...same, status: 'COMPLETE', change_orders: [co()] })), ['finished'])
  assert.deepEqual(keysOf(extra({ ...same, status: 'COMPLETE', change_orders: [co({ status: 'APPROVED' })] })), [])
  assert.deepEqual(keysOf(extra({ status: 'COMPLETE', change_orders: [co({ amount: -260 })] })), []) // Nothing to bill.
  assert.deepEqual(keysOf(extra({ order_total: 700, change_orders: [co()] })), ['different'])
  assert.deepEqual(keysOf(extra({ ...same, status: 'CANCELLED', change_orders: [co()] })), ['different'])
  // One PO on two Extras / COs that add up to it; and one cancelled here, which a person already decided.
  assert.deepEqual(keysOf(extra({ order_total: 100, change_orders: [co({ amount: 60 }), co({ id: 10, amount: 40 })] })), [])
  assert.deepEqual(keysOf(extra({ change_orders: [co({ status: 'CANCELLED' })] })), [])
  // Only a receipt: there is no amount to compare.
  assert.deepEqual(keysOf(extra({ has_original: false, order_total: null, status: 'COMPLETE', change_orders: [co()] })), ['finished'])
})

test('confirming sends the order and its Scope, or the Extra / CO that only lacks the PO #', () => {
  const { ready } = groupHyphenExtras([extra(), extra({ order_id: 2, without_po: { id: 16, number: 'CO-0016' } })])
  assert.deepEqual(toCreateExtrasPayload(ready), [
    { order_id: 1, scope: 'Back charge: Repaint 3 doors.' },
    { order_id: 2, scope: 'Back charge: Repaint 3 doors.', change_order_id: 16 },
  ])
  assert.equal(ready[0].lot, '72')
})

test('the notice says what was done', () => {
  assert.equal(describeCreatedExtras([{ number: 'CO-0099', linked: false }]), 'CO-0099 created. It is waiting for approval.')
  assert.equal(
    describeCreatedExtras([{ number: 'CO-1', linked: false }, { number: 'CO-2', linked: false }, { number: 'CO-0016', linked: true }]),
    '2 Extras / COs created. They are waiting for approval. PO # added to CO-0016.',
  )
})
