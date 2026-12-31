import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewRows } from '../src/features/plan-pricing/utils/priceListImport.js'
import {
  changeCount,
  mergeComparedRows,
  planGroups,
  priceDifference,
  reviewEntries,
  shortSource,
  visibleRows,
} from '../src/features/plan-pricing/utils/priceListReviewLines.js'

// Sample data only: invented plans, options and prices.

const row = (plan, option, price, values = {}) => ({ kind: 'option', plan, option, description: `Option ${option}`, price, source: 'opt.pdf, page 2', flags: [], ...values })
const READ = [
  row('1A', '', '1000.00', { kind: 'plan', description: '', plan_name: '3307 A' }),
  row('1A', 'BB2', '0.00'),
  row('1C', 'BB2', '0.00'),
  row('2A', 'BB2', '0.00'),
  row('1A', 'AA10', '50.00'),
  row('1C', 'AA10', '50.00', { source: 'opt.pdf, page 9' }),
  row('2A', 'AA10', null, { flags: [{ level: 'error', message: 'No price' }] }),
]
const PREVIEW = {
  rows: [
    { index: 0, action: 'same', current_price: 1000 },
    { index: 1, action: 'price_change', current_price: -28 },
    { index: 2, action: 'price_change', current_price: -28 },
    { index: 3, action: 'price_change', current_price: -25 },
    { index: 4, action: 'same', current_price: 50 },
    { index: 5, action: 'new' },
  ],
}
const ROWS = reviewRows(READ, PREVIEW)
const shape = (entries) => entries.map((entry) => [entry.option, entry.lines.map((line) => line.rows.map((own) => own.plan).join(' '))])

test('one entry per Option, one line per price, Plans first', () => {
  assert.deepEqual(shape(reviewEntries(ROWS)), [
    ['', ['1A']],
    ['AA10', ['1A', '1C', '2A']],
    ['BB2', ['1A 1C', '2A']],
  ])
})

test('the views show changes, equal prices and what needs a look; Plan and search narrow them', () => {
  const count = (options) => visibleRows(ROWS, options).length
  assert.deepEqual(['changes', 'same', 'review', 'all'].map((view) => count({ view })), [4, 2, 1, 7])
  assert.equal(count({ view: 'changes', plan: '1C' }), 2)
  assert.equal(count({ view: 'all', search: 'option bb2' }), 3)
  assert.equal(count({ view: 'all', search: '3307' }), 1)
})

test('the difference is exact, and only with two prices', () => {
  assert.equal(priceDifference(ROWS[1]), 28)
  assert.equal(priceDifference({ price: '0.30', currentPrice: 0.1 }), 0.2)
  assert.equal(priceDifference(ROWS[5]), null)
  assert.equal(priceDifference({ price: '5.00', currentPrice: 0, currentNotApplicable: true }), null)
})

test('elevations go together by the number of their Plan', () => {
  const groups = planGroups(['1A', '2A', '1C', '3PS', '3TF', 'UTILITY'].map((plan) => ({ plan })))
  assert.deepEqual(groups.map((group) => group.map((own) => own.plan)), [['1A', '1C'], ['2A'], ['3PS', '3TF'], ['UTILITY']])
})

test('the source is short: the page, and the file only when there are several', () => {
  const at = (...sources) => sources.map((source) => ({ source }))
  const one = [{ name: 'opt, add.pdf' }]
  const two = [{ name: 'a.pdf' }, { name: 'b.xlsx' }]
  assert.equal(shortSource(at('opt, add.pdf, page 2', 'opt, add.pdf, page 2'), one), 'Page 2')
  assert.equal(shortSource(at('opt, add.pdf, page 16', 'opt, add.pdf, page 9'), one), 'Pages 9, 16')
  assert.equal(shortSource(at('a.pdf, page 3'), two), 'Page 3, a.pdf')
  assert.equal(shortSource(at('a.pdf, page 3', 'b.xlsx, Prices!H9'), two), 'Page 3, a.pdf; b.xlsx, Prices!H9')
  assert.equal(shortSource(at(''), two), '')
})

test('a row that is left out keeps what the comparison said of it', () => {
  const first = mergeComparedRows(new Map(), PREVIEW)
  const next = mergeComparedRows(first, { rows: [{ index: 1, action: 'same', current_price: 0 }] })
  assert.equal(next.size, 6)
  assert.equal(next.get(1).action, 'same')
  assert.equal(next.get(2).current_price, -28)
})

test('Apply says how many changes it saves', () => {
  assert.equal(changeCount({ plans_new: 1, options_changed: 27, options_same: 945, plans_renamed: 2 }), 30)
  assert.equal(changeCount(undefined), 0)
})
