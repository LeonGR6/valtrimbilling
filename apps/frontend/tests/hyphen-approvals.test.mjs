import assert from 'node:assert/strict'
import test from 'node:test'

import { buildActivity } from '../src/features/hyphen-orders/services/hyphenActivity.js'
import { buildApprovals, describeOptionChanges, describeSeen, finishedOrders, lotsInSheet, optionForms } from '../src/features/hyphen-orders/services/hyphenApprovals.js'
import { ordersDone } from '../src/features/hyphen-orders/services/hyphenSheetProposal.js'
import { toOrderRow } from '../src/features/hyphen-orders/services/hyphenOrderRecord.js'

// Sample values, no real house.
let nextLine = 1
const line = (code, total, quantity = 1) => ({ line_num: String(nextLine++), description: `${code}_${code}: Sample ${code}`, total, quantity })
const work = (description, total) => ({ line_num: String(nextLine++), description, total, quantity: 1 })
const message = (id, orderId, kind, lines = [], more = {}) => ({ id, order_id: orderId, kind, cancellation: false, received_at: '2026-12-20T18:00:00Z', lines, ...more })
const order = (id, more = {}) => toOrderRow({
  order_id: id, environment: 'PROD', status: 'OPEN', has_original: true, po_number: `PO-${id}`, account_number: 'A-1', builder_id: 3, valtrim_builder_name: 'Sample Homes',
  subdivision: '100 - Sample Creek', lot: '0009', task_name: 'Finish Carpentry', order_total: 100, line_count: 1, link_status: 'LINKED', job_id: 5, job_code: '1001',
  job_community: 'Sample Creek', lot_id: 9, lot_number: '9', address: '10 Sample St, Townsville, CA 90000', end_date: '2027-02-01', start_date: '2027-02-01', ...more,
})
const option = (id, code, price, isActive = true) => ({ id, code, description: `Sample ${code}`, price, isActive })
const lot = (optionIds) => ({ id: 9, lotNumber: '9', planId: 1, optionIds, optionDetails: {}, address: { text: '10 Sample St, Townsville, CA 90000' } })
const jobs = (optionIds) => [{
  id: 5, code: '1001', builderId: 3, community: 'SAMPLE CREEK', isActive: true, sequenceSheet: {
    plans: [{ id: 1, code: '2A', options: [option(1, 'DOOR-FIN002', 0), option(2, 'CLOS-OMIT01', -50)] }],
    phases: [{ id: 7, name: '2', building: '', lots: [lot(optionIds)] }],
  },
}]
const build = ({ orders = [order(1)], messages, billed = [], optionIds = [], ...more }) => {
  const sent = { messages, billed }
  const all = jobs(optionIds)
  return buildApprovals({ orders, sent, jobs: all, today: '2026-12-31', activity: buildActivity({ orders, activity: sent, jobs: all }), ...more })
}
const told = (approvals, section) => approvals.items.filter((item) => item.section === section).map((item) => [item.code, item.tick === null ? null : item.clear, item.effect])
const back = (from) => ({ ...from, line_num: 'back', quantity: -1, total: -from.total })

test('an Option the Lot does not have is clear, and one its Plan does not have is a decision', () => {
  const approvals = build({ messages: [message(1, 1, 'ORDER', [line('CLOS-OMIT01', -50), line('HOUS-ADU001', 900)])] })
  assert.deepEqual(told(approvals, 'options').sort(), [['CLOS-OMIT01', true, 'Add to the Lot'], ['HOUS-ADU001', false, 'Add to Plan 2A and to the Lot']])
  assert.deepEqual(told(approvals, 'orders'), [])
})

test('nothing comes ticked', () => {
  const approvals = build({ orders: [order(1), order(2)], messages: [message(1, 1, 'ORDER', [line('CLOS-OMIT01', -50)]), message(2, 2, 'ORDER', [work('Base', 100)])] })
  assert.deepEqual(approvals.items.map((item) => item.tick), [false, false])
})

test('a cancelled Option is taken off the Lot, unless a Package charges it', () => {
  const gone = line('DOOR-FIN002', 0)
  const messages = [message(1, 1, 'ORDER', [gone]), message(2, 1, 'CHANGE_ORDER', [back(gone)])]
  assert.deepEqual(told(build({ messages, optionIds: [1] }), 'options'), [['DOOR-FIN002', true, 'Take off the Lot. It is not billed yet']])
  const billed = [{ lot_id: 9, code: 'DOOR-FIN002', package_id: 4, phase_id: 7, number: 'DP-4' }]
  const [item] = build({ messages, optionIds: [1], billed }).items
  assert.deepEqual([item.clear, item.save.action, item.link.label], [false, 'LOOK', 'Open DP-4'])
  // It is told even when the Lot never had it.
  assert.deepEqual(told(build({ messages }), 'options'), [['DOOR-FIN002', true, 'Not on the Lot']])
})

test('a cancelled Option is told once, not again among the dates', () => {
  const gone = line('DOOR-FIN002', 30)
  const change = {
    key: '1|2', orderId: 1, poNumber: 'PO-1', cancelled: false, eventType: 'DM', total: 0, originalTotal: 30, cancelledOptions: [{ name: 'Sample', onLot: true, billed: false }],
    builderId: 3, jobId: 5, jobCode: '1001', community: 'Sample', lotNumber: '9', phaseId: 7, dates: ['2027-02-01'], packages: [], seen: [],
  }
  const { items } = build({ messages: [message(1, 1, 'ORDER', [gone]), message(2, 1, 'CHANGE_ORDER', [back(gone)])], optionIds: [1], changes: [change] })
  assert.deepEqual(items.map((item) => [item.section, item.amount, item.changes.length]), [['options', -30, 1]])
  const whole = build({ messages: [message(1, 1, 'ORDER', [work('Base', 100)])], changes: [{ ...change, cancelled: true, cancelledOptions: [] }] })
  assert.deepEqual(whole.items.map((item) => item.section), ['dates'])
})

test('a Lot with its Options billed does not take another one alone', () => {
  const billed = [{ lot_id: 9, code: 'DOOR-FIN002', package_id: 4, phase_id: 7, number: 'DP-4' }]
  assert.deepEqual(told(build({ messages: [message(1, 1, 'ORDER', [line('CLOS-OMIT01', -50)])], optionIds: [1], billed }), 'options'),
    [['CLOS-OMIT01', false, 'Not on the Lot, and its Options are already billed. It stays as it is']])
})

test('an order leaves the list only when nothing of it is left', () => {
  const approvals = build({ messages: [message(1, 1, 'ORDER', [line('CLOS-OMIT01', -50), line('HOUS-ADU001', 900)])] })
  const [omit, unit] = ['CLOS-OMIT01', 'HOUS-ADU001'].map((code) => approvals.items.find((item) => item.code === code))
  assert.deepEqual(finishedOrders(approvals.items, new Set([omit.id])), [])
  assert.deepEqual(finishedOrders(approvals.items, new Set([omit.id, unit.id])), [1])
})

test('every order that waits is in one section, and an approved one in none', () => {
  const orders = [
    order(1), order(2, { order_type: 'ExtraPO', order_total: 0, task_name: 'Warranty Task - Doors' }), order(3, { status: 'COMPLETE' }),
    order(4, { lot: null, subdivision: null, lot_id: null, job_id: null, link_status: 'NO_DATA', has_original: false, status: 'COMPLETE', address: '12 Sample St, Townsville' }),
    order(5, { subdivision: 'Other Place', lot_id: null, job_id: null, job_code: null, job_community: null, link_status: 'NO_JOB' }), order(6),
  ]
  const approvals = build({
    orders,
    messages: [
      message(1, 1, 'ORDER', [line('CLOS-OMIT01', -50)]), message(2, 2, 'ORDER', [work('The door sticks', 0)]), message(3, 3, 'ORDER', [work('Base', 100)]), message(4, 3, 'GOODS_RECEIPT'),
      message(5, 4, 'GOODS_RECEIPT'), message(6, 5, 'ORDER', [work('Base', 100)]), message(7, 6, 'ORDER', [work('Base', 100)], { approved_at: '2026-12-21T00:00:00Z' }),
    ],
  })
  assert.deepEqual(approvals.items.map((item) => [item.section, item.kind, item.orderIds]).sort(), [
    ['options', 'option', [1]], ['orders', 'job', [5]], ['orders', 'lot', [4]], ['orders', 'seen', [3]], ['warranty', 'seen', [2]],
  ].sort())
  // The house with only an address comes with the Job that has a Lot on its street.
  assert.equal(approvals.items.find((item) => item.kind === 'lot').suggested.jobId, 5)
  assert.deepEqual(approvals.messageIdsOf(3), [3, 4])
})

test('a house on an unknown street takes the Job of the other POs with its code', () => {
  const alone = (id, po) => order(id, { po_number: po, lot: null, subdivision: null, lot_id: null, job_id: null, link_status: 'NO_DATA', has_original: false, status: 'COMPLETE', address: '3 New Rd, Townsville' })
  const suggested = (...orders) => build({ orders, messages: orders.map((row, index) => message(index + 1, row.orderId, 'GOODS_RECEIPT')) }).items.find((item) => item.kind === 'lot').suggested.jobId
  assert.equal(suggested(order(1, { po_number: '77_001' }), alone(2, '77_002')), 5)
  assert.equal(suggested(order(1, { po_number: '77_001' }), order(3, { po_number: '77_003', job_id: 6, lot_id: null }), alone(2, '77_002')), null)
})

test('each order says if its Lot is in the Sheet, and one that is not cannot leave the list as seen', () => {
  const missing = order(2, { lot: '0077', lot_id: null, lot_number: null, link_status: 'NO_LOT' })
  const orders = [order(1), missing, order(3, { lot: 'SB1023', lot_id: null, lot_number: null, link_status: 'NO_LOT', status: 'COMPLETE' })]
  const messages = orders.map((row, index) => message(index + 1, row.orderId, 'ORDER', [work('Base', 100)]))
  const [here, gone, building] = build({ orders, messages }).items
  assert.deepEqual([here.state, here.row.sheet.in, here.effect], ['ORDERED', true, 'Approve only marks it as seen'])
  assert.deepEqual(here.row.address, { in: true, label: 'Address written by hand: 10 Sample St' })
  assert.deepEqual([gone.row.sheet.in, gone.tick, gone.skip], [false, null, 'Do not add it'])
  assert.deepEqual([building.state, building.row.sheet.label, building.tick], ['RECEIVED', 'A whole building, not a Lot', false])
})

test('a Job says which Lots of a community it has', () => {
  assert.deepEqual(lotsInSheet(jobs([])[0], ['0009', '9', '0012']), { inSheet: ['9'], missing: ['12'] })
})

test('what is approved goes to the Phase whole, and only its Lots change', () => {
  const [phase] = jobs([1])[0].sequenceSheet.phases
  const other = { ...lot([1]), id: 10, lotNumber: '10' }
  const [{ form }] = optionForms([{ ...phase, lots: [...phase.lots, other] }], [
    { action: 'REMOVE', lotId: 9, optionId: 1 }, { action: 'ADD', lotId: 9, optionId: 2, quantity: 2, locations: ['Bed 2'] },
  ])
  assert.deepEqual(form.lots.map((row) => row.optionIds), [[2], [1]])
  assert.equal(form.lots[0].optionDetails['2'].quantity, 2)
})

test('adding a new Lot leaves pending the order with an Option that was not written', () => {
  const orders = [{ orderId: 1, lines: [line('CLOS-OMIT01', -50)] }, { orderId: 2, lines: [line('HOUS-ADU001', 900)] }, { orderId: 3, lines: [work('Base', 100)] }]
  const rows = [
    { key: '2', state: 'FILL', optionId: 2, coded: { orderId: 1 } }, { key: 'HOUS-ADU001|ask', state: 'ASK', optionId: null, coded: { orderId: 2 } },
  ]
  const added = { key: '12', isNew: true, orders, plan: { state: 'FILL', proposed: { id: 1 } }, options: { rows } }
  assert.deepEqual(ordersDone([added]), [1, 3])
  // With a Plan chosen by hand none of its Options were written.
  assert.deepEqual(ordersDone([{ ...added, plan: { state: 'ASK', proposed: null }, options: { rows: [] } }], { 12: 1 }), [3])
})

test('each Lot tells what changed on it, and what was only seen is told by Lot or by community', () => {
  const item = (lot, code, action) => ({ group: { key: 'job-1', title: 'SAMPLE' }, row: { key: lot, title: `Lot ${lot}` }, code, save: { action } })
  assert.deepEqual(describeOptionChanges([item('1', 'A-1', 'ADD'), item('1', 'B-1', 'REMOVE'), item('2', 'A-1', 'SET')]), [
    'SAMPLE, Lot 1: A-1 added to the Sequence Sheet; B-1 taken off the Sequence Sheet.', 'SAMPLE, Lot 2: A-1 changed in the Sequence Sheet.',
  ])
  assert.deepEqual(describeSeen([item('1'), item('1'), item('2')]), ['SAMPLE, Lot 1: approved, marked as seen.', 'SAMPLE, Lot 2: approved, marked as seen.'])
  assert.deepEqual(describeSeen(['1', '2', '3', '4'].map((lot) => item(lot))), ['SAMPLE: 4 approved, marked as seen.'])
})

test('a community without a Job has one line for each order, with what a person needs to know it', () => {
  const alone = { subdivision: 'Sample Landing', lot_id: null, lot_number: null, job_id: null, job_code: null, job_community: null, link_status: 'NO_JOB', status: 'COMPLETE' }
  const orders = [
    order(1, { ...alone, po_number: '77_002', lot: '100354', plan: '01SAM (1)', address: '12 Sample Dr, Townsville, CA 90000', order_total: 713.1 }),
    order(2, { ...alone, po_number: '77_001', lot: '100353', plan: '03SAM (3)', address: '10 Sample Dr, Townsville, CA 90000', order_total: 850.5 }),
  ]
  const messages = orders.flatMap((row) => [message(row.orderId * 2, row.orderId, 'ORDER', [work('Base Model, C/O #1: PO Price Update', row.orderTotal)]), message(row.orderId * 2 + 1, row.orderId, 'GOODS_RECEIPT')])
  const [item, ...others] = build({ orders, messages, sheetOrders: [{ orderId: 1, elevation: 'A' }, { orderId: 2, elevation: 'C' }] }).items
  assert.deepEqual([item.kind, item.section, others.length], ['job', 'orders', 0])
  assert.deepEqual(item.lines.map((line) => [line.poNumber, line.lot, line.plan, line.street, line.state, line.total]), [
    ['77_001', '100353', '3, Elev. C', '10 Sample Dr', 'RECEIVED', 850.5], ['77_002', '100354', '1, Elev. A', '12 Sample Dr', 'RECEIVED', 713.1],
  ])
})

test('the line of an order takes the Plan of its Lot, and says nothing it does not know', () => {
  const lineOf = (more, elevation) => build({ orders: [order(1, more)], messages: [message(1, 1, 'ORDER', [work('Base', 100)])], sheetOrders: [{ orderId: 1, elevation }] }).items[0].lines[0]
  assert.deepEqual([lineOf({}, 'A').lot, lineOf({}, 'A').plan, lineOf({}).total], ['9', '2A', 100])
  const receipt = lineOf({ has_original: false, status: 'COMPLETE' })
  assert.deepEqual([receipt.total, receipt.onlyReceipt], [null, true])
  const gone = { lot_id: null, lot_number: null, lot: '0077', link_status: 'NO_LOT' }
  const plan = (value, elevation) => lineOf({ ...gone, plan: value }, elevation).plan
  assert.deepEqual([plan('0002', 'A'), plan('1-3193 (1-3193 G)', 'G'), plan('1-1815 (Plan 1-1815)', 'See Start'), plan('AD7 Tula', '38'), plan(null, null)], ['2, Elev. A', '1-3193, Elev. G', '1-1815', 'AD7 Tula, Elev. 38', ''])
})
