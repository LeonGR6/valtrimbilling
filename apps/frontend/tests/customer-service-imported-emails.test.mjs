import test from 'node:test'
import assert from 'node:assert/strict'
import { createCustomerServiceEmailInboxRepository } from '../src/features/customer-service/services/customerServiceEmailInboxRepository.js'
import {
  emptyImportedEmailFilters, filterImportedEmails, importedEmailReceivedDate, importedEmailRows, importedEmailStageOptions,
} from '../src/features/customer-service/utils/importedEmailHistory.js'
import { requestWorkflowStages } from '../src/features/customer-service/utils/requestInbox.js'

// History → Imported emails (3 Dec 2026).
const uuid = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
const email = (number, extra = {}) => ({
  id: uuid(number), sourceKind: 'FOLDER_MESSAGE', state: 'REGISTERED', subject: `Email ${number}`,
  sender: 'Builder · builder@example.com', receivedAt: '2026-11-20T18:00:00Z', createdAt: '2026-11-20T18:00:00Z',
  requestId: number, requestFolio: `CS-${number}`, requestWorkflowStage: 'NEEDS_REVIEW', reasonCode: '', ...extra,
})

test('every registered email is loaded 100 at a time, and one that moves between calls is kept once', async () => {
  const calls = []
  const rowFor = (number) => ({ ...email(number), updatedAt: '2026-11-20T18:00:00Z', resolutionVersion: 0 })
  const repository = createCustomerServiceEmailInboxRepository({ getClient: async () => ({ rpc: async (name, args) => {
    calls.push(args)
    const start = args.p_offset === 0 ? 1 : 100
    return { data: Array.from({ length: args.p_offset === 0 ? 100 : 30 }, (_, index) => rowFor(start + index)) }
  } }) })
  const { items: rows, complete } = await repository.listAll({ state: 'REGISTERED' })
  assert.deepEqual(calls.map((args) => [args.p_state, args.p_limit, args.p_offset]), [['REGISTERED', 100, 0], ['REGISTERED', 100, 100]])
  assert.equal(rows.length, 129)
  assert.equal(complete, true)
})

test('the imported email list says when there are more than it reads (H-18)', async () => {
  const calls = []
  const rowFor = (number) => ({ ...email(number), updatedAt: '2026-11-20T18:00:00Z', resolutionVersion: 0 })
  const total = 205
  const repository = createCustomerServiceEmailInboxRepository({ getClient: async () => ({ rpc: async (name, args) => {
    calls.push([args.p_limit, args.p_offset])
    const count = Math.max(0, Math.min(args.p_limit, total - args.p_offset))
    return { data: Array.from({ length: count }, (_, index) => rowFor(args.p_offset + index + 1)) }
  } }) })
  const more = await repository.listAll({ state: 'REGISTERED', max: 200 })
  assert.equal(more.items.length, 200)
  assert.equal(more.complete, false)
  // Two pages, then one row past the end to know there are more.
  assert.deepEqual(calls, [[100, 0], [100, 100], [1, 200]])
  // Exactly the maximum is the whole list.
  calls.length = 0
  const exact = await repository.listAll({ state: 'REGISTERED', max: 205 })
  assert.equal(exact.complete, true)
  assert.deepEqual(calls, [[100, 0], [100, 100], [5, 200], [1, 205]])
})

test('each email takes the stage Requests shows for its request, and the list is newest first', () => {
  const requests = [
    { id: 1, requestNumber: 'CS-1', workflowStage: 'READY_TO_PROPOSE', latestProposal: { status: 'COUNTER_PROPOSED' }, contactName: 'Craig Paul',
      community: 'Pickwick Lane', address: '142 Bridle Drive, Burbank, CA 91506' },
    { id: 2, requestNumber: 'CS-2', workflowStage: 'COMPLETED' },
  ]
  const rows = importedEmailRows([
    email(1, { receivedAt: '2026-10-22T21:14:00Z' }),
    email(2, { receivedAt: '2026-11-24T16:52:00Z' }),
    email(3, { receivedAt: '2026-11-23T22:23:00Z', requestWorkflowStage: 'AWAITING_CUSTOMER' }),
  ], requests)
  assert.deepEqual(rows.map((row) => [row.item.requestFolio, row.stage]),
    [['CS-2', 'COMPLETED'], ['CS-3', 'AWAITING_CUSTOMER'], ['CS-1', 'CUSTOMER_ANSWERED']])
  assert.deepEqual(importedEmailStageOptions(rows).map((option) => option.label), ['Awaiting customer', 'Customer answered', 'Completed'])
  // Completed is green, like the History table.
  assert.equal(requestWorkflowStages.COMPLETED.color, 'success')

  const search = (value) => filterImportedEmails(rows, { ...emptyImportedEmailFilters, search: value }).map((row) => row.item.requestFolio)
  assert.deepEqual(search('craig'), ['CS-1'])
  assert.deepEqual(search('bridle'), ['CS-1'])
  assert.deepEqual(search('cs-3'), ['CS-3'])
  assert.deepEqual(search('builder@example.com').length, 3)
  assert.deepEqual(filterImportedEmails(rows, { ...emptyImportedEmailFilters, stage: 'COMPLETED' }).map((row) => row.item.requestFolio), ['CS-2'])
})

// During the visit window the server moves the request to WORKING on its own. Until 14 Dec 2026
// that stage had no label: the email showed "—" and the Stage filter left it out.
test('an email whose visit is under way shows In progress and can be filtered by it', () => {
  const rows = importedEmailRows([email(6), email(7)], [
    { id: 6, requestNumber: 'CS-6', workflowStage: 'WORKING' },
    { id: 7, requestNumber: 'CS-7', workflowStage: 'COMPLETED' },
  ])
  assert.equal(requestWorkflowStages[rows.find((row) => row.item.requestFolio === 'CS-6').stage].label, 'In progress')
  assert.deepEqual(importedEmailStageOptions(rows), [
    { value: 'WORKING', label: 'In progress' },
    { value: 'COMPLETED', label: 'Completed' },
  ])
  assert.deepEqual(filterImportedEmails(rows, { ...emptyImportedEmailFilters, stage: 'WORKING' }).map((row) => row.item.requestFolio), ['CS-6'])
})

test('the received filters use the California day the email arrived', () => {
  // 11:30 PM on Nov 23 in California is already Nov 24 in UTC.
  const late = email(4, { receivedAt: '2026-11-24T07:30:00Z' })
  assert.equal(importedEmailReceivedDate(late), '2026-11-23')
  const rows = importedEmailRows([late, email(5, { receivedAt: '2026-11-25T17:00:00Z' })])
  const between = (from, to) => filterImportedEmails(rows, { ...emptyImportedEmailFilters, from, to }).map((row) => row.item.requestFolio)
  assert.deepEqual(between('2026-11-23', '2026-11-23'), ['CS-4'])
  assert.deepEqual(between('2026-11-24', ''), ['CS-5'])
  assert.deepEqual(between('', '2026-11-30'), ['CS-5', 'CS-4'])
})

test('History lists the emails marked "Not a request", with their own Stage value (H-10)', () => {
  const rows = importedEmailRows([
    email(1, { receivedAt: '2026-11-22T18:00:00Z' }),
    email(2, { state: 'DISMISSED', requestId: null, requestFolio: '', requestWorkflowStage: '', dismissedBy: 'Victor Ruiz',
      receivedAt: '2026-11-23T18:00:00Z', subject: 'Out of office' }),
  ], [])
  assert.deepEqual(rows.map((row) => [row.item.subject, row.stage]), [['Out of office', 'NOT_A_REQUEST'], ['Email 1', 'NEEDS_REVIEW']])
  assert.deepEqual(importedEmailStageOptions(rows).map((option) => option.value), ['NEEDS_REVIEW', 'NOT_A_REQUEST'])
  assert.equal(importedEmailStageOptions(rows).at(-1).label, 'Not a request')
  assert.deepEqual(filterImportedEmails(rows, { ...emptyImportedEmailFilters, stage: 'NOT_A_REQUEST' }).map((row) => row.item.subject),
    ['Out of office'])
  // The search finds it by what it says.
  assert.deepEqual(filterImportedEmails(rows, { ...emptyImportedEmailFilters, search: 'not a request' }).map((row) => row.item.subject),
    ['Out of office'])
})
