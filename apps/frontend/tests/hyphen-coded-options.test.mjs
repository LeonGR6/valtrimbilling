import assert from 'node:assert/strict'
import test from 'node:test'

import { CODED_STATE, compareCodedOptions, describeCoded, needsAPerson, placeOf, readCodedLine } from '../src/features/hyphen-orders/services/hyphenCodedOptions.js'

// Sample values, no real house.
const option = (id, code, price, isActive = true) => ({ id, code, description: code, price, isActive })
const plan = { id: 1, code: '1A', options: [option(1, 'DOOR-FIN000', 0), option(2, 'DOOR-FIN002', 0), option(3, 'CLOS-OMIT01', -50), option(4, 'HOUS-ADU002', 900, false)] }
const place = (optionIds = []) => ({ plan, lot: { id: 9, planId: 1, optionIds } })
const line = (code, description, total, quantity = 1) => ({ description: `${code}_${code}: ${description}`, total, quantity })
const states = (lines, at) => compareCodedOptions(lines, at).map((row) => row.state)

test('an Option is read from the line, without the note after **', () => {
  assert.deepEqual(readCodedLine('DOOR-FIN000_DOOR-FIN000: Hardware -  Std Chrome  ** chrome'), { code: 'DOOR-FIN000', description: 'Hardware - Std Chrome' })
  assert.equal(readCodedLine('Finish Carpentry - Lot: 0025'), null)
  assert.equal(readCodedLine('DOOR-FIN000_DOOR-FIN001: two codes'), null)
  assert.equal(readCodedLine('_Lot 75 - (2) Hinges - CO 3'), null)
})

test('each Option gets its state against the Lot', () => {
  const omit = line('CLOS-OMIT01', 'Omit Std Shelves', -50)
  assert.deepEqual(states([omit], place([3])), [CODED_STATE.SAME])
  assert.deepEqual(states([omit], place()), [CODED_STATE.MISSING])
  assert.deepEqual(states([line('CLOS-OMIT01', 'Omit Std Shelves', -60)], place([3])), [CODED_STATE.PRICE])
  assert.deepEqual(states([line('CLOS-OMIT01', 'Omit Std Shelves', -100, 2)], place([3])), [CODED_STATE.SAME])
  assert.deepEqual(states([line('DOOR-FIN002', 'Hardware - Upg 2', 0)], place()), [CODED_STATE.MISSING])
  // An Option that was taken out of the Plan is not in it.
  assert.deepEqual(states([line('HOUS-ADU002', 'Detached unit', 900)], place()), [CODED_STATE.NOT_IN_PLAN])
  assert.deepEqual(states([omit], null), [CODED_STATE.UNKNOWN])
})

test('a standard finish at $0 asks for nothing, listed in the Plan or not', () => {
  const rows = compareCodedOptions([line('DOOR-FIN000', 'Hardware - Std Chrome', 0), line('BATH-PKG000', 'Bathroom - Std', 0), { description: 'Finish Carpentry', total: 5 }], place())
  assert.deepEqual(rows.map((row) => row.state), [CODED_STATE.STANDARD, CODED_STATE.STANDARD])
  assert.ok(!rows.some(needsAPerson))
  // "Omit Std ..." has an amount: it is not a standard finish.
  assert.ok(compareCodedOptions([line('CLOS-OMIT01', 'Omit Std Shelves', -50)], place()).every(needsAPerson))
})

test('a wrong price says the one Valtrim has', () => {
  const [row] = compareCodedOptions([line('CLOS-OMIT01', 'Omit', -60)], place())
  assert.equal(describeCoded(row, (value) => `$${value}`), '$-50 in Valtrim, and not on the Lot')
})

test('the Lot of an order is found by its id', () => {
  const job = { id: 5, sequenceSheet: { plans: [plan], phases: [{ id: 1, lots: [{ id: 9, planId: 1 }] }] } }
  assert.equal(placeOf({ jobId: 5, lotId: 9 }, [job]).plan.code, '1A')
  assert.equal(placeOf({ jobId: 5, lotId: null }, [job]), null)
})

test('another choice of the same thing on the Lot is asked, never added next to it', () => {
  const at = place([1])
  const [row] = compareCodedOptions([line('DOOR-FIN002', 'Hardware - Upg 2', 0)], at)
  assert.equal(row.state, CODED_STATE.OTHER)
  assert.equal(describeCoded(row, String), 'The Lot has DOOR-FIN000')
})
