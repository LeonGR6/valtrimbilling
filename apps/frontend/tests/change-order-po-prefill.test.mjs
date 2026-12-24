import assert from 'node:assert/strict'
import test from 'node:test'

import { poLotKey, prefillFromPo, samePoNumber } from '../src/features/change-orders/utils/poPrefill.js'

const job = {
  sequenceSheet: {
    plans: [{ id: 1, code: 'P1' }],
    phases: [{
      id: 10,
      name: '1',
      building: '',
      lots: [
        { id: 101, lotNumber: '12', planId: 1 },
        { id: 102, lotNumber: '13', planId: 1 },
        { id: 103, lotNumber: '14', planId: 1 },
        { id: 104, lotNumber: '15', planId: 1 },
      ],
    }],
  },
}

const order = (fields) => ({
  number: '50593297',
  issuedDate: '2026-11-20',
  description: 'Add shelving',
  warnings: [],
  lines: [],
  ...fields,
})

const line = (fields) => ({ lots: [], lotsChecked: true, plan: '', description: '', amount: null, ...fields })

test('a Lot reads the same with or without the word Lot and leading zeros', () => {
  assert.equal(poLotKey('Lot 012'), '12')
  assert.equal(poLotKey('012'), '12')
  assert.equal(poLotKey('12A'), '12A')
  assert.equal(poLotKey('12.1'), '12.1')
})

test('the PO #, date, Lots, Scope and amounts of the PO fill the form', () => {
  const { changes, filled, notes } = prefillFromPo(order({
    lines: [
      line({ lots: ['012'], amount: 150 }),
      line({ lots: ['13'], amount: 150 }),
      line({ lots: ['14'], amount: 200, description: 'Shelving and rod' }),
    ],
  }), job)
  assert.equal(changes.poCoNumber, '50593297')
  assert.equal(changes.requestDate, '2026-11-20')
  assert.equal(changes.coverageMode, 'lots')
  assert.deepEqual([...changes.lotIds], ['101', '102', '103'])
  assert.equal(changes.defaultScope, 'Add shelving')
  assert.equal(changes.defaultAmount, '150.00')
  assert.deepEqual(changes.lineOverrides, { 103: { scope: 'Shelving and rod', amount: '200.00' } })
  assert.deepEqual(filled, ['PO / CO #', 'Request Date', '3 Lots', 'Scope of Work', 'Amounts'])
  assert.deepEqual(notes, [])
})

test('one amount for several Lots is not split, and Lots not in the Job become Other lines', () => {
  const { changes, notes } = prefillFromPo(order({
    lines: [line({ lots: ['12', '13', '99'], amount: 300 })],
  }), job)
  assert.deepEqual([...changes.lotIds], ['101', '102'])
  assert.equal(changes.defaultAmount, '')
  assert.deepEqual(changes.placeLines, [{ id: 1, location: 'Lot 99', scope: 'Add shelving', amount: '' }])
  assert.match(notes.join('\n'), /Lot 99 of the PO is not in this Job's Sequence Sheet yet, so it was added as Other lines/)
  assert.match(notes.join('\n'), /Lots 12, 13, 99 share one amount of \$300\.00: write the amount of each Lot/)
})

test('a line without a Lot becomes a line to place; a Plan without Lots is left to the person', () => {
  const { changes, notes } = prefillFromPo(order({
    number: '',
    lines: [
      line({ description: 'Sales office shelving', amount: 80 }),
      line({ plan: 'P2', amount: 500 }),
    ],
  }), job)
  assert.deepEqual(changes.placeLines, [{ id: 1, location: '', scope: 'Sales office shelving', amount: '80.00' }])
  assert.equal(changes.poCoNumber, undefined)
  const text = notes.join('\n')
  assert.match(text, /no order number/)
  assert.match(text, /Plan P2 \(\$500\.00\) without Lots/)
  assert.match(text, /A line of the PO has no Lot/)
})

test('Lots not in the Sequence Sheet keep their own amount and scope, in order, before lines without a Lot', () => {
  const { changes, filled } = prefillFromPo(order({
    lines: [
      line({ lots: ['0060'], amount: 50 }),
      line({ lots: ['045'], description: '0140 - Attic ladder', amount: 40 }),
      line({ description: 'Model shelving', amount: 10 }),
    ],
  }), job)
  assert.deepEqual(changes.placeLines, [
    { id: 1, location: 'Lot 45', scope: 'Attic ladder', amount: '40.00' },
    { id: 2, location: 'Lot 60', scope: 'Add shelving', amount: '50.00' },
    { id: 3, location: '', scope: 'Model shelving', amount: '10.00' },
  ])
  assert.ok(filled.includes('2 Lots not in the Sequence Sheet yet (Other lines)'))
})

test('Lots not found printed and the reading warnings are passed on', () => {
  const { notes } = prefillFromPo(order({
    warnings: ['The lines do not add up to the total.'],
    lines: [line({ lots: ['15'], lotsChecked: false, amount: 10 })],
  }), job)
  assert.deepEqual(notes, [
    'Lot 15 could not be found printed in the PDF: check it.',
    'The lines do not add up to the total.',
  ])
})

test('PO numbers compare by letters and digits only', () => {
  assert.equal(samePoNumber('1277447-000', '1277447000'), true)
  assert.equal(samePoNumber('', ''), false)
  assert.equal(samePoNumber('A1', 'A2'), false)
})

test('Lots are told in short, in order and without leading zeros', async () => {
  const { lotList } = await import('../src/features/change-orders/utils/poPrefill.js')
  assert.equal(lotList(['0011', '0004', '0006', '0007', '0008', '0009', '12A']), 'Lots 4, 6–9, 11, 12A')
  assert.equal(lotList(['0002', '0003']), 'Lots 2, 3')
  assert.equal(lotList(['007']), 'Lot 7')
})

test('the line number a PO puts before the description is not part of the Scope', () => {
  const { changes } = prefillFromPo(order({
    lines: [
      line({ lots: ['12'], amount: 1689.6, description: '0050 - Add Attic Access Ladders' }),
      line({ lots: ['13'], amount: 1689.6, description: '0140 - Add Attic Access Ladders' }),
    ],
  }), job)
  assert.equal(changes.defaultScope, 'Add Attic Access Ladders')
  assert.deepEqual(changes.lineOverrides, {})
})

test('an order with one line takes the fuller scope of work, the order\'s or the line\'s; with several, each line keeps its own', () => {
  const onTheLine = prefillFromPo(order({
    description: 'Frame Walk Changes',
    lines: [{ lots: ['12'], lotsChecked: true, description: 'Frame Walk Change - Dbl french door L27 Extra No 01', amount: 237.51 }],
  }), job)
  assert.equal(onTheLine.changes.defaultScope, 'Frame Walk Change - Dbl french door L27 Extra No 01')

  const single = prefillFromPo(order({
    description: 'Lots 12 - 17. Man Door frame changed from 8/0 to 6/8 in height.',
    lines: [{ lots: ['12'], lotsChecked: true, description: '40-240 Finish Carpentry-Exterior Frames', amount: 688.58 }],
  }), job)
  assert.equal(single.changes.defaultScope, 'Lots 12 - 17. Man Door frame changed from 8/0 to 6/8 in height.')

  const several = prefillFromPo(order({
    description: 'Extras of the models',
    lines: [
      { lots: ['12'], lotsChecked: true, description: 'Barn door kit', amount: 100 },
      { lots: ['13'], lotsChecked: true, description: '', amount: 200 },
    ],
  }), job)
  const scopes = [several.changes.defaultScope, ...Object.values(several.changes.lineOverrides).map((own) => own.scope)]
  assert.deepEqual(scopes.filter(Boolean).sort(), ['Barn door kit', 'Extras of the models'])
})
