import assert from 'node:assert/strict'
import test from 'node:test'
import { compareCheck, pairItems, splitRows } from '../src/features/ar/utils/arCompare.js'
import { buildLedger } from '../src/features/ar/utils/arLedger.js'

// Invoice 15001 bills Draw 1 of Lots 1 to 3, less $6.80 written by hand on it. Lot 11 is not billed.
const ledger = (balance = 0) => buildLedger({
  jobs: [{ id: 1, code: '1300', community: 'Sample Park', builderId: 7, builder: 'Sample Homes', optionsDraw: 2, draws: [] }],
  phases: [{ id: 10, jobId: 1, code: '1' }],
  lots: [1, 2, 3, 11].map((number) => ({ id: 100 + number, phaseId: 10, jobId: 1, number: String(number) })),
  unbilled: [{ lotId: 111, kind: 'DRAW', draw: 1, amount: 700 }, { lotId: 111, kind: 'OPTIONS', amount: 55 }],
  billed: [[101, 2450.89], [102, 2568.64], [103, 2277.67]].map(([lotId, amount]) => ({ packageId: 500, lotId, phaseId: 10, kind: 'DRAW', draw: 1, amount })),
  packages: [{ id: 500, number: 'DP-500', jobId: 1, phaseId: 10, workflow: 'PAID_CLOSED', invoiced: true, invoiceNumber: '15001', net: 7297.2, total: 7290.4, balance }],
  changeOrders: [], options: [], allocations: [], adjustments: [],
})
const printed = (text, amount, over = {}) => ({ text, amount, lots: [], order: null, ...over })
const reading = { lines: [
  printed('09/14/26 04958 20 Example Lane $2,408.25 $0.00 $2,408.25', 2408.25, { order: '04958' }),
  printed('09/14/26 04962 22 Example Lane $2,365.03', 2365.03, { order: '04962' }),
  printed('09/14/26 04954 24 Example Lane $2,277.68', 2277.68, { order: '04954' }),
  printed('09/14/26 05568 20 Example Lane $42.63', 42.63, { order: '05568' }),
  printed('09/14/26 05572 22 Example Lane $205.71', 205.71, { order: '05572' }),
  printed('10/26/26 Expedited Fee -$8.90', -8.9),
] }
const whole = [{ key: 'a', kind: 'INVOICE', packageId: 500, jobId: 1, phaseId: 10, amount: 7290.4, printed: '6 lines on the check' }]

test('the houses of a check stand next to the Lots of its invoice, by the closest amount', () => {
  const [group] = compareCheck({ ledger: ledger(), lines: whole, reading })
  assert.deepEqual([group.check.cents, group.check.printedCents, group.other, group.diff, group.paidAlready], [729040, 729040, { cents: 729040, basis: 'TOTAL' }, 0, true])
  const { same, other } = splitRows(group.rows)
  assert.deepEqual(same.map(({ left, right, diff }) => [left.label, left.orders, right.label, diff]), [
    ['20 Example Lane', ['04958', '05568'], 'Lot 1 · Draw 1', -1], ['24 Example Lane', ['04954'], 'Lot 3 · Draw 1', 1],
  ])
  assert.deepEqual(other.map(({ left, right, diff }) => [left?.label, right?.label, diff]), [
    ['22 Example Lane', 'Lot 2 · Draw 1', 210], ['Expedited Fee', undefined, -890], [undefined, 'Extra line of the invoice', 680],
  ])
  assert.equal(group.byAmount, 3)
  assert.equal(group.rows.reduce((sum, row) => sum + row.diff, 0), 0, 'the rows explain the whole difference')
})

test('a Lot or an address goes before the amount', () => {
  const left = [{ key: 'a', lot: '2', cents: 500 }, { key: 'b', house: '20 example', cents: 900 }]
  const right = [{ key: 'x', lot: '1', house: '20 example', cents: 500 }, { key: 'y', lot: '2', cents: 900 }]
  const { rows, byAmount } = pairItems(left, right)
  assert.deepEqual([rows.map((row) => [row.left.key, row.right.key]), byAmount], [[['a', 'y'], ['b', 'x']], 0])
})

test('an open invoice is compared with what it still owes, and with its total once the money counts', () => {
  const short = [{ ...whole[0], amount: 1000, printed: '' }]
  const [open] = compareCheck({ ledger: ledger(1200), lines: short, reading: null })
  assert.deepEqual([open.other, open.diff, open.paidAlready], [{ cents: 120000, basis: 'LEFT' }, -20000, false])
  assert.deepEqual(compareCheck({ ledger: ledger(1200), lines: short, reading: null, settled: true })[0].other, { cents: 729040, basis: 'TOTAL' })
})

test('the Draws and Options of one printed line are one comparison; money taken off or without a place has no other side', () => {
  const at = { jobId: 1, phaseId: 10, lotId: 111 }
  const groups = compareCheck({ ledger: ledger(), reading: { lines: [printed('Lot 11', 750)] }, lines: [
    { ...at, key: 'a', kind: 'DRAW', draw: 1, event: null, amount: 695, printed: 'Lot 11' }, { ...at, key: 'b', kind: 'OPTIONS', draw: null, event: null, amount: 55, printed: 'Lot 11' },
    { ...at, key: 'c', kind: 'DRAW', draw: 1, event: null, amount: -20, printed: 'Back charge' }, { key: 'd', kind: 'UNASSIGNED', amount: 9, printed: '' },
  ] })
  assert.deepEqual(groups.map((group) => [group.lines.length, group.check.cents, group.other?.cents ?? null, group.diff]), [[2, 75000, 75500, -500], [1, -2000, null, null], [1, 900, null, null]])
})
