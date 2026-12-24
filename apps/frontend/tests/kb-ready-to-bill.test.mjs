import assert from 'node:assert/strict'
import test from 'node:test'

import { buildKbReadySuggestions } from '../src/features/draw-invoice/utils/kbReadyToBill.js'

// Sample values.
const lots = (...numbers) => numbers.map((number) => ({ id: 100 + number, lotNumber: String(number) }))
const jobs = [
  { id: 1, code: '9001', sequenceSheet: { phases: [{ id: 11, lots: lots(1, 2, 3) }, { id: 12, lots: lots(4) }] } },
  { id: 2, code: '9002', sequenceSheet: { phases: [{ id: 21, lots: lots(50) }] } },
]
const row = (number, draw, changes = {}) => ({
  jobId: 1, phaseId: 11, lotId: 100 + number, lotNumber: String(number), draw, amount: 100.1, readAt: '2026-12-22T17:00:00Z', readFailed: false, ...changes,
})

test('one suggestion per Job, with its cells chosen and its Lots by Draw', () => {
  const [suggestion, ...rest] = buildKbReadySuggestions({ rows: [row(1, 2), row(2, 2), row(3, 2), row(1, 3), row(4, 2, { phaseId: 12 })], jobs })
  assert.equal(rest.length, 0)
  assert.deepEqual(suggestion.initialSelections[0], { phaseId: 11, lotId: 101, drawIndex: 1 })
  assert.equal(suggestion.initialSelections.length, 5)
  assert.deepEqual(suggestion.draws, [{ drawNumber: 2, lots: 'Lots 1–4' }, { drawNumber: 3, lots: 'Lot 1' }])
  assert.deepEqual([suggestion.amount, suggestion.phases.length, suggestion.initialPhaseId], [500.5, 2, 11])
})

test('what a Package took meanwhile, or is not loaded, is left out', () => {
  const packages = [
    { status: 'DRAFT', selections: [{ lotId: 101, drawIndex: 1 }] },
    { status: 'CANCELLED', selections: [{ lotId: 102, drawIndex: 1 }] },
  ]
  const [suggestion] = buildKbReadySuggestions({ rows: [row(1, 2), row(2, 2), row(9, 2), row(1, 2, { jobId: 7 })], jobs, packages })
  assert.deepEqual(suggestion.initialSelections.map(({ lotId }) => lotId), [102])
  assert.deepEqual(buildKbReadySuggestions({ rows: [row(1, 2)], jobs, packages }), [])
})

test('the largest amount goes first, with the oldest read', () => {
  const rows = [row(1, 1), row(2, 1, { readAt: '2026-12-20T17:00:00Z', readFailed: true }), row(50, 1, { jobId: 2, phaseId: 21, amount: 900 })]
  const suggestions = buildKbReadySuggestions({ rows, jobs })
  assert.deepEqual(suggestions.map(({ job }) => job.code), ['9002', '9001'])
  assert.deepEqual([suggestions[1].readAt, suggestions[1].readFailed], ['2026-12-20T17:00:00Z', true])
})
