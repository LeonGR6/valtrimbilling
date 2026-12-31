import assert from 'node:assert/strict'
import test from 'node:test'

import { SIGN, buildActivity, describeChangeOf, filterActivity, groupByDay, placesForAddress, tellOrder } from '../src/features/hyphen-orders/services/hyphenActivity.js'
import { toOrderRow } from '../src/features/hyphen-orders/services/hyphenOrderRecord.js'

// Sample values, no real house.
let nextLine = 1
const line = (description, total, quantity = 1, extra = {}) => ({ line_num: String(nextLine++), description, total, quantity, ...extra })
const coded = (code, total, quantity = 1) => line(`${code}_${code}: Sample ${code}`, total, quantity)
const placed = (code, location, total) => line('Finish Carpentry - Lot: 0009 - SAMPLE', total, 1, { item_options: [{ optionName: code, locations: [{ location, quantity: '0', preferences: null }] }] })
const message = (id, orderId, kind, lines = [], more = {}) => ({ id, order_id: orderId, kind, cancellation: false, received_at: `2026-12-${10 + id}T18:00:00Z`, lines, ...more })
const order = (id, more = {}) => toOrderRow({
  order_id: id, environment: 'PROD', status: 'OPEN', has_original: true, po_number: `PO-${id}`, account_number: 'A-1', builder_id: 3, valtrim_builder_name: 'Sample Homes',
  subdivision: '100 - Sample Creek', lot: '0009', task_name: 'Finish Carpentry [A-1 _ X]', order_total: 100, line_count: 1, link_status: 'LINKED', job_id: 5, job_code: '1001',
  job_community: 'Sample Creek', lot_id: 9, lot_number: '9', address: '10 Sample St, Townsville, CA 90000', ...more,
})
const option = (id, code, price) => ({ id, code, description: `Sample ${code}`, price, isActive: true })
const jobs = (optionIds) => [{
  id: 5, code: '1001', builderId: 3, sequenceSheet: {
    plans: [{ id: 1, code: '2A', options: [option(1, 'DOOR-FIN002', 0), option(2, 'CLOS-OMIT01', -50), option(3, 'BATH01', 40)] }],
    phases: [{ id: 7, name: '2', lots: [{ id: 9, lotNumber: '9', planId: 1, optionIds, address: { text: '10 Sample St, Townsville, CA 90000' } }] }],
  },
}]
const signs = (entry) => entry.items.map((item) => [item.sign, item.option?.code ?? item.name])

test('an Option of an order is added, one taken back is cancelled, and neither is lost', () => {
  const option1 = coded('DOOR-FIN002', 0)
  const option2 = coded('CLOS-OMIT01', -50)
  const { story, inForce } = tellOrder([
    message(1, 1, 'ORDER', [option1, option2]),
    // Hyphen sends every line again, and the one it takes back in negative.
    message(2, 1, 'CHANGE_ORDER', [option1, option2, { ...option1, line_num: 'back', quantity: -1, total: 0 }]),
  ])
  assert.deepEqual(story.map((entry) => entry.kind), ['ORDER', 'CHANGE'])
  assert.deepEqual(signs(story[0]), [[SIGN.ADDED, 'DOOR-FIN002'], [SIGN.ADDED, 'CLOS-OMIT01']])
  assert.deepEqual(signs(story[1]), [[SIGN.CANCELLED, 'DOOR-FIN002']])
  assert.equal(inForce.length, 1)
  assert.equal(story[1].total, -50)
})

test('a line taken back and sent again with other numbers is one change, not two', () => {
  const before = coded('BATH-UPG1', 40)
  const { story } = tellOrder([
    message(1, 1, 'ORDER', [before]),
    message(2, 1, 'CHANGE_ORDER', [before, { ...before, line_num: 'back', quantity: -1, total: -40 }, { ...before, line_num: 'new', quantity: 2, total: 80 }]),
  ])
  assert.deepEqual(signs(story[1]), [[SIGN.CHANGED, 'BATH-UPG1']])
  assert.equal(describeChangeOf(story[1].items[0]), 'was 1, was $40.00')
})

test('the same line with another price is a change too', () => {
  const before = coded('BATH-UPG1', 40)
  const { story } = tellOrder([message(1, 1, 'ORDER', [before]), message(2, 1, 'CHANGE_ORDER', [{ ...before, total: 45 }])])
  assert.deepEqual(signs(story[1]), [[SIGN.CHANGED, 'BATH-UPG1']])
  assert.equal(story[1].total, 45)
})

test('a change without its order: what stays is not told as new', () => {
  const gone = coded('DOOR-FIN002', 0)
  const { story } = tellOrder([message(1, 1, 'CHANGE_ORDER', [gone, coded('BATH-UPG1', 40), { ...gone, line_num: 'back', quantity: -1 }])])
  assert.equal(story[0].kind, 'CHANGE')
  assert.deepEqual(signs(story[0]), [[SIGN.CANCELLED, 'DOOR-FIN002'], [SIGN.KEPT, 'BATH-UPG1']])
})

test('a new date, a message with nothing new and a cancellation are all told', () => {
  const work = line('Base', 100)
  const { story, inForce } = tellOrder([
    message(1, 1, 'ORDER', [work], { start_date: '2027-01-04', end_date: '2027-01-05' }),
    message(2, 1, 'CHANGE_ORDER', [work], { change_type: 'Reschedule', start_date: '2027-01-11', end_date: '2027-01-12' }),
    message(3, 1, 'CHANGE_ORDER', [work], { start_date: '2027-01-11', end_date: '2027-01-12' }),
    message(4, 1, 'ORDER', [], { cancellation: true }),
  ])
  assert.deepEqual(story.map((entry) => entry.kind), ['ORDER', 'DATE', 'NOTHING', 'CANCELLATION'])
  assert.deepEqual(story[1].movedFrom, { start: '2027-01-04', end: '2027-01-05' })
  assert.deepEqual(signs(story[3]), [[SIGN.CANCELLED, 'Base']])
  assert.equal(inForce.length, 0)
})

test('the same receipt sent twice is one; one with damage is told apart', () => {
  const { story } = tellOrder([
    message(1, 1, 'GOODS_RECEIPT'), message(2, 1, 'GOODS_RECEIPT', [{ line_num: '1', quantities: { received: 1, damaged: 0 } }]),
    message(3, 1, 'GOODS_RECEIPT', [{ line_num: '1', quantities: { received: 1, damaged: 2 } }]),
  ])
  assert.deepEqual(story.map((entry) => entry.messageIds), [[1, 2], [3]])
  assert.equal(story[1].detail, 'The receipt reports 2 damaged.')
})

const cancelledStory = () => {
  const gone = coded('DOOR-FIN002', 0)
  return [message(1, 1, 'ORDER', [gone, coded('CLOS-OMIT01', -50)]), message(2, 1, 'CHANGE_ORDER', [{ ...gone, line_num: 'back', quantity: -1 }])]
}

test('each Option says what Valtrim has: missing, still there, billed', () => {
  const messages = cancelledStory()
  const build = (optionIds, billed = []) => buildActivity({ orders: [order(1)], activity: { messages, billed }, jobs: jobs(optionIds) }).houses.get('lot-9').options
    .map((row) => [row.code, row.builder?.cancelled, row.state.tone, row.state.text])
  assert.deepEqual(build([]), [['CLOS-OMIT01', false, 'warning', 'Not on the Lot'], ['DOOR-FIN002', true, 'default', 'Not on the Lot']])
  assert.deepEqual(build([1, 2]), [['DOOR-FIN002', true, 'warning', 'Still on the Lot'], ['CLOS-OMIT01', false, 'success', 'On the Lot']])
  const billed = [{ lot_id: 9, code: 'DOOR-FIN002', package_id: 4, number: 'DP-00000004' }]
  assert.deepEqual(build([1], billed)[1], ['DOOR-FIN002', true, 'error', 'Still on the Lot, billed on DP-4'])
  assert.deepEqual(build([], billed)[1], ['DOOR-FIN002', true, 'warning', 'Off the Lot, but billed on DP-4'])
})

test('an Option the builder ordered again on another order is not left as cancelled', () => {
  const messages = [...cancelledStory(), message(3, 2, 'ORDER', [coded('DOOR-FIN002', 0)])]
  const { houses } = buildActivity({ orders: [order(1), order(2)], activity: { messages, billed: [] }, jobs: jobs([1]) })
  const house = houses.get('lot-9')
  assert.equal(house.options.find((row) => row.code === 'DOOR-FIN002').builder.cancelled, false)
  assert.equal(house.events.find((event) => event.kind === 'CHANGE').items[0].state.text, 'Ordered again')
})

test('Options that come by code take the name of the Plan and add up their places', () => {
  const messages = [message(1, 1, 'ORDER', [placed('BATH01', 'BED2BATH', 40), placed('BATH01', 'BED3BATH', 40), line('Finish Carpentry - Lot: 0009', 900)])]
  const { events, houses } = buildActivity({ orders: [order(1)], activity: { messages, billed: [] }, jobs: jobs([3]) })
  const [bath, work] = events[0].items
  assert.deepEqual([bath.name, bath.quantity, bath.total, bath.locations], ['Sample BATH01', 2, 80, ['Bed 2 Bath', 'Bed 3 Bath']])
  assert.equal(bath.state.text, '1 on the Lot')
  assert.deepEqual([work.name, work.total], ['Contract work', 900])
  assert.equal(events[0].total, 980)
  assert.equal(houses.get('lot-9').options.length, 1)
})

test('an Option of the Lot that Hyphen never named is there too', () => {
  const messages = [message(1, 1, 'ORDER', [coded('DOOR-FIN002', 0)])]
  const { houses } = buildActivity({ orders: [order(1)], activity: { messages, billed: [] }, jobs: jobs([1, 3]) })
  assert.deepEqual(houses.get('lot-9').options.map((row) => [row.code, row.builder === null]), [['DOOR-FIN002', false], ['BATH01', true]])
})

test('a receipt with only an address is a house of its own, never hidden', () => {
  const alone = order(3, { lot: null, subdivision: null, lot_id: null, job_id: null, link_status: 'NO_DATA', has_original: false, status: 'COMPLETE', address: '12 Sample St, Townsville, CA 90000' })
  const messages = [message(1, 1, 'ORDER', [coded('DOOR-FIN002', 0)]), message(1.5, 3, 'GOODS_RECEIPT')]
  const { events, houses, counts } = buildActivity({ orders: [order(1), alone], activity: { messages, billed: [] }, jobs: jobs([1]) })
  const house = houses.get('12-sample-st-townsville-ca-90000')
  assert.deepEqual([house.title, house.place, house.hasLot, house.onlyAddress], ['12 Sample St', 'Townsville, Sample Homes', false, true])
  assert.equal(counts.nolot, 1)
  assert.equal(counts.all, 2)
  assert.equal(filterActivity(events, { search: '12 sample' }).length, 1)
  assert.equal(filterActivity(events, { builder: '4' }).length, 0)
})

test('every message is told once, and only once', () => {
  const messages = [...cancelledStory(), message(3, 1, 'GOODS_RECEIPT'), message(4, 1, 'GOODS_RECEIPT'), message(5, 1, 'CHANGE_ORDER', [], { change_type: 'Other' })]
  const { events } = buildActivity({ orders: [order(1)], activity: { messages, billed: [] }, jobs: jobs([]) })
  assert.deepEqual(events.flatMap((event) => event.messageIds).sort(), [1, 2, 3, 4, 5])
})

test('a visit and a back charge do not say their name twice', () => {
  const told = (more, description) => buildActivity({
    orders: [order(1, more)], activity: { messages: [message(1, 1, 'ORDER', [line(description, more.order_total)])], billed: [] }, jobs: jobs([]),
  }).events[0]
  const visit = told({ order_type: 'ExtraPO', order_total: 0, task_name: 'Warranty Task - Doors' }, 'The door sticks')
  assert.deepEqual([visit.verb, visit.task, visit.detail], ['Warranty visit', 'Doors', 'The door sticks'])
  const charge = told({ order_total: -50, task_name: 'Back Charge EPO [X]' }, 'Back charge')
  assert.deepEqual([charge.verb, charge.task, charge.detail], ['Back charge', '', ''])
})

test('a view of Options keeps only the rows it is about, by day and house', () => {
  const { events, counts } = buildActivity({ orders: [order(1)], activity: { messages: cancelledStory(), billed: [] }, jobs: jobs([1]) })
  assert.deepEqual([counts.added, counts.cancelled, counts.differs], [1, 1, 2])
  const [day] = groupByDay(events, 'cancelled')
  assert.deepEqual(day.houses[0].events[0].items.map((item) => item.option.code), ['DOOR-FIN002'])
})

test('an address suggests the Job that already has a Lot on its street', () => {
  assert.equal(placesForAddress('12 Sample St, Townsville, CA 90000', 3, jobs([])).suggested?.id, 5)
  const named = [{ ...jobs([])[0], community: 'SAMPLE CREEK' }]
  assert.equal(placesForAddress('99 Sample Heights Dr, Townsville', 3, named).suggested?.id, 5)
  assert.equal(placesForAddress('12 Other St, Townsville, CA 90000', 3, jobs([])).suggested, null)
  assert.equal(placesForAddress('12 Sample St', 99, jobs([])).jobs.length, 1)
})
