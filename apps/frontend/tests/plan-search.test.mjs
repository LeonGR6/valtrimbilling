import assert from 'node:assert/strict'
import test from 'node:test'
import { filterPlansByQuery, limitPlanOptions } from '../src/features/jobs/utils/planSearch.js'

const option = (id, code, description) => ({ id, code, description })
const plans = [
  {
    id: 1,
    code: '2A',
    name: 'Alder',
    options: [option(11, 'BB110', 'Upgraded counters'), option(12, 'BB414', 'Extra outlet'), option(13, '2FIN7001', 'Pantry shelves')],
  },
  {
    id: 2,
    code: '3B',
    name: 'Birch',
    options: [option(21, 'BB110', 'Upgraded counters'), option(22, 'BD355', 'Garage door')],
  },
  { id: 3, code: '4C', name: '', options: [] },
]

const codes = (list) => list.map(({ code }) => code)

test('an empty search lists every Plan as it is', () => {
  assert.equal(filterPlansByQuery(plans, ''), plans)
  assert.equal(filterPlansByQuery(plans, '   '), plans)
  assert.equal(filterPlansByQuery(plans, undefined), plans)
})

test('a Plan that matches by code or name keeps all of its Options', () => {
  const byCode = filterPlansByQuery(plans, '2a')
  assert.deepEqual(codes(byCode), ['2A'])
  assert.equal(byCode[0], plans[0])

  const byName = filterPlansByQuery(plans, 'BIRCH')
  assert.deepEqual(codes(byName), ['3B'])
  assert.equal(byName[0].options.length, 2)
})

test('a Plan with some Options that match lists only those, and remembers what it had', () => {
  const result = filterPlansByQuery(plans, 'outlet')

  assert.deepEqual(codes(result), ['2A'])
  assert.deepEqual(codes(result[0].options), ['BB414'])
  assert.equal(result[0].optionCount, 3)
  assert.deepEqual(codes(result[0].allOptions), ['BB110', 'BB414', '2FIN7001'])
  // The Plan in the list is not changed.
  assert.equal(plans[0].options.length, 3)
})

test('an Option is found by its code or by its description, in several Plans', () => {
  const byCode = filterPlansByQuery(plans, 'bb110')
  assert.deepEqual(codes(byCode), ['2A', '3B'])
  assert.deepEqual(byCode.map((plan) => plan.options.length), [1, 1])

  assert.deepEqual(codes(filterPlansByQuery(plans, 'garage')[0].options), ['BD355'])
})

test('a search with no match lists nothing, and a Plan without Options is found by its code', () => {
  assert.deepEqual(filterPlansByQuery(plans, 'zzz'), [])
  assert.deepEqual(codes(filterPlansByQuery(plans, '4c')), ['4C'])
})

test('a search that finds too many Options draws the first ones, and says how many there are', () => {
  const found = limitPlanOptions(filterPlansByQuery(plans, 'b'), 3)
  assert.deepEqual([found.shown, found.total], [3, 4])
  // "Birch" is found by its name, so it goes first; of the other Plan there is room for one.
  assert.deepEqual(found.plans.map((plan) => [plan.code, plan.options.map(({ code }) => code)]), [['3B', ['BB110', 'BD355']], ['2A', ['BB110']]])
  // The cut Plan still knows everything it has.
  assert.deepEqual([found.plans[1].optionCount, found.plans[1].allOptions.length], [3, 3])
})

test('a Plan found by its code goes first and whole, before the Options that also have those letters', () => {
  const many = [{ id: 1, code: '1A', name: '', options: [option(1, 'X2E', 'One'), option(2, 'Y2E', 'Two')] }, { id: 2, code: '2E', name: '', options: [option(3, 'A', 'a'), option(4, 'B', 'b'), option(5, 'C', 'c')] }]
  const found = limitPlanOptions(filterPlansByQuery(many, '2e'), 2)
  assert.deepEqual(found.plans.map((plan) => [plan.code, plan.options.length]), [['2E', 3]])
  assert.deepEqual([found.shown, found.total], [3, 5])
})

test('a search that fits is left as it is', () => {
  const { plans: same, shown, total } = limitPlanOptions(plans, 5)
  assert.equal(same, plans)
  assert.deepEqual([shown, total], [5, 5])
})
