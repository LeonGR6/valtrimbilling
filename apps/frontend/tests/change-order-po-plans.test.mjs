import assert from 'node:assert/strict'
import test from 'node:test'

import { emptyChangeOrder } from '../src/features/change-orders/data/changeOrders.js'
import {
  toChangeOrderFormValues,
  toChangeOrderLine,
  toLinesPayload,
} from '../src/features/change-orders/services/changeOrderRecord.js'
import { coveredLots } from '../src/features/change-orders/utils/coverage.js'
import { matchJobPlan, printedPlan, withoutReverse } from '../src/features/change-orders/utils/planMatch.js'
import { plansOfLines, toPlanCoverage } from '../src/features/change-orders/utils/planScope.js'
import { prefillFromPo } from '../src/features/change-orders/utils/poPrefill.js'
import { buildChangeOrderLines, buildPlaceLines, summarizeChangeOrderLines } from '../src/features/change-orders/utils/pricing.js'

// The Plans of a Job as its Sequence Sheet has them; "4D LOT 7" is no longer used.
const plans = [
  { id: 430, code: '3B', name: '3B', isActive: true },
  { id: 431, code: '3B-ACC', name: '3B-ACC', isActive: true },
  { id: 435, code: '4B', name: '4B', isActive: true },
  { id: 436, code: '4BX', name: '4BX', isActive: true },
  { id: 460, code: '4BX LOT 7', name: '4BX LOT 7', isActive: true },
  { id: 459, code: '4D LOT 7', name: '4D LOT 7', isActive: false },
  { id: 441, code: '4F', name: '4F', isActive: true },
  { id: 442, code: '4G', name: '4G', isActive: true },
]

test('the Plan as a builder prints it: one copy of the code, no slash, no Plan word', () => {
  assert.equal(printedPlan('3B-R - 3B-R/'), '3B-R')
  assert.equal(printedPlan('3B ACC-R - 3B ACC-R/'), '3B ACC-R')
  assert.equal(printedPlan('4F - 4F/'), '4F')
  assert.equal(printedPlan('Plan 4G'), '4G')
  assert.equal(printedPlan('  '), '')
  assert.deepEqual(withoutReverse('3B ACC-R - 3B ACC-R/'), { base: '3B ACC', reversed: true })
  assert.deepEqual(withoutReverse('4G Reverse'), { base: '4G', reversed: true })
  assert.deepEqual(withoutReverse('4G (REV)'), { base: '4G', reversed: true })
  assert.deepEqual(withoutReverse('4G'), { base: '4G', reversed: false })
})

test('a Reverse Plan of the PO is the Plan of the Job, however it is spaced', () => {
  const code = (text) => matchJobPlan(text, plans)?.code ?? null
  assert.equal(code('3B - 3B/'), '3B')
  assert.equal(code('3B-R - 3B-R/'), '3B')
  assert.equal(code('3B ACC - 3B ACC/'), '3B-ACC')
  assert.equal(code('3B ACC-R - 3B ACC-R/'), '3B-ACC')
  assert.equal(code('4BX-R - 4BX-R/'), '4BX')
  assert.equal(code('4F-R'), '4F')
  assert.equal(code('4G Reverse'), '4G')
  assert.equal(code('4G R'), '4G')
  assert.equal(code('4GR'), '4G')
  assert.equal(code('4BX LOT 7'), '4BX LOT 7')
  assert.equal(code('9Z - 9Z/'), null)
  assert.equal(code(''), null)
  assert.equal(matchJobPlan('3B-R', plans).reversed, true)
  assert.equal(matchJobPlan('3B', plans).reversed, false)
  // A Plan whose code really ends in R is itself, not the Reverse of another.
  assert.equal(matchJobPlan('4R', [...plans, { id: 7, code: '4R', isActive: true }, { id: 8, code: '4', isActive: true }]).code, '4R')
  // A Plan of the Job followed by more after a separator is that Plan; an ambiguous one is not guessed.
  const ada = ['1', '2A', '2B', '3A', '3AX-ADA', '3CX-ADA', '4BX-ADA'].map((plan, id) => ({ id, code: plan, isActive: true }))
  assert.equal(matchJobPlan('Plan 3A-HA', ada)?.code, '3A')
  assert.equal(matchJobPlan('Plan 3CX-ADA-HA', ada)?.code, '3CX-ADA')
  assert.equal(matchJobPlan('4BX-ADA-HA', ada)?.code, '4BX-ADA')
  assert.equal(matchJobPlan('1923-321 - 1923-321', [{ id: 1, code: '1923', isActive: true }, { id: 2, code: '2026', isActive: true }])?.code, '1923')
  assert.equal(matchJobPlan('Plan 2', ada), null)
  assert.equal(matchJobPlan('3AB', ada), null)
  assert.equal(matchJobPlan('2B-60', [{ id: 1, code: '2B', isActive: true }, { id: 2, code: '2B-60/71/89', isActive: true }])?.code, '2B')
  // An active Plan wins over an inactive one with the same code.
  assert.equal(matchJobPlan('5A', [{ id: 1, code: '5A', isActive: false }, { id: 2, code: '5-A', isActive: true }]).id, '2')
})

// A Job whose Sequence Sheet has Lots 17 (3B-ACC) and 21 (3B), and a PO for an attic ladder on Lots 2, 4, 8, 17, 21
// and 99: four of them are not on the Sequence Sheet yet.
const job = {
  id: 41,
  sequenceSheet: {
    plans,
    phases: [
      { id: 134, name: '1', building: '3', lots: [{ id: 533, lotNumber: '17', planId: 431 }] },
      { id: 135, name: '2', building: '4', lots: [{ id: 538, lotNumber: '21', planId: 430 }] },
    ],
  },
}
const scope = '0050 - Add Attic Access Ladders For Certain Plans'
const poLine = (lot, phase, plan) => ({
  lots: [lot], lotsChecked: true, phase, building: '', plan, description: scope, amount: 1689.6, place: '',
})
const order = {
  number: '4010-C-003232',
  issuedDate: '2026-12-01',
  description: 'Attic access',
  warnings: [],
  lines: [
    poLine('0004', 'Phase 11', '3B-R - 3B-R/'),
    poLine('0002', 'Phase 11', '3B ACC-R - 3B ACC-R/'),
    poLine('0017', 'Phase 01', '3B ACC - 3B ACC/'),
    poLine('0021', 'Phase 05', '3B - 3B/'),
    poLine('0008', 'Phase 10', '4B - 4B/'),
    poLine('0099', 'Phase 12', '9Z - 9Z/'),
  ],
}

test('a Lot of the PO not on the Sequence Sheet keeps its Phase and its Plan of the Job', () => {
  const { changes, notes } = prefillFromPo(order, job)
  assert.deepEqual([...changes.lotIds].sort(), ['533', '538'])
  assert.deepEqual(changes.placeLines.map(({ id, ...place }) => place), [
    { location: 'Lot 2', scope: 'Add Attic Access Ladders For Certain Plans', amount: '1689.60', phase: '11', plan: '3B-ACC', planId: '431' },
    { location: 'Lot 4', scope: 'Add Attic Access Ladders For Certain Plans', amount: '1689.60', phase: '11', plan: '3B', planId: '430' },
    { location: 'Lot 8', scope: 'Add Attic Access Ladders For Certain Plans', amount: '1689.60', phase: '10', plan: '4B', planId: '435' },
    { location: 'Lot 99', scope: 'Add Attic Access Ladders For Certain Plans', amount: '1689.60', phase: '12', plan: '9Z' },
  ])
  assert.ok(notes.some((note) => note.includes('3B-R as Plan 3B') && note.includes('3B ACC-R as Plan 3B-ACC')))
  assert.ok(notes.some((note) => note.startsWith('Plan 9Z of the PO (Lot 99) is not a Plan of this Job')))
})

test('the lines without a Lot are sent with their Phase and Plan, and come back with them', () => {
  const { changes } = prefillFromPo(order, job)
  const payload = toLinesPayload({ lines: [], places: buildPlaceLines(changes.placeLines) })
  assert.deepEqual(payload.map(({ location, phase_code: phase, plan_id: planId, plan_code: plan }) => [location, phase, planId, plan]), [
    ['Lot 2', '11', 431, undefined],
    ['Lot 4', '11', 430, undefined],
    ['Lot 8', '10', 435, undefined],
    ['Lot 99', '12', undefined, '9Z'],
  ])
  assert.equal('building' in payload[0], false)

  // Read back as the database keeps them, a Draft opens with the same Plans.
  const line = toChangeOrderLine({
    id: 1, line_number: 1, lot_id: null, location: 'Lot 2', phase_code: '11', building: null, lot_number: null,
    plan_code: '3B-ACC', plan_name: '3B-ACC', plan_id: 431, scope_of_work: 'Ladder', amount: '1689.60',
  })
  assert.equal(line.isPlace, true)
  assert.equal(line.planId, 431)
  const values = toChangeOrderFormValues({
    ...emptyChangeOrder, internalNumber: 'CO-1', lines: [line], coverage: { mode: 'lots', lotIds: [] },
  }, { job })
  assert.deepEqual(values.placeLines, [
    { id: 1, location: 'Lot 2', scope: 'Ladder', amount: '1689.60', phase: '11', planId: '431', plan: '3B-ACC' },
  ])
})

test('Specific Plan Types takes the Plans of every Lot of the PO, and the total stays the PO total', () => {
  const { changes } = prefillFromPo(order, job)
  const values = { ...emptyChangeOrder, ...changes, jobId: 41, planRules: {} }
  const rows = coveredLots(job, { mode: 'lots', lotIds: values.lotIds, recordIds: new Set(), planIds: new Set() })
  const lines = buildChangeOrderLines(rows, {
    defaultScope: values.defaultScope, defaultAmount: values.defaultAmount, lineOverrides: values.lineOverrides, rulesByPlan: null,
  })
  const places = buildPlaceLines(values.placeLines)

  const found = plansOfLines(lines, job, places)
  assert.deepEqual(found, [
    { id: '430', code: '3B', lots: 1, others: 1 },
    { id: '431', code: '3B-ACC', lots: 1, others: 1 },
    { id: '435', code: '4B', lots: 0, others: 1 },
  ])
  const byPlan = { ...values, ...toPlanCoverage(values, lines, found, places) }
  assert.equal(byPlan.coverageMode, 'plans')
  assert.deepEqual([...byPlan.planIds], ['430', '431', '435'])
  assert.deepEqual(byPlan.planRules['435'], { scope: 'Add Attic Access Ladders For Certain Plans', amount: '1689.60' })

  // The Lots of those Plans on the Sequence Sheet, plus the Other lines: the same six Lots, the same total.
  const planRows = coveredLots(job, { mode: 'plans', lotIds: new Set(), recordIds: new Set(), planIds: byPlan.planIds })
  const planLines = buildChangeOrderLines(planRows, {
    defaultScope: '', defaultAmount: '', lineOverrides: {}, rulesByPlan: byPlan.planRules,
  })
  assert.equal(summarizeChangeOrderLines(planLines, places).total, 10137.6)
  assert.equal(summarizeChangeOrderLines(lines, places).total, 10137.6)
})

test('an inactive Plan is never offered as a Plan to charge onward', () => {
  const found = plansOfLines([], job, [{ planId: '459' }, { planId: '441' }])
  assert.deepEqual(found.map((plan) => plan.code), ['4F'])
})

test('a Specific Plan Types Extra / CO reads as its Plans: their Lots, on the Sequence Sheet or not yet', async () => {
  const { groupLinesByPlan, isPlanChangeOrder } = await import('../src/features/change-orders/services/changeOrderRecord.js')
  const lot = (id, number, plan, amount = 1689.6) => ({ id, lot: number, plan, planId: null, isPlace: false, location: '', scope: 'Ladder', amount })
  const other = (id, location, plan, planId, amount = 1689.6) => ({ id, lot: '', plan, planId, isPlace: true, location, scope: 'Ladder', amount })
  const lines = [
    lot(1, '17', '3B-ACC'),
    lot(2, '21', '3B'),
    lot(3, '30', '3A', 50),
    other(4, 'Lot 2', '3B-ACC', 431),
    other(5, 'Lot 004', '3B', 430),
    other(6, 'Lot 6', '3B', 430, 1700),
    other(7, 'Sales Office', '', null, 20),
  ]
  const rules = [
    { planId: 430, plan: '3B', planName: '3B', scope: 'Ladder', amount: 1689.6 },
    { planId: 431, plan: '3B-ACC', planName: '3B-ACC', scope: 'Ladder', amount: 1689.6 },
    { planId: 435, plan: '4B', planName: '4B', scope: 'Ladder', amount: 1689.6 },
  ]
  const { plans, rest } = groupLinesByPlan(lines, rules)
  assert.deepEqual(plans.map(({ plan, count, onSheet, notYet, subtotal, lots, sameAmount }) => (
    { plan, count, onSheet, notYet, subtotal, lots, sameAmount }
  )), [
    { plan: '3B', count: 3, onSheet: 1, notYet: 2, subtotal: 5079.2, lots: '4, 6, 21', sameAmount: false },
    { plan: '3B-ACC', count: 2, onSheet: 1, notYet: 1, subtotal: 3379.2, lots: '2, 17', sameAmount: true },
    { plan: '4B', count: 0, onSheet: 0, notYet: 0, subtotal: 0, lots: '', sameAmount: true },
  ])
  assert.deepEqual(rest.map((line) => line.id), [3, 7])

  assert.equal(isPlanChangeOrder({ planRules: rules, coverage: { mode: 'plans' } }), true)
  assert.equal(isPlanChangeOrder({ planRules: rules, coverage: null }), true)
  assert.equal(isPlanChangeOrder({ planRules: [], coverage: { mode: 'plans' } }), false)
  assert.equal(isPlanChangeOrder({ planRules: rules, coverage: { mode: 'lots' } }), false)
})

test('Every line: the Lot lines, then the Lots not on the Sequence Sheet yet, then the places', async () => {
  const { splitDetailLines } = await import('../src/features/change-orders/services/changeOrderRecord.js')
  const lines = [
    { id: 1, isPlace: false, lot: '17', location: '' },
    { id: 2, isPlace: true, lot: '', location: 'Sales Office' },
    { id: 3, isPlace: true, lot: '', location: 'Lot 2' },
    { id: 4, isPlace: false, lot: '18', location: '' },
    { id: 5, isPlace: true, lot: '', location: 'LOT #004' },
  ]
  const { lots, pending, places } = splitDetailLines(lines)
  assert.deepEqual(lots.map((line) => line.id), [1, 4])
  assert.deepEqual(pending.map((line) => line.id), [3, 5])
  assert.deepEqual(places.map((line) => line.id), [2])
})

test('Specific Plan Types from a PO leaves out the other Lots of those Plans until the person charges them', async () => {
  const { otherPlanLots } = await import('../src/features/change-orders/utils/planScope.js')
  const { toCoverage } = await import('../src/features/change-orders/services/changeOrderRecord.js')
  // Lot 30 has Plan 3B too, but the PO only lists Lots 17 and 21.
  const wider = {
    ...job,
    sequenceSheet: {
      plans,
      phases: [
        ...job.sequenceSheet.phases,
        { id: 136, name: '3', building: '5', lots: [{ id: 560, lotNumber: '30', planId: 430 }, { id: 561, lotNumber: '31', planId: 442 }] },
      ],
    },
  }
  const values = { ...emptyChangeOrder, lotIds: new Set(['533', '538']), planRules: {} }
  const rows = coveredLots(wider, { mode: 'lots', lotIds: values.lotIds, recordIds: new Set(), planIds: new Set() })
  const lines = buildChangeOrderLines(rows, { defaultScope: 'Ladder', defaultAmount: '1689.60', lineOverrides: {}, rulesByPlan: null })
  const found = plansOfLines(lines, wider)
  const byPlan = { ...values, ...toPlanCoverage(values, lines, found, [], wider) }
  assert.deepEqual([...byPlan.planExcludedLotIds], ['560'])
  // Plan 4G (Lot 31) is not one of the Plans chosen: it is not asked about.
  assert.deepEqual(otherPlanLots(byPlan, wider).left.map((row) => row.lot), ['30'])
  assert.deepEqual(otherPlanLots(byPlan, wider).charged, [])
  const planRows = coveredLots(wider, { mode: 'plans', lotIds: new Set(), recordIds: new Set(), planIds: byPlan.planIds, excludedLotIds: byPlan.planExcludedLotIds })
  assert.deepEqual(planRows.map((row) => row.lot).sort(), ['17', '21'])
  assert.deepEqual(toCoverage(byPlan).excludedLotIds, ['560'])

  // "Charge them too": nothing left out, Lot 30 is charged and said so.
  const all = { ...byPlan, planExcludedLotIds: new Set() }
  assert.deepEqual(otherPlanLots(all, wider).charged.map((row) => row.lot), ['30'])
  assert.deepEqual(coveredLots(wider, { mode: 'plans', lotIds: new Set(), recordIds: new Set(), planIds: all.planIds, excludedLotIds: all.planExcludedLotIds }).length, 3)
  // Specific Lots never sends Lots left out.
  assert.deepEqual(toCoverage({ ...byPlan, coverageMode: 'lots' }).excludedLotIds, [])
})

test('a Lot line linked by itself says what it was on the PO', async () => {
  const { toChangeOrderLine } = await import('../src/features/change-orders/services/changeOrderRecord.js')
  const line = toChangeOrderLine({
    id: 9, line_number: 3, lot_id: 901, location: null, phase_code: '1', building: '2', lot_number: '45',
    plan_code: '3B', plan_name: '3B', plan_id: null, scope_of_work: 'Ladder', amount: '1689.60',
    linked_from_location: 'Lot 045', linked_at: '2026-12-04T18:00:00Z',
  })
  assert.equal(line.isPlace, false)
  assert.equal(line.lot, '45')
  assert.equal(line.linkedFrom, 'Lot 045')
  assert.equal(line.linkedAt, '2026-12-04T18:00:00Z')
  const plain = toChangeOrderLine({ id: 1, line_number: 1, lot_id: 5, lot_number: '5', scope_of_work: 'x', amount: '1' })
  assert.equal(plain.linkedFrom, '')
  assert.equal(plain.linkedAt, null)
})
