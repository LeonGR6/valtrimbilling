import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import {
  countLots, describeKbChange, describeKbRule, describeRuleEffect, describeRun, filterLots, kbOptionsAmount, finishedReads, nextReadStep, orderState, runProblem,
} from '../src/features/kb-orders/services/kbOrderRecord.js'

const lot = (lotKey, status, more = {}) => ({
  lotKey, status, jobCode: '900', jobCommunity: 'SAMPLE', community: 'Sample Oaks - 177', address: '1 Sample Way',
  plan: 'A', phase: '1', lastSent: null, checkedAt: null, draws: [], ...more,
})

test('Differences leaves out what someone already checked, and Lots Valtrim lacks', () => {
  const lots = [lot('10', 'DIFFERENT'), lot('2', 'DIFFERENT'), lot('3', 'DIFFERENT', { checkedAt: '2026-12-01' }), lot('4', 'NO_LOT'), lot('5', 'MATCHES')]
  assert.deepEqual(filterLots(lots, { view: 'problems' }).map(({ lotKey }) => lotKey), ['2', '10'])
  assert.deepEqual(countLots(lots), { problems: 2, waiting: 0, matches: 1, notOrdered: 0, noLot: 1, all: 5 })
})

test('the search needs every word, and Lots Valtrim lacks come newest first', () => {
  const lots = [lot('1', 'NO_LOT', { lastSent: '2025-01-02' }), lot('2', 'NO_LOT', { lastSent: '2026-01-02', address: '9 Other St' })]
  assert.deepEqual(filterLots(lots, { view: 'noLot' }).map(({ lotKey }) => lotKey), ['2', '1'])
  assert.deepEqual(filterLots(lots, { view: 'all', search: 'oaks OTHER' }).map(({ lotKey }) => lotKey), ['2'])
})

test('the Options KB Home pays are what its Draw has over the Plan part', () => {
  const draws = [
    { draw: 1, expected: 600, kb: 600, options: false },
    { draw: 3, expected: 350, kb: 337, options: true },
  ]
  assert.equal(kbOptionsAmount({ options: 150, draws }), 137)
  assert.equal(kbOptionsAmount({ options: 150, draws: [{ ...draws[1], kb: null }] }), null)
})

test('a change reads as words', () => {
  assert.equal(describeKbChange({ kind: 'CHANGED', fields: { amount: { from: 1042, to: 1055 } } }), 'Amount $1,042.00 → $1,055.00')
  assert.equal(describeKbChange({ kind: 'BACK', fields: { dateSent: { from: null, to: '2026-12-01' } } }), 'Back in the KB Home list · Date sent none → Dec 1, 2026')
  assert.equal(describeKbChange({ kind: 'GONE' }), 'No longer in the KB Home list')
})

test('every order says where it stands', () => {
  const label = (order) => orderState({ attention: null, reviewedAt: null, ...order }).label
  assert.equal(label({}), 'No changes')
  assert.equal(label({ reviewedAt: '2026-12-22' }), 'Reviewed')
  assert.equal(label({ attention: 'CHANGED', reviewedAt: '2026-12-22' }), 'Changed')
  assert.equal(label({ attention: 'CHANGED', rule: 'Addresses do not matter' }), 'By rule')
})

test('a Lot a rule accepts is no longer a difference', () => {
  assert.equal(countLots([lot('1', 'DIFFERENT'), lot('2', 'DIFFERENT', { rule: 'Up to $15 is fine' })]).problems, 1)
})

test('a rule is told by what it does, not by what was asked', () => {
  const overview = { divisions: [{ code: '3022', name: 'Inland Empire' }], communities: [{ id: '7', division: '3022', name: 'Sample Oaks - 177' }] }
  const words = (rule) => Object.values(describeKbRule({ division: null, communityId: null, lots: [], types: [], contains: null, minAmount: null, maxAmount: null, ...rule }, overview)).join(' | ')
  assert.equal(words({ kind: 'ACCEPT_DIFFERENCE', maxDifference: 15, direction: 'KB_LOWER', division: '3022', communityId: '7', lots: ['25', '28'] }),
    'Accept a difference of up to $15.00 when KB Home pays less | Sample Oaks - 177 · Lots 25, 28')
  assert.equal(words({ kind: 'DRAW', division: '3022', paySequence: '901', drawNumber: 3 }), 'Pay Seq 901 is Draw 3 | Inland Empire')
  assert.equal(words({ kind: 'NO_REVIEW', events: ['NEW', 'CHANGED'], onlyFields: ['address', 'dateSent'], types: ['Field PO'], maxAmount: 50 }),
    'Do not ask to review new and changed Field POs of $50.00 or less. The changed ones, only when nothing but the address and date sent changed | Every community')
  assert.equal(words({ kind: 'NOTE', note: 'Ask for the PO', contains: 'door' }),
    'Show “Ask for the PO” next to the orders with “door” in the description to review | Every community')
  assert.equal(describeRuleEffect({ rule: { kind: 'ACCEPT_DIFFERENCE' }, count: 1 }), 'Right now it fits 1 Lot.')
  assert.equal(describeRuleEffect({ rule: { kind: 'NOTE' }, count: 0 }), 'Right now it fits no order. It will work for the ones to come.')
})

test('each division says how its last read went', () => {
  const run = { status: 'SUCCESS', finishedAt: null, read: 1, failed: 0, left: 0, new: 2, changed: 0, gone: 1 }
  assert.equal(describeRun(null), 'Never read')
  assert.equal(describeRun(run), 'Last read —: 1 community, 2 new, 1 gone')
  assert.equal(describeRun({ ...run, status: 'RUNNING', left: 4 }), 'Reading… 1 read, 4 left')
  assert.equal(runProblem(run), null)
  assert.match(runProblem({ status: 'FAILED', errorCode: 'LOGIN_FAILED', error: 'Refused.' }), /^Refused\. Automatic reads .* stopped/)
  assert.equal(runProblem({ status: 'FAILED', errorCode: 'SESSION_LOST', error: 'Lost.' }), 'Lost.')
})

test('a read by hand goes on part by part, and never round and round', () => {
  const run = { id: 7, status: 'SUCCESS', read: 3, failed: 0, left: 5 }
  assert.equal(nextReadStep({ ...run, status: 'RUNNING' }, 7), 'WAIT')
  assert.equal(nextReadStep(run, 7), 'NEXT')
  assert.equal(nextReadStep({ ...run, left: 0 }, 7), 'DONE')
  assert.equal(nextReadStep({ ...run, read: 0 }, 7), 'DONE')
  assert.equal(nextReadStep({ ...run, status: 'FAILED' }, 7), 'DONE')
  assert.equal(nextReadStep(run, 6), 'DONE')
})

test('only Admins open KB Orders', async () => {
  const routes = await readFile(new URL('../src/routes/navigation.jsx', import.meta.url), 'utf8')
  assert.match(routes, /path: '\/kb-orders',[^}]*?allowedRoles: ADMIN_ROLES,/)
})

test('a read that finished since the last look is told once', () => {
  const look = (...runs) => ({ divisions: runs.map(([code, id, status]) => ({ code, lastRun: id ? { id, status } : null })) })
  const ids = (before, after) => finishedReads(before, after).map(({ id }) => id)
  const running = look(['A', 5, 'RUNNING'], ['B', 4, 'SUCCESS'])
  assert.deepEqual(ids(look(['A', 3, 'SUCCESS'], ['B', 4, 'SUCCESS']), running), [])
  assert.deepEqual(ids(running, look(['A', 5, 'SUCCESS'], ['B', 4, 'SUCCESS'])), [5])
  // It started and finished between two looks.
  assert.deepEqual(ids(running, look(['A', 5, 'FAILED'], ['B', 6, 'SUCCESS'])), [5, 6])
  assert.deepEqual(ids(running, running), [])
  assert.deepEqual(ids(look(['A', null]), look(['A', 1, 'SUCCESS'])), [1])
})
