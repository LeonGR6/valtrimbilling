import assert from 'node:assert/strict'
import test from 'node:test'

import { changesFor, describeChange, toOrderChange } from '../src/features/hyphen-orders/services/hyphenChanges.js'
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
