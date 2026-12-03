import assert from 'node:assert/strict'
import test from 'node:test'
import { eventBreakdown, formSteps } from '../src/features/change-orders/utils/changeOrderSummary.js'

test('the summary counts the Lots of each Calendar choice, leaving out the ones nobody uses', () => {
  const result = eventBreakdown([
    { event: 'DM', status: 'AVAILABLE' },
    { event: 'DM', status: 'TOO_CLOSE' },
    { event: 'NONE', status: 'OWN' },
  ])
  assert.deepEqual(result.parts.map((part) => [part.key, part.count]), [['DM', 2], ['NONE', 1]])
  assert.equal(result.needOwn, 1)
  assert.equal(result.total, 3)
  assert.equal(result.otherLines, 0)
})

test('the lines without a Lot count in the Calendar split with the Lots', () => {
  const result = eventBreakdown(
    [{ event: 'DM', status: 'AVAILABLE' }, { event: 'NONE', status: 'OWN' }],
    [
      { event: 'DM', status: 'AVAILABLE' },
      { event: 'DM', status: 'PASSED' },
      // Saved with it before the date moved closer: it stays tied.
      { event: 'HW', status: 'TOO_CLOSE', kept: true },
      // Still waiting for its Phase / Building: something to fix, not a line that needs its own event.
      { event: 'EXT', status: 'NO_PHASE' },
      { event: 'NONE', status: 'OWN' },
    ],
  )
  assert.deepEqual(result.parts.map((part) => [part.key, part.count]), [['EXT', 1], ['DM', 3], ['HW', 1], ['NONE', 2]])
  assert.equal(result.needOwn, 1)
  assert.equal(result.total, 7)
  assert.equal(result.otherLines, 5)
})

test('the checklist marks what needs attention only after a save was tried', () => {
  const base = { requestDone: true, whereDone: false, eventDone: false, chargedDone: false }
  assert.equal(formSteps({ ...base, attempted: false }).some((step) => step.attention), false)
  const tried = formSteps({ ...base, attempted: true })
  assert.deepEqual(tried.filter((step) => step.attention).map((step) => step.label), [
    'Where the work is', 'Calendar event', 'What is charged',
  ])
})
