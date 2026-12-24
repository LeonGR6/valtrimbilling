import assert from 'node:assert/strict'
import test from 'node:test'

import { compareWithKb, kbReviewText } from '../src/features/draw-invoice/utils/kbPackageCheck.js'

// Sample values: a Plan of $4,001 billed 60 / 20 / 20, and $100 of Options in Draw 3.
const NOW = new Date('2026-12-22T20:00:00Z')
const order = (draw, amount, changes = {}) => ({
  orderNumber: `90000000${draw}`, draw, amount, goneAt: null, changedFrom: null, ...changes,
})
const lot = (changes = {}) => ({
  lotId: 25, repeated: false, accepted: null,
  expected: [{ draw: 1, amount: 2400.6 }, { draw: 2, amount: 800.2 }, { draw: 3, amount: 900.2 }],
  orders: [order(1, 2401), order(2, 800), order(3, 900)], ...changes,
})
const kb = (lots = [lot()], changes = {}) => ({
  state: 'READY', readAt: '2026-12-22T17:00:00Z', readFailed: false, optionsDraw: 3, lots, ...changes,
})
const AMOUNTS = { 1: 2400.6, 2: 800.2, 3: 800.2 }
const line = (drawNumber, changes = {}) => ({ lotId: 25, lotNumber: '25', drawNumber, amount: AMOUNTS[drawNumber], ...changes })
const packageOf = (lines, options = [], other = false) => ({ lines, options, other })
const option = { lotId: 25, amount: 100 }
const compare = (pack, orders = kb()) => compareWithKb(pack, orders, NOW)

test('nothing is said of another Builder, nor of a Package without a Lot / Draw', () => {
  assert.equal(compare(packageOf([line(1)]), null), null)
  assert.equal(compare(packageOf([], [option])), null)
})

test('a Job that cannot be compared says so, and asks nothing', () => {
  for (const state of ['NOT_LINKED', 'NOT_READ']) {
    const check = compare(packageOf([line(1)]), { state })
    assert.equal(check.state, state)
    assert.equal(kbReviewText(check), null)
  }
})

test('every order for its amount, up to the dollar KB Home rounds, is a match', () => {
  const check = compare(packageOf([line(1), line(2), line(3)], [option]))
  assert.deepEqual(check.rows.map((row) => row.state), ['SAME', 'SAME', 'SAME'])
  assert.deepEqual([check.kb, check.app, check.difference, check.matches], [4101, 4101, 0, 3])
  assert.equal(kbReviewText(check), null)
  assert.equal(check.outdated, false)
})

test('another amount has to be looked at', () => {
  const check = compare(packageOf([line(1), line(2)]), kb([lot({ orders: [order(1, 2426), order(2, 800)] })]))
  assert.deepEqual(check.rows.map((row) => row.state), ['DIFFERENT', 'SAME'])
  assert.equal(check.rows[0].difference, 25.4)
  assert.equal(kbReviewText(check), 'KB Home has another amount: Lot 25 Draw 1.')
})

test('the PDF of the order tells which Option is not the same, only on its Draw', () => {
  const optionDifferences = [{ code: 'X1', kb: 87, valtrim: 100, state: 'DIFFERENT' }]
  const wrong = kb([lot({ optionDifferences, orders: [order(1, 2426), order(3, 887)] })])
  const rows = compare(packageOf([line(1), line(3)], [option]), wrong).rows
  assert.deepEqual(rows.map((row) => row.optionDifferences), [[], optionDifferences])
  assert.deepEqual(compare(packageOf([line(3)], [option]), kb([lot({ optionDifferences })])).rows[0].optionDifferences, [])
})

test('an order missing and an order taken back are not the same', () => {
  const orders = [order(1, 2401, { goneAt: '2026-12-22T17:00:00Z' })]
  const check = compare(packageOf([line(1), line(2)]), kb([lot({ orders })]))
  assert.deepEqual(check.rows.map((row) => row.state), ['GONE', 'NO_ORDER'])
  assert.equal(kbReviewText(check), 'KB Home took the order back: Lot 25 Draw 1. No KB Home order yet: Lot 25 Draw 2.')
  assert.equal(check.kb, 0)
  // An order that replaces the one taken back is the one that counts.
  const replaced = compare(packageOf([line(1)]), kb([lot({ orders: [...orders, order(1, 2401, { orderNumber: '900000009' })] })]))
  assert.deepEqual([replaced.rows[0].state, replaced.rows[0].orderNumbers], ['SAME', ['900000009']])
})

test('two orders of one Draw add up, and one of an unknown Draw is told', () => {
  const two = compare(packageOf([line(1)]), kb([lot({ orders: [order(1, 2000), order(1, 401)] })]))
  assert.deepEqual([two.rows[0].state, two.rows[0].kb], ['SAME', 2401])
  const unknown = compare(packageOf([line(1)]), kb([lot({ orders: [order(null, 2401)] })]))
  assert.deepEqual([unknown.rows[0].state, unknown.rows[0].unknownOrders], ['NO_ORDER', 1])
})

test('a changed order is told when it matches now, and a problem when it does not', () => {
  const orders = (amount) => kb([lot({ orders: [order(1, amount, { changedFrom: 2300 })] })])
  const matches = compare(packageOf([line(1)]), orders(2401))
  assert.equal(kbReviewText(matches), null)
  assert.equal(matches.told[0], 'KB Home changed the order and it now matches: Lot 25 Draw 1.')
  const differs = compare(packageOf([line(1)]), orders(2500))
  assert.equal(differs.rows[0].changedFrom, 2300)
  assert.ok(kbReviewText(differs))
})

test('the Options that KB Home pays and the Package does not bill are explained', () => {
  const check = compare(packageOf([line(3)]))
  assert.deepEqual([check.rows[0].state, check.rows[0].optionsNotBilled], ['DIFFERENT', 100])
  assert.equal(kbReviewText(check), 'KB Home also pays $100.00 of Options that this Package does not bill: Lot 25 Draw 3.')
  // Options of a Draw that is somewhere else are only told.
  const stray = compare(packageOf([line(1)], [option]))
  assert.equal(stray.rows[0].state, 'SAME')
  assert.equal(stray.told.length, 1)
})

test('a difference accepted in KB Orders asks nothing, while the Package bills what was looked at', () => {
  const looked = kb([lot({ accepted: { by: 'Sample Admin', note: 'Agreed' }, orders: [order(1, 2413)] })])
  const check = compare(packageOf([line(1)]), looked)
  assert.equal(check.rows[0].state, 'DIFFERENT')
  assert.equal(kbReviewText(check), null)
  assert.equal(check.told.length, 1)
  assert.ok(kbReviewText(compare(packageOf([line(1, { amount: 2000 })]), looked)))
  // It is about the amount: a missing order is still a problem.
  assert.ok(kbReviewText(compare(packageOf([line(2)]), looked)))
})

test('a repeated or unknown Lot is never taken as right', () => {
  for (const lots of [[lot({ repeated: true })], []]) {
    const check = compare(packageOf([line(1)]), kb(lots))
    assert.equal(check.rows[0].state, 'NOT_COMPARED')
    assert.ok(kbReviewText(check))
  }
})

test('what is billed apart is told, and an old or failed read is said', () => {
  const check = compare(packageOf([line(1), line(null, { amount: 50 })]))
  assert.equal(check.rows.length, 1)
  assert.equal(check.told.length, 1)
  assert.equal(compare(packageOf([line(1)]), kb([lot()], { readFailed: true })).outdated, true)
  assert.equal(compare(packageOf([line(1)]), kb([lot()], { readAt: '2026-12-15T17:00:00Z' })).outdated, true)
})

test('a house that has not reached the stage of its Draw is a problem, an unknown stage is not', () => {
  const orders = (reached) => kb([lot({ orders: [order(1, 2401, { stage: '225', payStage: '330', reached })] })])
  const early = compare(packageOf([line(1)]), orders(false))
  assert.equal(early.rows[0].state, 'SAME')
  assert.deepEqual(early.rows[0].early, { stage: '225', payStage: '330' })
  assert.equal(kbReviewText(early), 'The house has not reached the stage KB Home pays this Draw at: Lot 25 Draw 1.')
  for (const reached of [true, null]) assert.equal(kbReviewText(compare(packageOf([line(1)]), orders(reached))), null)
})

test('a long list is cut', () => {
  const lines = Array.from({ length: 9 }, (_, index) => line(1, { lotId: index + 1, lotNumber: String(index + 1) }))
  const check = compare(packageOf(lines), kb(lines.map(({ lotId }) => lot({ lotId, orders: [] }))))
  assert.match(kbReviewText(check), /Lot 6 Draw 1 and 3 more\.$/u)
})
