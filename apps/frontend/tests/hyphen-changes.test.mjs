import assert from 'node:assert/strict'
import test from 'node:test'

import { changesFor, describeChange, optionName, packagesLead, toOrderChange } from '../src/features/hyphen-orders/services/hyphenChanges.js'
import { communityName, jobDraftFromHyphen, toHyphenCommunity } from '../src/features/jobs/utils/hyphenCommunities.js'

const today = '2026-12-21'
const money = (value) => `$${value.toFixed(2)}`
const change = (changes = {}) => toOrderChange({
  order_id: 1, last_message_id: 9, po_number: 'PO-1', status: 'OPEN', task_name: 'Finish Carpentry [1]',
  order_total: 120, original_total: 100, builder_id: 7, job_id: 1, job_code: '100', community: 'OAK', lot_number: '25', phase_id: 10,
  events: [{ type: 'DM', date: '2026-12-29' }, { type: 'EXT', date: '2026-10-14' }],
  packages: [{ id: 3, number: 'DP-3', status: 'DRAFT', event: 'DM', phase_id: 10 }, { id: 2, number: 'DP-2', status: 'PAID_CLOSED', event: 'EXT', phase_id: 10 }],
  seen: [], ...changes,
})

test('a change only looks at the event and Packages of its own task', () => {
  const read = change()
  assert.deepEqual([read.dates, read.packages.map((entry) => entry.number)], [['2026-12-29'], ['DP-3']])
})

test('each area sees what touches it, until it marks it as seen', () => {
  const all = [change()]
  assert.equal(changesFor('calendar', all, today).length, 1)
  assert.equal(changesFor('billing', all, today).length, 1)
  assert.equal(changesFor('calendar', [change({ events: [{ type: 'DM', date: '2026-12-01' }] })], today).length, 0)
  assert.equal(changesFor('billing', [change({ packages: [] })], today).length, 0)
  const seen = [change({ seen: ['CALENDAR_CHANGE'] })]
  assert.deepEqual([changesFor('calendar', seen, today).length, changesFor('billing', seen, today).length], [0, 1])
  assert.equal(all[0].key, '1|9')
})

test('the change is told in one sentence', () => {
  assert.equal(describeChange(change(), money), 'The builder changed PO PO-1 from $100.00 to $120.00.')
  assert.equal(describeChange(change({ status: 'CANCELLED', order_total: 0 }), money), 'The builder cancelled PO PO-1.')
  assert.match(describeChange(change({ order_total: 100 }), money), /changed the lines of PO PO-1\. The total is the same/)
})

test('an Option the builder cancelled is told by its name, and whether the Lot still has it', () => {
  const door = { description: 'DOOR-UPG2_DOOR-UPG2: Door Hardware  Upg 2', on_lot: true, packages: [] }
  const patio = { description: 'Covered Patio', on_lot: false, packages: [] }
  assert.equal(optionName(door.description), 'Door Hardware Upg 2')
  assert.equal(optionName('A_B: Patio'), 'A_B: Patio')
  assert.equal(describeChange(change({ cancelled_options: [door], order_total: 100 }), money),
    'The builder cancelled Door Hardware Upg 2 on PO PO-1. The PO total is still $100.00. It is still on this Lot in Valtrim.')
  assert.equal(describeChange(change({ cancelled_options: [door, patio], order_total: 80 }), money),
    'The builder cancelled Door Hardware Upg 2 and Covered Patio on PO PO-1. The PO total went from $100.00 to $80.00. Door Hardware Upg 2 is still on this Lot in Valtrim.')
})

test('a change to an order that never came does not invent what it was worth', () => {
  assert.equal(describeChange(change({ original_total: null }), money), 'The builder changed the lines of PO PO-1. Its total is now $120.00.')
  assert.equal(describeChange(change({ original_total: null, cancelled_options: [{ description: 'Covered Patio' }] }), money),
    'The builder cancelled Covered Patio on PO PO-1. The PO total is now $120.00.')
})

test('a cancelled Option points to the Packages that billed it, once each', () => {
  const billed = { id: 8, number: 'DP-8', status: 'PAID_CLOSED', phase_id: 10 }
  const read = change({ cancelled_options: [{ description: 'A', packages: [billed] }, { description: 'B', packages: [billed] }] })
  assert.deepEqual(read.packages, [{ id: 8, number: 'DP-8', status: 'PAID_CLOSED', phaseId: 10 }])
  assert.deepEqual(change({ cancelled_options: [{ description: 'A', packages: [] }] }).packages.map((entry) => entry.number), ['DP-3'])
})

test('an Option that was never billed does not read as if it was', () => {
  const packages = [{ id: 8, number: 'DP-8' }]
  const lead = (...options) => packagesLead(change({ cancelled_options: options }))
  assert.equal(packagesLead(change()), 'It is already on')
  assert.equal(lead({ code: 'A', description: 'Door', packages }), 'Billed on')
  assert.equal(lead({ code: 'B', description: 'Patio', packages: [] }), 'Not billed as an Option. The work of this order is on')
  assert.equal(lead({ code: null, description: 'Patio' }), 'The work of this order is on')
  assert.equal(lead({ code: 'A', description: 'Door', packages }, { code: 'B', description: 'Patio', packages: [] }), 'Door billed on')
})

test('a community opens the Job form with its Builder and name', () => {
  assert.equal(communityName('2040P - Oakmont at Sample Park'), 'OAKMONT')
  assert.equal(communityName('Cedar Beach-Market Rate'), 'CEDAR BEACH')
  assert.equal(communityName('Juniper Townhomes'), 'JUNIPER TOWNHOMES')
  assert.equal(communityName('ROSA AT VISTA'), 'ROSA')

  const community = toHyphenCommunity({ account_number: 'A', subdivision: 'Oak at Park', builder_id: 7, hyphen_builder_name: 'Sample Inc', order_count: 5, lot_count: 5 })
  const draft = jobDraftFromHyphen(community, [{ id: 7, name: 'SAMPLE', isActive: true }])
  assert.deepEqual(draft.values, { builder: 'SAMPLE', community: 'OAK' })
  const unknown = jobDraftFromHyphen({ ...community, builderId: null }, [])
  assert.deepEqual([unknown.values.builder, unknown.hints.builder], ['', 'Hyphen says Sample Inc. Choose the Builder.'])
})
