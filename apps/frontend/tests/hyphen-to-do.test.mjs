import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildToDo, dayRange, daysLate, inOrderView, lotName, nextStep, orderVerdict, placeName, sameHouse, whatIsLeft, workKind,
} from '../src/features/hyphen-orders/services/hyphenToDo.js'

// Sample values, no real order, builder or house.
const TODAY = '2027-01-10'
const order = (changes = {}) => ({
  id: 1, orderId: 1, status: 'OPEN', hasOriginal: true, orderType: 'PurchaseOrder', orderTotal: 1000, poNumber: 'PO-1', accountNumber: 'A', builderId: 7,
  builderName: 'SAMPLE HOMES', subdivision: 'Oak', lot: '0012', lotNumber: '12', plan: '1', taskName: 'Finish Carpentry [x _ y]', startDate: '2027-02-01',
  endDate: '2027-02-03', linkStatus: 'LINKED', jobId: 5, jobCode: '900', jobCommunity: 'OAK', lotId: 50, needsReview: false, reviewReasons: [], pendingMessages: 1, ...changes,
})
const option = (id, code, price) => ({ id, code, description: code, price, isActive: true })
const jobOf = (lots) => ({
  id: 5, code: '900', community: 'OAK', builderId: 7, isActive: true,
  sequenceSheet: { plans: [{ id: 1, code: '1', name: '1', options: [option(3, 'CLOS-OMIT01', -50)] }], phases: [{ id: 30, name: '2', building: '', lots }] },
})
const job = jobOf([{ id: 50, lotNumber: '12', planId: 1, optionIds: [], reverse: false, address: null }])
const sheetOrder = (from, lines, changes = {}) => ({
  orderId: from.orderId, status: from.status, builderId: from.builderId, accountNumber: from.accountNumber, subdivision: from.subdivision, jobId: from.jobId,
  lot: from.lot, plan: from.plan, elevation: null, swing: null, phase: null, address: null, issueDate: null, taskName: from.taskName, optionsBilled: false,
  lines: lines.map(([description, total]) => ({ description, total, quantity: 1, item_options: null })), ...changes,
})
const build = (orders, extra = {}) => buildToDo({ orders, jobs: [job], today: TODAY, ...extra })
const keys = (toDo) => toDo.groups.map((group) => group.key)

test('an order that is linked and on time asks for nothing', () => {
  const toDo = build([order()], { sheetOrders: [sheetOrder(order(), [['Base', 1000]])] })
  assert.equal(toDo.total, 0)
  assert.equal(toDo.quiet.length, 1)
  assert.deepEqual(orderVerdict(order()), { tone: 'success', title: 'Nothing to do', detail: ['The builder expects it Feb 1 to Feb 3.'] })
})

test('a warranty visit waits until it is received or a person marks it', () => {
  const visit = order({ orderType: 'ExtraPO', orderTotal: 0, taskName: 'Warranty Task - Doors', startDate: '2027-01-08', endDate: '2027-01-08' })
  const lines = [sheetOrder(visit, [['The door does not close', 0]])]
  const toDo = build([visit], { sheetOrders: lines })
  assert.deepEqual(keys(toDo), ['warranty'])
  assert.equal(toDo.groups[0].rows[0].detail, 'The door does not close')
  assert.equal(toDo.groups[0].rows[0].late, 2)
  assert.equal(orderVerdict(visit, toDo.byOrder.get(1)).title, 'The builder asked for this visit 2 days ago')
  assert.equal(nextStep(visit, toDo.byOrder.get(1)).text, '2 days late')
  assert.equal(build([{ ...visit, pendingMessages: 0 }], { sheetOrders: lines }).total, 0)
  assert.equal(build([{ ...visit, status: 'COMPLETE' }], { sheetOrders: lines }).total, 0)
})

test('a back charge with no amount is told even after the builder closed it', () => {
  const notice = order({ orderType: 'ExtraPO', orderTotal: 0, status: 'COMPLETE', taskName: 'intent to back charge' })
  assert.equal(workKind(notice), 'ANNOUNCED')
  assert.deepEqual(keys(build([notice])), ['announced'])
  assert.deepEqual(keys(build([{ ...notice, pendingMessages: 0 }])), [])
})

test('work past its last day is late; today is not', () => {
  assert.equal(daysLate(order({ endDate: TODAY }), TODAY), 0)
  assert.equal(daysLate(order({ startDate: '2027-01-07', endDate: null }), TODAY), 3)
  assert.deepEqual(keys(build([order({ endDate: '2027-01-09' })])), ['late'])
  assert.deepEqual(keys(build([order({ endDate: '2027-01-09', status: 'COMPLETE' })])), [])
})

test('a community without a Job is one thing to do, with all its orders', () => {
  const orders = [1, 2].map((id) => order({ id, orderId: id, lot: String(id), jobId: null, lotId: null, jobCode: null, jobCommunity: null, linkStatus: 'NO_JOB' }))
  const communities = [{ key: 'A|Oak', accountNumber: 'A', subdivision: 'Oak', hyphenBuilder: 'SAMPLE', orderCount: 2, lotCount: 2, firstDate: '2027-02-01' }]
  const toDo = build(orders, { communities })
  assert.deepEqual(keys(toDo), ['job'])
  assert.deepEqual(toDo.groups[0].rows[0].orderIds, [1, 2])
  assert.equal(toDo.groups[0].rows[0].amount, 2000)
  assert.equal(toDo.byOrder.get(2)[0].to, '/jobs')
})

test('an account without a Builder is asked once', () => {
  const orders = [1, 2].map((id) => order({ id, orderId: id, builderId: null }))
  assert.equal(build(orders).groups.find((group) => group.key === 'account').rows.length, 1)
})

test('Options written in the lines: what can be filled goes to confirm, the rest is told by Lot', () => {
  const first = order()
  const second = order({ id: 2, orderId: 2, orderTotal: 0, startDate: '2027-01-20' })
  const sheetOrders = [
    sheetOrder(first, [['CLOS-OMIT01_CLOS-OMIT01: Omit Shelves', -50]]),
    sheetOrder(second, [['BATH-PKG002_BATH-PKG002: Bathroom - Upg 2', 0], ['BATH-PKG000_BATH-PKG000: Bathroom - Std', 0]]),
  ]
  const toDo = build([first, second], { sheetOrders })
  assert.deepEqual(keys(toDo), ['sheet', 'options'])
  assert.equal(toDo.groups[0].rows[0].detail, '1 Option')
  const [row] = toDo.groups[1].rows
  assert.deepEqual(row.orderIds, [2])
  assert.equal(row.detail, 'Bathroom - Upg 2: not an Option of its Plan.')
  assert.equal(row.date, '2027-01-20')
  assert.match(row.to, /\/phase\/30$/u)

  // A Lot already billed is never filled in: it is told.
  const billed = build([first], { sheetOrders: [{ ...sheetOrders[0], optionsBilled: true }] })
  assert.deepEqual(keys(billed), ['options'])
  assert.equal(billed.groups[0].rows[0].detail, 'Omit Shelves: not on the Lot. This Lot already has Options billed.')
  assert.equal(billed.groups[0].rows[0].amount, -50)
})

test('a new Lot is ready to confirm in the Sequence Sheets', () => {
  const fresh = order({ lot: '13', lotNumber: null, lotId: null, linkStatus: 'NO_LOT' })
  const toDo = build([fresh], { sheetOrders: [sheetOrder(fresh, [['Base', 1000]])] })
  assert.deepEqual(keys(toDo), ['sheet'])
  assert.equal(toDo.groups[0].rows[0].detail, '1 new Lot')
  assert.equal(orderVerdict(fresh, toDo.byOrder.get(1)).title, 'Filled in, ready to confirm')
})

test('extras go to where they are confirmed, and the ones that do not match to their Extra / CO', () => {
  const extra = order({ orderType: 'ExtraPO', orderTotal: -200 })
  const received = order({ id: 2, orderId: 2, hasOriginal: false, status: 'COMPLETE', lot: null, lotId: null, subdivision: null, jobCommunity: null, orderTotal: null, pendingMessages: 0 })
  const changeOrder = { id: 8, number: 'CO-1', status: 'PENDING', amount: 100, community: 'OAK', lots: '4' }
  const toDo = build([extra, received], {
    extras: {
      ready: [{ orderId: 1, scope: 'Back charge: paint', total: -200 }],
      different: [{ order: { orderId: 1, poNumber: 'PO-1', total: 120 }, changeOrder, amount: 100, reason: 'amount' }],
      finished: [{ order: { orderId: 2 }, changeOrder }],
    },
  })
  assert.deepEqual(keys(toDo), ['extras', 'different', 'approve'])
  assert.equal(toDo.byOrder.get(1)[0].to, '/hyphen-orders?view=extras')
  const [approve] = toDo.groups[2].rows
  assert.deepEqual([approve.title, approve.place, approve.to], ['Lot 4', 'OAK', '/change-orders/8'])
})

test('a change is told to the area it touches, and goes away when that area saw it', () => {
  const change = {
    key: '1|9', orderId: 1, poNumber: 'PO-1', cancelled: true, eventType: 'DM', total: 1000, originalTotal: 1000, builderId: 7, jobId: 5, jobCode: '900',
    community: 'OAK', lotNumber: '12', phaseId: 30, dates: ['2027-02-01'], packages: [{ id: 4, number: 'DP-1', phaseId: 30 }], seen: [],
  }
  const cancelled = order({ status: 'CANCELLED' })
  const toDo = build([cancelled], { changes: [change] })
  assert.deepEqual(keys(toDo), ['billing', 'scheduled'])
  assert.match(toDo.groups[0].rows[0].to, /\/package\/4$/u)
  assert.deepEqual(keys(build([cancelled], { changes: [{ ...change, seen: ['CALENDAR_CHANGE'] }] })), ['billing'])
  assert.equal(orderVerdict(cancelled).title, 'The builder cancelled this order')
})

test('a change whose order never came is told once, as a change, and never as late or received', () => {
  const only = order({ hasOriginal: false, orderTotal: 0, endDate: '2027-01-02', needsReview: true, reviewReasons: ['Change Order or Cancellation without the original Order.'] })
  const change = {
    key: '1|9', orderId: 1, poNumber: 'PO-1', cancelled: false, eventType: 'DM', total: 0, originalTotal: null, cancelledOptions: [{ name: 'Covered Patio', onLot: false }],
    builderId: 7, jobId: 5, jobCode: '900', community: 'OAK', lotNumber: '12', phaseId: 30, dates: [], packages: [{ id: 4, number: 'DP-1', phaseId: 30 }], seen: [],
  }
  assert.equal(workKind(only), 'CHANGE')
  assert.equal(workKind({ ...only, status: 'COMPLETE' }), 'RECEIPT')
  const toDo = build([only], { changes: [change] })
  assert.deepEqual(keys(toDo), ['billing'])
  assert.match(toDo.groups[0].rows[0].detail, /^The builder cancelled Covered Patio on PO PO-1\./u)
  // Nothing billed or scheduled: it is still told, with what changed.
  const untouched = build([only], { changes: [{ ...change, packages: [] }] })
  assert.deepEqual([keys(untouched), untouched.groups[0].rows[0].detail], [['review'], 'The builder cancelled Covered Patio on PO PO-1. The PO total is now $0.00.'])
  assert.deepEqual(keys(build([only])), ['review'])
  assert.equal(orderVerdict(only).title, 'The builder changed this order')
})

test('a cancelled Option the Lot still has is told even when it was never billed nor scheduled', () => {
  const only = order({ status: 'OPEN', has_original: false, pending_messages: 1 })
  const change = {
    key: '1|9', orderId: 1, poNumber: 'PO-1', cancelled: false, eventType: 'DM', total: 0, originalTotal: null, cancelledOptions: [{ name: 'Covered Patio', onLot: true, billed: false }],
    builderId: 1, jobId: 5, jobCode: '1001', community: 'Sample', lotNumber: '9', phaseId: 7, dates: [], packages: [], seen: [],
  }
  const row = build([only], { changes: [change] }).groups.find((group) => group.key === 'options').rows[0]
  assert.match(row.detail, /still on this Lot/u)
  assert.equal(build([only], { changes: [{ ...change, seen: ['BILLING_CHANGE'] }] }).groups.some((group) => group.key === 'options'), false)
})

test('a date the builder wants to move is one row, tied to its orders', () => {
  const dates = [{ draft: { jobId: 5, phaseId: 30, community: 'OAK', lotStart: '12', lotEnd: '12' }, items: [{ key: '1|2027-02-01', eventType: 'DM', from: '2027-02-04', to: '2027-02-01', reason: 'partial', coveredCount: 1, lotCount: 4 }] }]
  const toDo = build([order(), order({ id: 2, orderId: 2, orderTotal: 0 }), order({ id: 3, orderId: 3, taskName: 'Hardware' })], { dates })
  assert.deepEqual(keys(toDo), ['dates'])
  assert.deepEqual(toDo.groups[0].rows[0].orderIds, [1])
  assert.equal(toDo.groups[0].rows[0].detail, 'From Feb 4 to Feb 1. Only 1 of its 4 Lots has an order.')
})

test('names and dates read the way people say them', () => {
  assert.equal(placeName({ jobCommunity: null, subdivision: '2040P - Oakmont @ Sample' }), 'Oakmont @ Sample')
  assert.equal(lotName({ lot: '0007', lotNumber: null }), 'Lot 7')
  assert.equal(lotName({ lot: null, orderId: 33 }), 'Order 33')
  assert.equal(dayRange('2027-01-25', '2027-01-25'), 'Jan 25')
  assert.equal(dayRange(null, null), '')
})

test('the panel does not repeat what its answer already says', () => {
  const verdict = { detail: ['The door does not close', 'Send somebody.'] }
  const line = { description: 'The door does not close', total: 0 }
  assert.deepEqual(whatIsLeft(['The door does not close', 'Call first'], [line], verdict), { notes: ['Call first'], lines: [] })
  // A note that only repeats a line is told once, by the line.
  assert.deepEqual(whatIsLeft(['The door does not close'], [line], { detail: [] }), { notes: [], lines: [line] })
  assert.equal(whatIsLeft([], [{ ...line, total: 20 }], verdict).lines.length, 1)
})

test('the other orders of the house, by Lot or by community when there is no Lot yet', () => {
  const orders = [order(), order({ id: 2, orderId: 2 }), order({ id: 3, orderId: 3, lotId: 51, lot: '13' })]
  assert.deepEqual(sameHouse(orders[0], orders).map((other) => other.orderId), [2])
  const untied = [order({ lotId: null }), order({ id: 2, orderId: 2, lotId: null, lot: '12' })]
  assert.deepEqual(sameHouse(untied[0], untied).map((other) => other.orderId), [2])
})

test('the views of the list', () => {
  const byOrder = new Map([[1, []]])
  assert.ok(inOrderView('todo', order(), byOrder))
  assert.ok(!inOrderView('todo', order({ orderId: 2 }), byOrder))
  assert.ok(inOrderView('complete', order({ status: 'COMPLETE' }), byOrder))
})
