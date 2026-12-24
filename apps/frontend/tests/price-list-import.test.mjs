import assert from 'node:assert/strict'
import test from 'node:test'
import {
  billingTermEntries,
  cleanPlanRenames,
  defaultExcluded,
  describeImportCounts,
  importChangesSomething,
  planRenamesProblem,
  priceListContentType,
  priceListFileProblem,
  priceListStorageName,
  reviewRows,
  rowNeedsReview,
  toPriceListImport,
  worstFlag,
} from '../src/features/plan-pricing/utils/priceListImport.js'

// Sample data only: invented plans, options and prices.

test('only PDF, xlsx, csv and image files can be read', () => {
  assert.equal(priceListFileProblem({ name: 'Contract.pdf', size: 10 }), null)
  assert.equal(priceListFileProblem({ name: 'prices.XLSX', size: 10 }), null)
  assert.match(priceListFileProblem({ name: 'old.xls', size: 10 }), /save it as \.xlsx/)
  assert.match(priceListFileProblem({ name: 'notes.docx', size: 10 }), /PDF, Excel/)
  assert.match(priceListFileProblem({ name: 'empty.pdf', size: 0 }), /empty/)
  assert.match(priceListFileProblem({ name: 'big.pdf', size: 26 * 1024 * 1024 }), /25 MB/)
  assert.equal(priceListContentType('scan.JPG'), 'image/jpeg')
})

test('Storage names keep only safe characters and never collide', () => {
  assert.equal(priceListStorageName('Exhibit "B" – Rev #2.pdf', 0), '01-Exhibit _B_ _ Rev _2.pdf')
  assert.equal(priceListStorageName('prices.xlsx', 9), '10-prices.xlsx')
})

test('a read is shown with its rows next to the comparison', () => {
  const item = toPriceListImport({
    id: 'i-1',
    job_id: 7,
    status: 'needs_review',
    method: 'ai',
    files: [{ name: 'a.pdf' }],
    checks: [{ level: 'warning', where: 'Plan 1A', message: 'x' }],
    result: {
      rows: [
        { kind: 'plan', plan: '1A', price: '4190.00', flags: [] },
        { kind: 'option', plan: '1A', option: 'D1', price: null, flags: [{ level: 'error', message: 'No price' }] },
        { kind: 'option', plan: '1A', option: 'D2', price: '15.00', flags: [{ level: 'warning', message: 'check' }] },
      ],
      billing_terms: { retention: '10%' },
      questions: ['Which proposal is current?'],
    },
    created_at: '2026-12-16T10:00:00Z',
  })
  assert.equal(item.rows.length, 3)
  assert.deepEqual(defaultExcluded(item.rows), [1])

  const rows = reviewRows(item.rows, {
    rows: [
      { index: 0, action: 'price_change', current_price: 4000, current_hardware_price: null },
      { index: 2, action: 'new' },
    ],
  })
  assert.equal(rows[0].action, 'price_change')
  assert.equal(rows[0].currentPrice, 4000)
  assert.equal(rows[1].blocked, true)
  assert.equal(rows[1].action, null)
  assert.equal(worstFlag(rows[2].flags), 'warning')
  assert.equal(billingTermEntries(item.billingTerms)[0].value, '10%')
})

test('the counts read as a sentence, and say whether anything changes', () => {
  const counts = { plans_new: 2, options_new: 1, plans_changed: 1, options_changed: 2, plans_same: 3, options_same: 4 }
  assert.equal(describeImportCounts(counts), '2 new Plans, 1 new Option, 3 price changes, 7 unchanged')
  assert.equal(importChangesSomething(counts), true)
  assert.equal(importChangesSomething({ plans_same: 3 }), false)
  assert.equal(describeImportCounts({ plans_same: 0 }), 'Nothing changes')
})

test('Plan renames need both codes and no repeats', () => {
  assert.deepEqual(cleanPlanRenames([{ from: ' 1 ', to: '1X' }, { from: '', to: '' }]), [{ from: '1', to: '1X' }])
  assert.equal(planRenamesProblem([{ from: '1', to: '1X' }]), null)
  assert.match(planRenamesProblem([{ from: '1', to: '' }]), /needs the Plan/)
  assert.match(planRenamesProblem([{ from: '1', to: '1X' }, { from: '1', to: '1Y' }]), /renamed twice/)
})

test('a row needs review for an error, a warning or a doubt of the reader, not for a note', () => {
  const row = (level, check = '') => ({ flags: level ? [{ level, message: 'x' }] : [], check })
  assert.equal(rowNeedsReview(row('error')), true)
  assert.equal(rowNeedsReview(row('warning')), true)
  assert.equal(rowNeedsReview(row(null, 'Proposal was $100')), true)
  assert.equal(rowNeedsReview(row('info')), false)
  assert.equal(rowNeedsReview(row(null)), false)
})
