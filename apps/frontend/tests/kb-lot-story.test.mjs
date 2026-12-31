import assert from 'node:assert/strict'
import test from 'node:test'

import { countLots } from '../src/features/kb-orders/services/kbOrderRecord.js'
import { drawState, foldOptions, lotLedger, lotReason, lotVerdict } from '../src/features/kb-orders/services/kbLotStory.js'

const draw = (number, expected, kb, options = false) => ({
  draw: number, name: `Draw ${number}`, percentage: 20, expected, kb, orders: kb === null ? 0 : 1, options,
})
const lot = (status, draws, difference = 0) => ({ status, draws, difference, kb: 1000, expected: 1000 })
const order = (orderNumber, more = {}) => ({ orderNumber, type: 'Work Order', drawNumber: null, goneAt: null, ...more })

test('a Draw is the same up to the dollar KB Home rounds', () => {
  assert.deepEqual([draw(1, 100, 101), draw(1, 100, 102), draw(1, 100, null), draw(1, null, 100)].map(drawState), ['SAME', 'DIFFERENT', 'NONE', 'UNKNOWN'])
})

test('the answer says how much, and which Option once its PDF is here', () => {
  const different = lot('DIFFERENT', [draw(1, 100, 87, true), draw(2, 50, 50)], -13)
  assert.equal(lotReason(different), 'Draw 1, the one with the Options')
  assert.deepEqual(lotVerdict(different), {
    tone: 'error', title: 'KB Home ordered $13.00 less than Valtrim expects',
    detail: ['It is in Draw 1, the one with the Options. Open the PDF of its order to compare each Option.'],
  })
  const pdf = { state: 'READY', options: [{ code: 'X1', kb: 87, valtrim: 100, state: 'DIFFERENT' }, { code: 'X2', kb: 1, valtrim: 1, state: 'SAME' }] }
  assert.deepEqual(lotVerdict(different, { pdf }).detail, ['Option X1: KB Home $87.00, Valtrim $100.00.'])
  assert.deepEqual(lotVerdict(different, { pdf: { ...pdf, options: [] } }).detail, ['It is in Draw 1, the one with the Options.'])
})

test('a total that matches does not hide Options that do not', () => {
  const moneyDifferences = [{ code: 'X1', kb: 30, valtrim: 50, state: 'DIFFERENT' }, { code: 'X2', kb: 70, valtrim: 50, state: 'DIFFERENT' }]
  const hidden = { ...lot('MATCHES', [draw(1, 100, 100, true)]), moneyDifferences }
  assert.equal(lotReason(hidden), 'The total matches, its Options do not')
  assert.deepEqual(lotVerdict(hidden), {
    tone: 'warning', title: 'The total matches, but its Options do not',
    detail: ['Option X1: KB Home $30.00, Valtrim $50.00.', 'Option X2: KB Home $70.00, Valtrim $50.00.'],
  })
  assert.deepEqual(countLots([hidden, lot('MATCHES', [])]), { problems: 1, waiting: 0, matches: 1, notOrdered: 0, noLot: 0, all: 2 })
})

test('a base that is not the same is told like an Option', () => {
  const pdf = { state: 'READY', base: { kb: 110, valtrim: 100, state: 'DIFFERENT' }, options: [] }
  assert.deepEqual(lotVerdict(lot('DIFFERENT', [draw(1, 100, 110, true)], 10), { pdf }).detail, ['Base house: KB Home $110.00, Valtrim $100.00.'])
})

test('Draws that cancel each other out are still told', () => {
  const { title, detail } = lotVerdict(lot('DIFFERENT', [draw(1, 100, 90), draw(2, 50, 60)], 0))
  assert.equal(title, 'The Draws do not match, though the total does')
  assert.deepEqual(detail, ['It is in Draws 1 and 2.'])
})

test('a Lot that waits, one that matches, and one that is not compared', () => {
  const waiting = lot('WAITING', [draw(1, 100, 100), draw(2, 50, null), draw(3, 25, null)])
  assert.equal(lotReason(waiting), 'Draws 2 and 3 not ordered yet')
  assert.deepEqual(lotVerdict(waiting).detail, ['Draws 2 and 3 have no order yet: $75.00 to come.'])
  assert.equal(lotVerdict(lot('MATCHES', [draw(1, 100, 100)])).tone, 'success')
  assert.equal(lotVerdict(lot('NO_LOT', [])).title, 'Not in Valtrim')
  assert.equal(lotVerdict(null).title, 'Not compared')
})

test('an order KB Home took back is told before anything else', () => {
  const waiting = lot('WAITING', [draw(1, 100, 100), draw(3, 50, null)])
  const orders = [order('1', { drawNumber: 1 }), order('3', { drawNumber: 3, goneAt: '2026-12-22', amount: 49 })]
  const { tone, title, detail } = lotVerdict(waiting, { orders })
  assert.deepEqual([tone, title], ['warning', 'KB Home took back the order of Draw 3'])
  assert.deepEqual(detail, ['$49.00, and no new order has come yet. The other Draws are right.'])
})

test('every order is shown once: under its Draw, or with the others', () => {
  const orders = [
    order('1', { drawNumber: 1 }), order('2', { drawNumber: 1, goneAt: '2026-12-01' }), order('3', { type: 'Field PO' }), order('4'), order('5', { drawNumber: 2 }),
  ]
  const { draws, others } = lotLedger(lot('DIFFERENT', [draw(1, 100, 100), draw(2, 50, 50)]), orders)
  assert.deepEqual(draws.map(({ paidBy }) => paidBy.map(({ orderNumber }) => orderNumber)), [['1'], ['5']])
  assert.deepEqual(others.map(({ orderNumber }) => orderNumber), ['2', '3', '4'])
  assert.equal(lotLedger(null, orders).others.length, 5)
})

test('many Options that are right are folded, never one that is not', () => {
  const same = ['A', 'B', 'C'].map((code) => ({ code, state: 'SAME' }))
  const odd = { code: 'D', state: 'ONLY_KB' }
  assert.deepEqual(foldOptions([...same, odd]), { shown: [odd], folded: same })
  assert.deepEqual(foldOptions([same[0], odd]), { shown: [same[0], odd], folded: [] })
})
