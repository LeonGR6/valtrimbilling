import assert from 'node:assert/strict'
import test from 'node:test'

import { changeOrdersOfPo, draftFromPo } from '../src/features/change-orders/utils/poDraft.js'

const job = {
  id: 41,
  builderId: 9,
  builder: 'CITY VENTURES',
  community: 'SIMI VALLEY 2',
  sequenceSheet: {
    plans: [{ id: 1, code: '3B' }],
    phases: [{
      id: 10,
      name: '11',
      building: '',
      lots: [
        { id: 101, lotNumber: '4', planId: 1 },
        { id: 102, lotNumber: '6', planId: 1 },
        { id: 103, lotNumber: '51', planId: 1 },
      ],
    }],
  },
}

const order = (fields) => ({
  number: '4010-C-003232',
  issuedDate: '2026-08-20',
  requestedBy: 'Jenessa Ortiz',
  description: 'Add Attic Access Ladders',
  warnings: [],
  lines: [],
  ...fields,
})
const line = (fields) => ({ lots: [], lotsChecked: true, plan: '', place: '', description: '', amount: null, ...fields })

test('an order with a Lot, a scope and an amount on every line becomes a Draft', () => {
  const draft = draftFromPo(order({
    lines: [
      line({ lots: ['0004'], description: '0010 - Add Attic Access Ladders', amount: 1689.6 }),
      line({ lots: ['0006'], description: '0020 - Add Attic Access Ladders', amount: 1689.6 }),
    ],
  }), job)
  assert.equal(draft.ok, true)
  assert.deepEqual([draft.lines, draft.total], [2, 3379.2])
  assert.equal(draft.rpc.p_job_id, 41)
  assert.equal(draft.rpc.p_status, 'DRAFT')
  assert.equal(draft.rpc.p_po_co_number, '4010-C-003232')
  assert.equal(draft.rpc.p_request_date, '2026-08-20')
  assert.equal(draft.rpc.p_requested_by, 'Jenessa Ortiz')
  assert.deepEqual(draft.rpc.p_lines, [
    { lot_id: 101, scope_of_work: 'Add Attic Access Ladders', amount: 1689.6, billing_event: null },
    { lot_id: 102, scope_of_work: 'Add Attic Access Ladders', amount: 1689.6, billing_event: null },
  ])
  assert.deepEqual(draft.rpc.p_coverage, { mode: 'lots', lotIds: ['101', '102'], recordIds: [], planIds: [], excludedLotIds: [] })
})

test('a Lot that is not in the Sequence Sheet yet and a place without a Lot are lines of their own', () => {
  const draft = draftFromPo(order({
    lines: [
      line({ lots: ['66'], description: 'replace master bedroom door', amount: 438.03 }),
      line({ place: 'Sales Office', description: 'Sales Office Construction', amount: 2514 }),
    ],
  }), job)
  assert.equal(draft.ok, true)
  assert.deepEqual(draft.rpc.p_lines.map((item) => [item.location, item.amount]), [['Lot 66', 438.03], ['Sales Office', 2514]])
})

test('a Lot printed with a letter before its number is the Lot of the Job, and it is said', () => {
  const draft = draftFromPo(order({ lines: [line({ lots: ['H0051'], description: 'Replace damaged Q-Lon', amount: 152.88 })] }), job)
  assert.equal(draft.ok, true)
  assert.equal(draft.rpc.p_lines[0].lot_id, 103)
  assert.equal(draft.notes.includes('Lot H0051 of the PO was taken as Lot 51 of the Job.'), true)
})

test('the Builder stands in for who asked when the PO does not say, with a note', () => {
  const draft = draftFromPo(order({ requestedBy: '', lines: [line({ lots: ['4'], description: 'Add shelf', amount: 50 })] }), job)
  assert.equal(draft.ok, true)
  assert.equal(draft.rpc.p_requested_by, 'CITY VENTURES')
  assert.match(draft.notes[0], /does not say who asked/u)
})

test('what a person must decide is not saved half-filled: it says why', () => {
  const shared = draftFromPo(order({ lines: [line({ lots: ['4', '6'], description: 'Model conversion', amount: 4402.07 })] }), job)
  assert.equal(shared.ok, false)
  assert.deepEqual(shared.reasons, ['Lots: 2 without an Amount.'])
  assert.equal(shared.notes.some((note) => note.includes('share one amount of $4,402.07')), true)

  const noPlace = draftFromPo(order({ lines: [line({ description: 'Baseboards', amount: 1963.87 })] }), job)
  assert.deepEqual(noPlace.reasons, ['Lines without a lot: 1 without a place.'])

  const noNumber = draftFromPo(order({ number: '', lines: [line({ lots: ['4'], description: 'Add shelf', amount: 50 })] }), job)
  assert.deepEqual(noNumber.reasons, ['The PO has no order number printed.'])

  const byPlan = draftFromPo(order({ lines: [line({ plan: '3B', description: 'Laundry door', amount: 184.18 })] }), job)
  assert.equal(byPlan.ok, false)
  assert.equal(byPlan.reasons.includes('The PO charges a Plan without Lots: choose the coverage.'), true)

  const empty = draftFromPo(order({ lines: [] }), job)
  assert.equal(empty.ok, false)
})

test('a PO already on an Extra / CO of the Job is not created again', () => {
  const existing = [
    { id: 7, number: 'CO-0011', poCoNumber: '4010 C 003232', status: 'DRAFT' },
    { id: 8, number: 'CO-0012', poCoNumber: '999', status: 'APPROVED' },
  ]
  assert.deepEqual(changeOrdersOfPo(order({}), existing).map((item) => item.number), ['CO-0011'])
  assert.deepEqual(changeOrdersOfPo(order({ number: '' }), existing), [])
})

test('a price per Lot printed on the PO goes on every Lot, and the Draft is made when it adds up', () => {
  const draft = draftFromPo(order({
    lines: [line({ lots: ['4', '6', '51'], description: 'Frame walk changes', amount: 1485, lotAmount: 495, lotsPrinted: 3 })],
  }), job)
  assert.equal(draft.ok, true)
  assert.deepEqual(draft.rpc.p_lines.map((item) => item.amount), [495, 495, 495])
  assert.equal(draft.total, 1485)
  assert.equal(draft.notes.includes('The PO prints 3 Lots × $495.00: each of its 3 Lots got $495.00.'), true)
})

test('a price per Lot that does not add up fills the Lots but waits for a person (The Heights CO 3)', () => {
  // 18 Lots read of the 20 the PO charges (Lot 70 twice, "5759" for 57 and 59), and 20 x $495 is not $9,990.
  const lots = ['70', '67', '68', '65', '71', '73', '74', '76', '62', '60', '54', '56', '5759', '85', '87', '89', '82', '80']
  const draft = draftFromPo(order({
    lines: [line({ lots, plan: 'Plan 2', description: 'T530 : Plan 2 Frame walk changes', amount: 9990, lotAmount: 495, lotsPrinted: 20 })],
  }), job)
  assert.equal(draft.ok, false)
  assert.deepEqual(draft.reasons, [
    'The PO charges 20 Lots but 18 were read: check the Lots.',
    '18 Lots × $495.00 is $8,910.00, but the PO amount is $9,990.00.',
  ])
  assert.equal(draft.total, 8910)
  assert.equal(draft.notes.some((note) => note.includes('share one amount')), false)
  assert.equal(draft.notes.filter((note) => note.includes('check the Lots')).length, 0)
})
