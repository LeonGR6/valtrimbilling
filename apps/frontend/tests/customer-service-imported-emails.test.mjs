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
  const rows = await repository.listAll({ state: 'REGISTERED' })
  assert.deepEqual(calls.map((args) => [args.p_state, args.p_limit, args.p_offset]), [['REGISTERED', 100, 0], ['REGISTERED', 100, 100]])
  assert.equal(rows.length, 129)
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
