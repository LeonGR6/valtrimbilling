import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { buildActivity } from '../src/features/hyphen-orders/services/hyphenActivity.js'
import { PRICE, buildApprovals, changesLot, describeOptionChanges, withPrices } from '../src/features/hyphen-orders/services/hyphenApprovals.js'
import { toOrderRow } from '../src/features/hyphen-orders/services/hyphenOrderRecord.js'
import { buildOptionReview, filterHouses, filterRows, groupRows, kbApproval, priceQuestions, saidOf, savedMoney, toSaveItem } from '../src/features/options/services/optionReview.js'

// Sample values, no real house.
const option = (id, code, price, more = {}) => ({ id, code, description: `Sample ${code}`, price, isActive: true, ...more })
const jobWith = ({ id = 5, code = '1001', options = [], optionIds = [], optionDetails = {}, optionPrices = {} } = {}) => ({
  id, code, builderId: 3, builder: 'Sample Homes', community: 'SAMPLE CREEK', isActive: true, sequenceSheet: {
    plans: [{ id: 1, code: '2A', options }],
    phases: [{ id: 7, name: '2', building: '', lots: [{ id: 9, lotNumber: '9', planId: 1, optionIds, optionDetails, optionPrices, address: { text: '10 Sample St, Townsville, CA 90000' } }] }],
  },
})

// ---------------------------------------------------------------- KB Home

const both = (code, state, kb, valtrim, kbQuantity = kb === null ? null : 1, valtrimQuantity = valtrim === null ? null : 1) => ({ code, name: `Sample ${code}`, state, kb, valtrim, kbQuantity, valtrimQuantity })
const entry = (more = {}) => ({ division: '3022', communityId: '999', lotKey: '9', community: 'Sample Oaks', jobId: 5, lotId: 9, orders: ['900001'], state: 'READY', options: [], before: [], billed: [], optionsPackage: null, seen: [], ...more })
const kb = (more, job) => buildOptionReview({ kb: [entry(more)], jobs: [jobWith(job)] }).rows
const PACKAGE = { package_id: 4, phase_id: 7, number: 'DP-4' }
const short = (row) => [row.type, row.action, row.clear, row.delta]

test('KB Home: an Option the Lot does not have is added, also when it is a credit', () => {
  const [credit, extra] = kb({ options: [both('2001', 'ONLY_KB', -13, null), both('2002', 'ONLY_KB', 25, null)] }, { options: [option(1, '2001', -13), option(2, '2002', 25)] })
  assert.deepEqual(short(credit), ['NEW', 'ADD', true, -13])
  assert.deepEqual(short(extra), ['NEW', 'ADD', true, 25])
  assert.deepEqual([extra.save.optionId, extra.save.phaseId, extra.save.quantity], [2, 7, 1])
})

test('KB Home: what the Plan does not have is created at the price of KB Home, and is a decision', () => {
  const [row] = kb({ options: [both('2009', 'ONLY_KB', 50, null, 2)] })
  assert.deepEqual(short(row), ['NEW', 'CREATE', false, 50])
  assert.deepEqual([row.save.price, row.save.quantity, row.effect], [25, 2, 'Add to Plan 2A and to the Lot'])
})

test('KB Home: a new Option its Plan has at another price asks which one stays', () => {
  const [row] = kb({ options: [both('2001', 'ONLY_KB', 25, null)] }, { options: [option(1, '2001', 40)] })
  assert.deepEqual(short(row), ['NEW', 'ADD', false, 25])
  assert.match(row.effect, /for \$40\.00: you choose the price/)
  assert.deepEqual(row.prices, { valtrim: 40, builder: 25 })
  assert.equal(savedMoney([row]), 40)
})

test('KB Home: a code the Plan has twice goes by its name, or to a person', () => {
  const twice = [option(1, '2001', 25, { description: 'Satin' }), option(2, '2001', 25, { description: 'Bronze' })]
  assert.equal(kb({ options: [{ ...both('2001', 'ONLY_KB', 25, null), name: 'BRONZE' }] }, { options: twice })[0].save.optionId, 2)
  assert.equal(kb({ options: [both('2001', 'ONLY_KB', 25, null)] }, { options: twice })[0].action, 'LOOK')
})

test('KB Home: nothing is added to a Lot whose Options are already billed', () => {
  const [row] = kb({ options: [both('2001', 'ONLY_KB', 25, null)], optionsPackage: PACKAGE }, { options: [option(1, '2001', 25)] })
  assert.deepEqual([row.action, row.saves, row.link.label], ['LOOK', false, 'Open DP-4'])
})

test('KB Home: an Option it took back is taken off the Lot, unless a Package charges it', () => {
  const back = { options: [both('2001', 'ONLY_VALTRIM', null, 25)], before: [{ code: '2001', name: 'Sample', quantity: 1, amount: 25, orderNumber: '900001', orderGone: false }] }
  const job = { options: [option(1, '2001', 25)], optionIds: [1] }
  assert.deepEqual(short(kb(back, job)[0]), ['CANCELLED', 'REMOVE', true, -25])
  const [billed] = kb({ ...back, billed: [{ ...PACKAGE, code: '2001' }] }, job)
  assert.deepEqual([billed.type, billed.action, billed.tone], ['CANCELLED', 'LOOK', 'error'])
})

test('KB Home: a $0 Option it took back is told too', () => {
  const before = [{ code: '2001', name: 'Sample', quantity: 1, amount: 0, orderNumber: '900001', orderGone: false }]
  assert.deepEqual(short(kb({ options: [both('2001', 'FREE', null, 0)], before }, { options: [option(1, '2001', 0)], optionIds: [1] })[0]), ['CANCELLED', 'REMOVE', true, 0])
})

test('KB Home: with its order gone, only what the Lot has is cancelled', () => {
  const before = ['2001', '2002'].map((code) => ({ code, name: 'Sample', quantity: 1, amount: 25, orderNumber: '900001', orderGone: true }))
  const rows = kb({ state: 'GONE', before }, { options: [option(1, '2001', 25), option(2, '2002', 25)], optionIds: [1] })
  assert.deepEqual(rows.map((row) => [row.code, row.type, row.detail]), [['2001', 'CANCELLED', 'KB Home took back order 900001']])
})

test('KB Home: an amount sent back on a second order is a cancellation, on one order it is not', () => {
  const options = [both('2001', 'DIFFERENT', 0, 25)]
  const job = { options: [option(1, '2001', 25)], optionIds: [1] }
  assert.equal(kb({ options, orders: ['1', '2'] }, job)[0].type, 'CANCELLED')
  assert.equal(kb({ options }, job)[0].type, 'DIFFERENT')
})

test('KB Home: an Option only Valtrim has may never have been ordered, so it is a decision', () => {
  assert.deepEqual(short(kb({ options: [both('2001', 'ONLY_VALTRIM', null, 25)] }, { options: [option(1, '2001', 25)], optionIds: [1] })[0]), ['DIFFERENT', 'REMOVE', false, -25])
})

test('KB Home: another quantity is changed with its places, another price is asked', () => {
  const job = { options: [option(1, '2001', 25)], optionIds: [1], optionDetails: { 1: { quantity: 2, locations: ['Hall', 'Den'] } } }
  const [units] = kb({ options: [both('2001', 'DIFFERENT', 75, 50, 3, 2)] }, job)
  assert.deepEqual([units.action, units.save.quantity, units.save.locations, units.delta], ['SET', 3, ['Hall', 'Den'], 25])
  const [price] = kb({ options: [both('2001', 'DIFFERENT', 60, 50, 2, 2)] }, job)
  assert.deepEqual([price.action, price.delta, price.saves, price.prices], ['PRICE', 10, false, { valtrim: 25, builder: 30 }])
  const [each] = kb({ options: [both('2001', 'DIFFERENT', 90, 50, 3, 2)] }, job)
  assert.deepEqual([each.action, each.prices], ['SET', { valtrim: 25, builder: 30 }])
  const [billed] = kb({ options: [both('2001', 'DIFFERENT', 60, 50, 2, 2)], billed: [{ ...PACKAGE, code: '2001' }] }, job)
  assert.deepEqual([billed.action, billed.prices, billed.billedOn, billed.link.label], ['PRICE', { valtrim: 25, builder: 30 }, 'DP-4', 'Open DP-4'])
})

test('KB Home: what is the same, free or inside the base is not told, and an unread PDF is counted', () => {
  assert.deepEqual(kb({ options: [both('1', 'SAME', 1, 1), both('2', 'FREE', 0, null), both('3', 'IN_BASE', null, 9)] }), [])
  assert.equal(buildOptionReview({ kb: [entry({ state: 'PENDING' })], jobs: [jobWith()] }).notRead, 1)
})

test('KB Home: one left as it is stays out until something in it changes', () => {
  const options = [both('2001', 'DIFFERENT', 60, 50)]
  const job = { options: [option(1, '2001', 50)], optionIds: [1] }
  const said = saidOf('DIFFERENT', { quantity: 1, amount: 60 }, { quantity: 1, amount: 50 })
  const seen = [{ code: '2001', said, at: '2026-12-31T18:00:00Z', by: 'Sample' }]
  const rows = kb({ options, seen }, job)
  assert.deepEqual([filterRows(rows, {}).length, filterRows(rows, { view: 'seen' }).length], [0, 1])
  assert.equal(filterRows(kb({ options: [both('2001', 'DIFFERENT', 61, 50)], seen }, job), {}).length, 1)
})

test('KB Home: the price that was chosen is saved on the Lot, or kept as a known difference', () => {
  const options = [both('2001', 'DIFFERENT', 60, 50), both('2002', 'ONLY_KB', 25, null)]
  const job = { options: [option(1, '2001', 50), option(2, '2002', 40)], optionIds: [1] }
  const rows = kb({ options }, job)
  assert.deepEqual(priceQuestions(rows).map(({ place, code, builder, prices }) => [place, code, builder, prices]), [
    ['SAMPLE CREEK, Lot 9, Plan 2A', '2001', 'KB Home', { valtrim: 50, builder: 60 }], ['SAMPLE CREEK, Lot 9, Plan 2A', '2002', 'KB Home', { valtrim: 40, builder: 25 }]])
  const all = (price) => Object.fromEntries(rows.map(({ id }) => [id, price]))

  const theirs = kbApproval(rows, all(PRICE.BUILDER))
  assert.deepEqual([theirs.save.map((item) => [item.code, item.save.action, item.save.takePrice]), theirs.seen], [[['2001', 'PRICE', true], ['2002', 'ADD', true]], []])

  const ours = kbApproval(rows, all(PRICE.VALTRIM))
  assert.deepEqual(ours.save.map((item) => [item.code, item.save.takePrice]), [['2002', false]])
  // Read again, neither of them asks: the new one is on the Lot at the price of Valtrim.
  const later = kb({ options: [options[0], both('2002', 'DIFFERENT', 25, 40)], seen: ours.seen }, { ...job, optionIds: [1, 2] })
  assert.deepEqual([filterRows(later, {}).length, filterRows(later, { view: 'seen' }).length], [0, 2])
})

// ---------------------------------------------------------------- Hyphen

const line = (num, code, total, quantity = 1) => ({ line_num: num, description: `${code}_${code}: Sample ${code}`, total, quantity })
const message = (id, orderId, kind, lines, more = {}) => ({ id, order_id: orderId, kind, cancellation: false, received_at: '2026-12-20T18:00:00Z', lines, ...more })
const order = (id, more = {}) => toOrderRow({
  order_id: id, environment: 'PROD', status: 'OPEN', has_original: true, po_number: `PO-${id}`, account_number: 'A-1', builder_id: 3, valtrim_builder_name: 'Sample Homes',
  subdivision: '100 - Sample Creek', lot: '0009', task_name: 'Finish Carpentry', order_total: 100, line_count: 1, link_status: 'LINKED', job_id: 5, job_code: '1001',
  job_community: 'Sample Creek', lot_id: 9, lot_number: '9', address: '10 Sample St, Townsville, CA 90000', end_date: '2027-02-01', start_date: '2027-02-01', ...more,
})
function hyphen({ orders = [order(1)], messages, billed = [], job }) {
  const sent = { messages, billed }
  const jobs = [jobWith(job)]
  const activity = buildActivity({ orders, activity: sent, jobs })
  return buildOptionReview({ activity, approvals: buildApprovals({ orders, sent, jobs, today: '2026-12-31', activity }), jobs })
}

test('Hyphen: what came is new, cancelled or different, with the money it moves', () => {
  const job = { options: [option(1, 'CLOS-OMIT01', -50), option(2, 'DOOR-FIN002', 30), option(3, 'BATH-UPG01', 100)], optionIds: [2, 3] }
  const { rows } = hyphen({ job, messages: [
    message(1, 1, 'ORDER', [line('1', 'CLOS-OMIT01', -50), line('2', 'DOOR-FIN002', 30), line('3', 'BATH-UPG01', 120)]),
    message(2, 1, 'CHANGE_ORDER', [line('4', 'DOOR-FIN002', -30, -1)]),
  ] })
  const told = Object.fromEntries(rows.map((row) => [row.code, short(row)]))
  assert.deepEqual(told, { 'CLOS-OMIT01': ['NEW', 'ADD', true, -50], 'DOOR-FIN002': ['CANCELLED', 'REMOVE', true, -30], 'BATH-UPG01': ['DIFFERENT', 'PRICE', false, 20] })
  assert.equal(savedMoney(rows), -80)
})

test('Hyphen: another price is asked, and the one the Lot has for itself is the one that counts', () => {
  const messages = [message(1, 1, 'ORDER', [line('3', 'BATH-UPG01', 120)])]
  const job = { options: [option(3, 'BATH-UPG01', 100)], optionIds: [3] }
  const { rows } = hyphen({ job, messages })
  assert.deepEqual(priceQuestions(rows).map(({ builder, prices }) => [builder, prices]), [['Sample Homes', { valtrim: 100, builder: 120 }]])
  const [keep, take] = [PRICE.VALTRIM, PRICE.BUILDER].map((price) => withPrices([rows[0].item], { [rows[0].id]: price })[0])
  assert.deepEqual([changesLot(keep), changesLot(take)], [false, true])
  assert.deepEqual(describeOptionChanges([]), [])
  // Taken before: the Plan still says $100.00 and there is nothing to ask.
  assert.deepEqual(hyphen({ job: { ...job, optionPrices: { 3: { price: 120 } } }, messages }).rows, [])
  // Not on the Lot yet: it is added, and the price is asked too.
  const [added] = hyphen({ job: { ...job, optionIds: [] }, messages }).rows
  assert.deepEqual([added.type, added.action, added.clear, added.prices, added.moves], ['NEW', 'ADD', false, { valtrim: 100, builder: 120 }, 100])
  // On a Package it is asked too: the Package does what Plan Pricing always did.
  const [billed] = hyphen({ job, messages, billed: [{ lot_id: 9, code: 'BATH-UPG01', package_id: 4, phase_id: 7, number: 'DP-4' }] }).rows
  assert.deepEqual([billed.action, billed.prices, billed.billedOn, billed.link.label], ['PRICE', { valtrim: 100, builder: 120 }, 'DP-4', 'Open DP-4'])
})

test('Hyphen: another finish of the same thing is a difference, not a new Option', () => {
  const { rows: [row] } = hyphen({ job: { options: [option(1, 'DOOR-FIN001', 10), option(2, 'DOOR-FIN002', 30)], optionIds: [1] }, messages: [message(1, 1, 'ORDER', [line('1', 'DOOR-FIN002', 30)])] })
  assert.deepEqual([row.type, row.valtrim.code, row.delta], ['DIFFERENT', 'DOOR-FIN001', 20])
})

test('Hyphen: once approved, what is still different is among the ones left as they are', () => {
  const { rows } = hyphen({
    job: { options: [option(3, 'BATH-UPG01', 100)], optionIds: [3] },
    messages: [message(1, 1, 'ORDER', [line('3', 'BATH-UPG01', 120)], { approved_at: '2026-12-30T18:00:00Z', approved_by: 'Sample' })],
  })
  assert.equal(filterRows(rows, {}).length, 0)
  const [row] = filterRows(rows, { view: 'seen' })
  assert.match(row.seen, /by Sample/)
})

test('Hyphen: the Options of a house without a Lot are told apart', () => {
  const { rows, houses } = hyphen({
    orders: [order(1, { lot: '0044', lot_id: null, lot_number: null, link_status: 'NO_LOT' })], messages: [message(1, 1, 'ORDER', [line('1', 'DOOR-FIN002', 30)])],
  })
  assert.deepEqual([rows.length, houses.length, houses[0].amount], [0, 1, 30])
  assert.equal(filterHouses(houses, { source: 'KB' }).length, 0)
  assert.equal(filterHouses(houses, { search: 'door-fin' }).length, 1)
})

// ---------------------------------------------------------------- The list

test('the list goes by Job and Lot, what was cancelled first, and finds by any word', () => {
  const rows = kb({ options: [both('2001', 'ONLY_KB', 25, null), both('2002', 'ONLY_VALTRIM', null, 25)], before: [{ code: '2002', amount: 25, quantity: 1, orderNumber: '900001', orderGone: false }] },
    { options: [option(1, '2001', 25), option(2, '2002', 25)], optionIds: [2] })
  const [job] = groupRows(rows)
  assert.deepEqual([job.jobCode, job.lots.length, job.lots[0].rows.map((row) => row.type)], ['1001', 1, ['CANCELLED', 'NEW']])
  assert.equal(job.builderName, 'Sample Homes')
  assert.equal(filterRows(rows, { search: 'sample homes lot 9 2001' }).length, 1)
  assert.equal(filterRows(rows, { view: 'cancelled' }).length, 1)
  assert.equal(filterRows(rows, { source: 'HYPHEN' }).length, 0)
  assert.deepEqual(describeOptionChanges(rows.map(toSaveItem)), ['SAMPLE CREEK, Lot 9: 2001 added to the Sequence Sheet; 2002 taken off the Sequence Sheet.'])
})

test('the page is in the menu, for Admins and Scheduling', () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
  assert.match(read('../src/routes/navigation.jsx'), /path: '\/options',[^}]*?allowedRoles: SCHEDULING_ROLES,/)
  assert.match(read('../src/components/layout/Sidebar/Sidebar.jsx'), /path: '\/options'/)
  // From a line they open the Package and the Plans of the Job. Their lists and what is edited there stay as they were.
  const routes = read('../src/routes/navigation.jsx')
  assert.match(routes, /const jobPlansPage = \[\.\.\.new Set\(\[\.\.\.planningPage, \.\.\.SCHEDULING_ROLES\]\)\]/)
  assert.match(routes, /job\/:jobId\/plans-options',[^}]*?allowedRoles: jobPlansPage,/)
  assert.match(routes, /path: '\/jobs',[^}]*?allowedRoles: planningPage/)
})
