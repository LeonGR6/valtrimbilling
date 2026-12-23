import assert from 'node:assert/strict'
import test from 'node:test'

import {
  compareWithHyphen,
  newPackageLines,
  savedPackageLines,
  suggestedDifference,
  toDrawOrder,
} from '../src/features/draw-invoice/utils/hyphenPackageCheck.js'
import { eventOfTask } from '../src/features/hyphen-orders/services/hyphenTask.js'

// Sample values.
const draws = [{ eventType: 'EXT' }, { eventType: 'DM' }, { eventType: 'HW' }]
const order = (changes = {}) => toDrawOrder({
  order_id: 1, po_number: 'PO-1', order_type: 'PurchaseOrder', task_name: 'Finish Carpentry [A _ 1]',
  lot_id: 25, order_total: '7235.60', options_total: '797.00', lines: ['Finish Carpentry - Lot: 0025'], ...changes,
})
const line = (changes = {}) => ({ lotId: 25, lotNumber: '25', drawNumber: 2, eventType: 'DM', amount: 6077.4, ...changes })
const packageOf = (lines, options = [{ lotId: 25, amount: 797 }], other = false) => ({ lines, options, other })

test('a task is one event of the Calendar', () => {
  assert.equal(eventOfTask('Exterior Doors / Jambs [1 _ 2 _ 5260-31][ON]'), 'EXT')
  assert.equal(eventOfTask('Finish Carpentry - Set Ext Door Jambs [2 A]'), 'EXT')
  assert.equal(eventOfTask('Exterior - Trim/Door Jambs [3 C]'), 'EXT')
  assert.equal(eventOfTask('Finish Carpentry [1 _ 2 _ 5640-31][ON]'), 'DM')
  assert.equal(eventOfTask('Interior Millwork / Finish Hardware [1 _ 5640-32][ON]'), 'HW')
  assert.equal(eventOfTask('Warranty Task - Garage'), null)
  assert.equal(eventOfTask(null), null)
})

test('the Package is compared Lot by Lot, prices apart from Options', () => {
  const check = compareWithHyphen(packageOf([line()], [{ lotId: 25, amount: 795 }]), [order()], draws)
  assert.equal(check.complete, true)
  assert.deepEqual(
    [check.app, check.hyphen, check.difference, check.planDifference, check.optionsDifference],
    [6872.4, 7235.6, 363.2, 361.2, 2],
  )
  assert.deepEqual(check.poNumbers, ['PO-1'])
  assert.equal(compareWithHyphen(packageOf([line({ amount: 6438.6 })]), [order()], draws).difference, 0)
})

test('only the PO of the same Lot and event counts; several POs of one task add up', () => {
  const nothing = (orders) => assert.equal(compareWithHyphen(packageOf([line()]), orders, draws), null)
  nothing([])
  nothing([order({ lot_id: 26 })])
  nothing([order({ task_name: 'Interior Millwork / Finish Hardware' })])
  // An extra is billed on its own Extra / CO.
  nothing([order({ order_type: 'ExtraPO', order_total: 600 })])
  nothing([order({ order_total: 29.3, lines: ['(2) Spring Hinges - CO 3'] })])

  const two = compareWithHyphen(packageOf([line()]), [order(), order({ order_id: 2, po_number: 'PO-2', order_total: 100, options_total: 0 })], draws)
  assert.deepEqual([two.hyphen, two.poNumbers], [7335.6, ['PO-1', 'PO-2']])
})

test('an event shared by two Draws is not compared: one PO would cover both', () => {
  assert.equal(compareWithHyphen(packageOf([line()]), [order()], [...draws, { eventType: 'DM' }]), null)
})

test('a Lot without its PO is told and left out of the totals', () => {
  const check = compareWithHyphen(packageOf([line(), line({ lotId: 26, lotNumber: '26' })]), [order()], draws)
  assert.deepEqual([check.complete, check.missing, check.hyphen, check.app], [false, ['26'], 7235.6, 6874.4])
  // A Lot with two Draws needs the PO of both.
  const both = compareWithHyphen(packageOf([line(), line({ eventType: 'HW', amount: 1500 })]), [order()], draws)
  assert.equal(both, null)
})

test('the invoice is filled in only when the POs cover the whole Package', () => {
  const invoice = (amount, net = amount) => ({ grossAmount: amount, netAmount: net })
  const check = compareWithHyphen(packageOf([line()]), [order()], draws)
  const suggestion = suggestedDifference(check, invoice(6874.4))
  assert.equal(suggestion.amount, 361.2)
  assert.match(suggestion.reason, /POs in Hyphen add up to \$7,235\.60: PO-1\./)

  assert.equal(suggestedDifference(null, invoice(1)), null)
  assert.equal(suggestedDifference(check, null), null)
  assert.equal(suggestedDifference(check, invoice(6874.4, 6500)), null) // Retention or WRAP.
  assert.equal(suggestedDifference(check, invoice(7000)), null) // The Package bills something else too.
  assert.equal(suggestedDifference({ ...check, complete: false }, invoice(6874.4)), null)
  assert.equal(suggestedDifference({ ...check, difference: 0 }, invoice(6874.4)), null)
  // Taking off money is held to the limit of the invoice ($10 here).
  assert.equal(suggestedDifference({ ...check, difference: -8 }, invoice(6874.4)).amount, -8)
  assert.equal(suggestedDifference({ ...check, difference: -80 }, invoice(6874.4)), null)
  const utility = compareWithHyphen(packageOf([line()], undefined, true), [order()], draws)
  assert.equal(utility.complete, false)
})

test('a saved and a new Package read the same', () => {
  const saved = savedPackageLines({
    persistedDrawLines: [
      { lotId: 25, lotNumber: '25', drawIndex: 1, eventType: 'DM', baseDrawAmount: 6000, hardwareAmount: 77.4 },
      { lotId: 90, lotNumber: 'UTILITY-1', eventType: 'DM', baseDrawAmount: 0, isUtilityBuilding: true },
    ],
    persistedOptionLines: [{ lotId: 25, price: 797 }],
  })
  assert.deepEqual(saved, { lines: [line()], options: [{ lotId: 25, amount: 797 }], other: true })

  const fresh = newPackageLines({
    selections: [{ lotId: 25, drawIndex: 1 }],
    draws,
    summary: {
      selectedRows: [{ id: 25, lotNumber: '25', drawAmounts: [2532.25, 6077.4, 1519.35] }],
      optionRows: [{ lotId: 25, price: 797 }],
      hardwareIsDue: false,
      hardwareRows: [],
      utilityCount: 0,
    },
  })
  assert.deepEqual(fresh, { lines: [line()], options: [{ lotId: 25, amount: 797 }], other: false })
})
