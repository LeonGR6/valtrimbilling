import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyLotNames,
  currentIssues,
  describeLotNameChecks,
  lotOfAdu,
  suggestLotNames,
} from '../src/features/payment-schedules/services/paymentScheduleLotNames.js'
import { buildMapping } from '../src/features/payment-schedules/services/paymentScheduleRecord.js'

const rect = { x: 0.1, y: 0.1, w: 0.2, h: 0.02 }
const cell = (lot, draw, amount) => ({ key: `|${lot}|${draw}`, phase: null, lot, draw, amount, page: 1, rect })
const job = (lot, plan, price, phase = '2') => ({ lot, plan, price, phase })
const JOB = [
  job('1', '1B', 100), job('1.1', '1B-ADU', 50.3), job('2', '1A', 100), job('2.1', '1A-ADU', 50.3), job('30', '1A', 100, '3'),
]
const CELLS = [
  cell('001', 1, 100), cell('001 ADU', 1, 10.1), cell('001 ADU', 2, 40.2), cell('002', 1, 100), cell('002 ADU', 1, 50.3),
]

test('the ADU of a Lot is told in the ways a builder writes it, and nothing else is', () => {
  for (const text of ['001 ADU', '1ADU', '1-adu', 'Adu 1', 'ADU #001', '01 A.D.U.']) assert.equal(lotOfAdu(text), '1', text)
  for (const text of ['001', '1.1', '1A', 'ADU', '1 ADULT', 'Models ADU', null]) assert.equal(lotOfAdu(text), null, String(text))
})

test('each ADU goes to the numbered Lot of the Job, with what supports it', () => {
  const suggestion = suggestLotNames(CELLS, JOB)
  assert.deepEqual(suggestion.names, [
    { printed: '001 ADU', lot: '1.1', total: 50.3, price: 50.3 },
    { printed: '002 ADU', lot: '2.1', total: 50.3, price: 50.3 },
  ])
  assert.deepEqual(describeLotNameChecks(suggestion), [
    'The amounts of all 2 add up to the price of the Lot in the Job.',
    'All of them have an ADU Plan in the Job.',
  ])
})

test('it asks nothing when it cannot tell, or when there is nothing to ask', () => {
  const adu = [cell('001 ADU', 1, 50)]
  // The Job has no second home; the PDF names 1.1 itself; the Job already says it the same way; two names, one Lot.
  assert.equal(suggestLotNames(adu, [job('1', '1A', 100)]), null)
  assert.equal(suggestLotNames([...adu, cell('1.1', 1, 50)], JOB), null)
  assert.equal(suggestLotNames(adu, [job('1', '1A', 100), job('1 ADU', '1A-ADU', 50)]), null)
  assert.equal(suggestLotNames([...adu, cell('ADU 1', 2, 50)], JOB), null)
  // Lot 11 has nothing to do with Lot 1, and no Lots of the Job, no question.
  assert.equal(suggestLotNames(adu, [job('11.1', '1A-ADU', 50)]), null)
  assert.equal(suggestLotNames(adu, []), null)
})

test('of several numbers for one Lot, the one with an ADU Plan; and any number works', () => {
  const adu = [cell('002 ADU', 1, 50)]
  assert.equal(suggestLotNames(adu, [job('2.1', 'Garage', 5), job('2.2', '1A-ADU', 60)]).names[0].lot, '2.2')
  assert.equal(suggestLotNames(adu, [job('2.1', '1A-ADU', 5), job('2.2', '1B-ADU', 60)]), null)
  const other = suggestLotNames(adu, [job('2.2', '1A', 60)])
  assert.equal(other.names[0].lot, '2.2')
  assert.deepEqual(describeLotNameChecks(other), ['The amounts of 0 of 1 add up to the price of the Lot in the Job.'])
})

test('the letter alone is proposed only with an ADU Plan and the same price', () => {
  const lotFor = (printed, ...jobLots) => (
    suggestLotNames([cell(printed, 1, 50)], [job('1', '1B', 100), ...jobLots])?.names[0].lot ?? null
  )
  for (const printed of ['1A', '1 A', '001 A', '1-A']) assert.equal(lotFor(printed, job('1.1', '1B-ADU', 50)), '1.1', printed)
  assert.equal(lotFor('1 ADU', job('1A', '1B-ADU', 50)), '1A')
  assert.equal(lotFor('1 A', job('1 ADU', '1B-ADU', 50)), '1 ADU')
  // Another price, a Plan that is not an ADU, no price known, another letter, and the Lot 11.
  assert.equal(lotFor('1A', job('1.1', '1B-ADU', 50.01)), null)
  assert.equal(lotFor('1A', job('1.1', '1A', 50)), null)
  assert.equal(lotFor('1A', job('1.1', '1B-ADU', null)), null)
  assert.equal(lotFor('1 ADU', job('1A', '1A', 50)), null)
  assert.equal(lotFor('1B', job('1.1', '1B-ADU', 50)), null)
  assert.equal(lotFor('1A', job('11.1', '1B-ADU', 50)), null)
  // The same Lot with a space: nothing to ask.
  assert.equal(lotFor('1 A', job('1A', '1B-ADU', 50)), null)
  // "1 ADU" still goes to 1.1 when the Job also has a Lot 1A.
  assert.equal(lotFor('1 ADU', job('1.1', '1B-ADU', 60), job('1A', '1A-ADU', 50)), '1.1')
})

test('with a yes the amounts are saved under the number of the Job; with no answer nothing changes', () => {
  const { names } = suggestLotNames(CELLS, JOB)
  const mapping = buildMapping('line_items', applyLotNames(CELLS, names))
  assert.deepEqual(mapping.cells.map(({ lot }) => lot), ['001', '1.1', '1.1', '002', '2.1'])
  assert.equal('printedLot' in mapping.cells[1], false)
  assert.equal(applyLotNames(CELLS, null), CELLS)
})

test('the problems about those Lots go away, and the others stay', () => {
  const issues = [
    { code: 'unknown_lot', lot: '001 ADU', message: 'x' },
    { code: 'unknown_lot', lot: '099', message: 'x' },
    { code: 'duplicate_cell', lot: '001', draw: 1, message: 'x' },
    { code: 'missing_lots', message: 'Lots of the Job not found in the PDF: 1.1 (Phase 2), 2.1 (Phase 2).' },
  ]
  const cells = [...CELLS, cell('099', 1, 5)]
  const { names } = suggestLotNames(cells, JOB)
  assert.equal(currentIssues(issues, cells, JOB).length, 4)
  assert.deepEqual(currentIssues(issues, applyLotNames(cells, names), JOB).map(({ code }) => code), ['unknown_lot', 'duplicate_cell'])
  // One is still missing in a Phase the PDF covers; Lot 30 is of a Phase it does not.
  const withoutTwo = applyLotNames(cells.filter(({ lot }) => lot !== '002 ADU'), names)
  assert.equal(currentIssues(issues, withoutTwo, JOB).at(-1).message, 'Lots of the Job not found in the PDF: 2.1 (Phase 2).')
})
