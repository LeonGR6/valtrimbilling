import assert from 'node:assert/strict'
import test from 'node:test'

import {
  chargedText,
  chargesOf,
  doubleCharges,
  lotKeys,
  orderCharges,
  toChargedLine,
} from '../src/features/change-orders/utils/chargedLots.js'
import { orderNextStep, poNumberTarget, importSummary } from '../src/features/change-orders/utils/poImport.js'
import { chargeTicked, toPackageChargeRow } from '../src/features/change-orders/utils/packageCharges.js'
import { planNames, plansOfLines, poPlanHint, toPlanCoverage } from '../src/features/change-orders/utils/planScope.js'

// What the live Extras / COs of Indigo charge: the Plan 1 rule made CO-0031 for Lots 16 and 17 at $184.18
// (no PO / CO #), and CO-0012 (a PO) charges "Lot 59" before the Sequence Sheet had it.
const rows = [
  { change_order_id: 31, lot_number: '16', location: null, amount: '184.18', change_orders: { change_order_number: 'CO-0031', po_co_number: null, status: 'APPROVED' } },
  { change_order_id: 31, lot_number: '17', location: null, amount: '184.18', change_orders: { change_order_number: 'CO-0031', po_co_number: null, status: 'APPROVED' } },
  { change_order_id: 12, lot_number: null, location: 'Lot 59', amount: '184.19', change_orders: { change_order_number: 'CO-0012', po_co_number: '4400104/053', status: 'DRAFT' } },
  { change_order_id: 12, lot_number: null, location: 'Sales Office', amount: '2514', change_orders: { change_order_number: 'CO-0012', po_co_number: '4400104/053', status: 'DRAFT' } },
]
const charged = rows.map(toChargedLine).filter(Boolean)

test('a line on a Lot, or named "Lot 59", charges that Lot; a Sales Office charges none', () => {
  assert.equal(charged.length, 3)
  assert.deepEqual(charged.map((line) => [line.lotKey, line.amount, line.changeOrder.number]), [
    ['16', 184.18, 'CO-0031'], ['17', 184.18, 'CO-0031'], ['59', 184.19, 'CO-0012'],
  ])
  assert.deepEqual(lotKeys('016'), ['16'])
  assert.deepEqual(lotKeys('H0051'), ['H0051', '51'])
})

test('the same Lot for the same amount, one cent either way, is the same charge; another amount is other work', () => {
  assert.deepEqual(chargesOf('016', 184.18, charged).map((item) => item.number), ['CO-0031'])
  assert.deepEqual(chargesOf('16', 184.19, charged).map((item) => item.number), ['CO-0031'])
  assert.deepEqual(chargesOf('16', 250, charged), [])
  assert.deepEqual(chargesOf('16', null, charged), [])
  assert.deepEqual(chargesOf('16', 184.18, charged, { excludeId: 31 }), [])
})

const order = (lines, fields = {}) => ({
  number: '4400102/247', issuedDate: '2026-08-24', requestedBy: '', description: 'CO - PLAN 1 LAUNDRY DOOR PH 2 FORWARD',
  warnings: [], lines, ...fields,
})
const line = (lots, amount, extra = {}) => ({ lots, lotsChecked: true, description: '', plan: 'Plan 1', place: '', amount, ...extra })

test('the Lots of an order already charged: all of them, some, or none', () => {
  const all = orderCharges(order([line(['16'], 184.18), line(['17'], 184.18)]), charged)
  assert.deepEqual([all.all, all.some, all.lots.map((item) => item.lot), all.changeOrders.map((item) => item.number)], [true, true, ['16', '17'], ['CO-0031']])

  const shared = orderCharges(order([line(['16', '17'], 368.36)]), charged)
  assert.equal(shared.all, true)

  const some = orderCharges(order([line(['16'], 184.18), line(['10'], 184.18)]), charged)
  assert.deepEqual([some.all, some.some, some.lots.map((item) => item.lot)], [false, true, ['16']])

  const none = orderCharges(order([line(['10'], 184.18)]), charged)
  assert.deepEqual([none.all, none.some], [false, false])

  // A Lot with no amount cannot be compared.
  assert.equal(orderCharges(order([line(['16'], null)]), charged).some, false)
})

test('the Lots of an Extra / CO being written that another one already charges', () => {
  const lines = [{ lotId: '1', lot: '16', amount: 184.18 }, { lotId: '2', lot: '10', amount: 184.18 }, { lotId: '3', lot: '59', amount: 184.18 }]
  const twice = doubleCharges(lines, charged)
  assert.deepEqual(twice.map((item) => item.lot), ['16', '59'])
  assert.equal(chargedText(twice), 'Lots 16, 59 are already charged on CO-0031, CO-0012 (PO / CO # 4400104/053) for the same amount.')
  assert.deepEqual(doubleCharges(lines, charged, { excludeId: 31 }).map((item) => item.lot), ['59'])
})

const job = {
  id: 40, builderId: 2, builder: 'MELIA HOMES INC', community: 'INDIGO',
  sequenceSheet: {
    plans: [{ id: 1, code: '1' }, { id: 3, code: '3A' }],
    phases: [{ id: 10, name: '2', building: '', lots: [
      { id: 116, lotNumber: '16', planId: 1 }, { id: 117, lotNumber: '17', planId: 1 },
      { id: 110, lotNumber: '10', planId: 1 }, { id: 145, lotNumber: '45', planId: 3 },
    ] }],
  },
}

test('a PO whose Lots are all charged already is not made into a Draft; writing its number there is offered', () => {
  const step = orderNextStep(order([line(['16'], 184.18), line(['17'], 184.18)]), job, [], charged)
  assert.equal(step.state, 'charged')
  assert.deepEqual(step.changeOrders.map((item) => item.number), ['CO-0031'])
  assert.deepEqual(poNumberTarget(step), { id: 31, number: 'CO-0031', poCoNumber: '', status: 'APPROVED' })

  // The person says it is other work: the Draft is created as usual.
  const anyway = orderNextStep(order([line(['16'], 184.18), line(['17'], 184.18)]), job, [], charged, { ignoreCharged: true })
  assert.equal(anyway.state, 'ready')
})

test('an Extra / CO that already has its PO / CO # is not offered to be written over', () => {
  const step = orderNextStep(order([line(['59'], 184.19)], { number: '9999' }), job, [], charged)
  assert.equal(step.state, 'charged')
  assert.equal(poNumberTarget(step), null)
})

test('a PO with some Lots already charged waits for a person, saying which', () => {
  const step = orderNextStep(order([line(['16'], 184.18), line(['10'], 184.18)]), job, [], charged)
  assert.equal(step.state, 'review')
  assert.equal(step.reasons[0], 'Lot 16 is already charged on CO-0031 for the same amount. Take them off or confirm it is other work.')
})

test('a PO already on an Extra / CO by its number is still told first', () => {
  const step = orderNextStep(order([line(['16'], 184.18)]), job, [{ id: 7, number: 'CO-0007', poCoNumber: '4400102/247' }], charged)
  assert.equal(step.state, 'exists')
})

test('an order already charged counts with the ones already on an Extra / CO', () => {
  const item = { phase: 'ready', jobId: 40, outcomes: { 1: { state: 'charged' }, 2: { state: 'created' } } }
  assert.equal(importSummary([item]), '1 Draft created · 1 already on an Extra / CO')
})

test('Create Package leaves unticked a Lot another Extra / CO already charges, unless the person ticks it', () => {
  const free = toPackageChargeRow({ source_change_order_id: 5, lot_id: 117, amount: '184.18' })
  const taken = toPackageChargeRow({
    source_change_order_id: 5, lot_id: 116, amount: '184.18',
    charged_change_order_id: 12, charged_change_order_number: 'CO-0012', charged_po_co_number: '4400102/247',
  })
  assert.equal(free.chargedBy, null)
  assert.deepEqual(taken.chargedBy, { id: 12, number: 'CO-0012', poCoNumber: '4400102/247' })
  assert.deepEqual([chargeTicked(free, undefined), chargeTicked(taken, undefined)], [true, false])
  assert.deepEqual([chargeTicked(free, false), chargeTicked(taken, true)], [false, true])
})

test('a PO that changes a Plan is told from one that only charges some Lots', () => {
  assert.deepEqual(poPlanHint([order([line(['16'], 184.18)])]), { text: 'CO - PLAN 1 LAUNDRY DOOR PH 2 FORWARD' })
  assert.deepEqual(
    poPlanHint([order([line(['16'], 10, { plan: '' })], { description: 'Plan 3 primary closet, all future lots' })]),
    { text: 'Plan 3 primary closet, all future lots' },
  )
  assert.equal(poPlanHint([order([line(['7'], 112.89, { plan: '' })], { description: 'replace lot 7 man door deadbolt' })]), null)
  assert.equal(poPlanHint([]), null)
})

test('charging the Plan instead takes the Plans of the Lots with their most common Scope and Amount', () => {
  const lines = [
    { lotId: '116', planId: '1', scope: 'Laundry door', amountText: '184.18' },
    { lotId: '117', planId: '1', scope: 'Laundry door', amountText: '184.18' },
    { lotId: '110', planId: '1', scope: 'Laundry door', amountText: '184.19' },
  ]
  const plans = plansOfLines(lines, job)
  assert.deepEqual(plans, [{ id: '1', code: '1', lots: 3, others: 0 }])
  assert.equal(planNames(plans), 'Plan 1')
  const changes = toPlanCoverage({ planRules: {} }, lines, plans)
  assert.equal(changes.coverageMode, 'plans')
  assert.deepEqual([...changes.planIds], ['1'])
  assert.deepEqual(changes.planRules, { 1: { scope: 'Laundry door', amount: '184.18' } })
  // What a Plan already had stays.
  assert.deepEqual(toPlanCoverage({ planRules: { 1: { scope: 'Mine', amount: '200.00' } } }, lines, plans).planRules, {
    1: { scope: 'Mine', amount: '200.00' },
  })
})
