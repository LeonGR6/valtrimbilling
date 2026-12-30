import assert from 'node:assert/strict'
import test from 'node:test'

import {
  canFill, countPending, describeFill, describeOption, describePending, fillable, fillItems, fillKeys, filterHouses, houseDifferences, oddOptions,
} from '../src/features/kb-orders/services/kbHouse.js'

const value = (state, kb = 'A', valtrim = null) => ({ state, kb, valtrim })
const house = (lotKey, pdf = {}, more = {}) => ({
  division: '3020', communityId: '1', lotKey, jobCode: '900', community: 'Sample Oaks', jobCommunity: 'SAMPLE', orderNumbers: ['555'], ...more,
  pdf: {
    state: 'READY', lotId: 1, missing: [], base: { state: 'SAME', kb: 1, valtrim: 1 }, options: [],
    plan: value('SAME'), elevation: value('SAME'), address: value('SAME', '1 Sample Way'), ...pdf,
  },
})

test('only what is empty is offered to be filled', () => {
  assert.deepEqual(fillable(house('1', { address: value('EMPTY'), elevation: value('IN_PLAN') })), { address: true, elevation: false })
  assert.equal(canFill(house('1', { address: value('DIFFERENT'), elevation: value('NONE') })), false)
  assert.equal(canFill({ pdf: { state: 'PENDING', missing: ['101'] } }), false)
})

test('what is pending approval is what can be filled and what is not the same, each house once', () => {
  const lots = [
    house('1', { address: value('EMPTY'), elevation: value('EMPTY') }), house('2', { address: value('EMPTY'), plan: value('DIFFERENT', 'B', 'A') }),
    house('3', { elevation: value('DIFFERENT', 'B', 'A') }), house('4'), { ...house('5'), pdf: { state: 'PENDING', missing: ['101'] } },
  ]
  const pending = countPending(lots)
  assert.deepEqual(pending, { houses: 3, addresses: 2, elevations: 1, different: 2 })
  assert.equal(describePending(pending), '2 addresses and 1 Elevation to fill, 2 houses with other data in KB Home')
  assert.equal(describePending(countPending([lots[2]])), '1 house with other data in KB Home')
  assert.equal(countPending(lots.slice(3)).houses, 0)
})

test('each value is filled or left by itself', () => {
  const both = house('1', { address: value('EMPTY'), elevation: value('EMPTY') })
  const one = house('2', { address: value('EMPTY'), elevation: value('IN_PLAN') })
  assert.deepEqual(fillKeys([both, one]), ['3020_1_1:address', '3020_1_1:elevation', '3020_1_2:address'])
  assert.deepEqual(fillKeys([both, one], 'elevation'), ['3020_1_1:elevation'])
  const asked = (left) => fillItems([both, one], left).map(({ lotKey, address, elevation }) => [lotKey, address, elevation])
  assert.deepEqual(asked([]), [['1', true, true], ['2', true, false]])
  assert.deepEqual(asked(['3020_1_1:elevation', '3020_1_2:address']), [['1', true, false]])
  assert.deepEqual(asked(fillKeys([both, one])), [])
  // With only its Elevation filled, the house still has something to fill.
  const later = { ...both, pdf: { ...both.pdf, elevation: value('SAME', 'A', 'A') } }
  assert.equal(filterHouses([later], { view: 'fill' }).length, 1)
  assert.deepEqual(fillKeys([later]), ['3020_1_1:address'])
  assert.equal(describeFill({ addresses: 2, elevations: 1 }), '2 addresses and 1 Elevation')
  assert.equal(describeFill({ addresses: 0, elevations: 3 }), '3 Elevations')
})

test('the Options that are not right read as words', () => {
  const options = [
    { code: 'X1', kb: 90, valtrim: 100, state: 'DIFFERENT' }, { code: 'X2', kb: 50, valtrim: null, state: 'ONLY_KB' },
    { code: 'X3', kb: null, valtrim: 40, state: 'ONLY_VALTRIM' }, { code: 'X4', kb: 10, valtrim: null, state: 'NO_PRICE' },
    { code: 'X5', kb: 0, valtrim: null, state: 'FREE' }, { code: 'X6', kb: null, valtrim: 407, state: 'IN_BASE' }, { code: 'X7', kb: 1, valtrim: 1, state: 'SAME' },
  ]
  assert.deepEqual(oddOptions(options).map(describeOption), [
    'X1: KB Home $90.00, Valtrim $100.00', 'X2: KB Home $50.00, not in the Lot', 'X3: Valtrim $40.00, not in the KB Home order',
    'X4: no price in Valtrim, KB Home $10.00',
  ])
  assert.deepEqual(oddOptions(null), [])
})

test('the views and the search', () => {
  const lots = [
    house('10', { address: value('EMPTY') }), house('2', { elevation: value('DIFFERENT', 'B', 'C') }), house('3', { base: { state: 'DIFFERENT', kb: 2, valtrim: 1 } }),
    { ...house('4'), pdf: { state: 'PENDING', missing: ['101'] } }, house('5'),
  ]
  const keys = (view, search) => filterHouses(lots, { view, search }).map(({ lotKey }) => lotKey)
  // Lot 3 only differs in its money, which KB vs Valtrim tells.
  assert.deepEqual([keys('fill'), keys('differences'), keys('waiting'), keys('all')], [['10'], ['2'], ['4'], ['2', '3', '4', '5', '10']])
  assert.deepEqual(keys('all', 'oaks lot 10'), ['10'])
  assert.deepEqual(houseDifferences(lots[1]), ['Elevation: KB Home B, Valtrim C'])
  assert.deepEqual(houseDifferences(lots[4]), [])
})
