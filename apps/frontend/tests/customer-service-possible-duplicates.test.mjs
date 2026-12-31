import assert from 'node:assert/strict'
import test from 'node:test'
import {
  findPossibleDuplicates, notDuplicatePairKey, orderNumberKey, possibleDuplicateText, possibleDuplicatesByRequest,
  toDuplicateImportRows,
} from '../src/features/customer-service/utils/possibleDuplicates.js'

// Possible duplicate warning (plan v2 step 1.1, decision D5, 2 Dec 2026).
const request = (id, folio, values = {}) => ({
  id, requestNumber: folio, createdAt: `2026-12-0${id}T15:00:00Z`, workflowStage: 'NEEDS_REVIEW',
  builderName: 'Pulte', jobId: '', lotNumber: '', address: '', contactName: '', ...values,
})
const importRow = (requestId, conversationId, orderNumbers) => ({ request_id: requestId, conversation_id: conversationId,
  order_numbers: orderNumbers })
const reasonsOf = (matches) => matches.map((match) => [match.request.requestNumber, match.reasons])

test('an email resent with the same order, in the same thread, for the same house is a possible duplicate', () => {
  const first = request(1, 'CS-4390', { jobId: '688', lotNumber: '02200', address: '142 Bridle Drive, Burbank' })
  const second = request(2, 'CS-4501', { jobId: '688', lotNumber: '2200', address: '142 Bridle Dr.' })
  const importRows = toDuplicateImportRows([
    importRow(1, 'thread-a', ['BY2679226-001']), importRow(2, 'thread-a', ['by 2679226-001']),
  ])
  assert.deepEqual(reasonsOf(findPossibleDuplicates(second, [first, second], { importRows })),
    [['CS-4390', ['ORDER', 'HOUSE', 'THREAD']]])
  assert.equal(possibleDuplicateText(findPossibleDuplicates(second, [first, second], { importRows })[0]),
    'CS-4390 · same order number, same house, same email thread')
})

test('the same owner alone is not a duplicate', () => {
  const one = request(1, 'CS-3402', { contactName: 'Paul Craig', jobId: '690', lotNumber: '70' })
  const two = request(2, 'CS-3403', { contactName: 'Paul Craig', jobId: '691', lotNumber: '12' })
  assert.deepEqual(findPossibleDuplicates(two, [one, two]), [])
})

test('the house matches by Job and lot, or by the full address', () => {
  const open = request(1, 'CS-1001', { jobId: '695', lotNumber: '3044', address: '39635 Nicholas Court, Palmdale' })
  const sameLot = request(2, 'CS-1002', { jobId: '695', lotNumber: '3044' })
  const sameAddress = request(3, 'CS-1003', { address: '39635 NICHOLAS COURT  Palmdale' })
  const otherLot = request(4, 'CS-1004', { jobId: '695', lotNumber: '3045' })
  const lotOnly = request(5, 'CS-1005', { lotNumber: '3044' })
  const all = [open, sameLot, sameAddress, otherLot, lotOnly]
  assert.deepEqual(reasonsOf(findPossibleDuplicates(open, all)), [['CS-1002', ['HOUSE']], ['CS-1003', ['HOUSE']]])
})

test('order numbers count only when long enough and from the same Builder', () => {
  assert.equal(orderNumberKey(' by2679226-001 '), 'BY2679226001')
  assert.equal(orderNumberKey('1194'), '', 'a short number is often a lot or a page')
  assert.equal(orderNumberKey('Lot ABCDE'), '', 'an order number has a digit')
  const pulte = request(1, 'CS-2001')
  const kb = request(2, 'CS-2002', { builderName: 'KB Home' })
  const unknown = request(3, 'CS-2003', { builderName: '' })
  const importRows = toDuplicateImportRows([
    importRow(1, null, ['10015798', '1194']), importRow(2, null, ['10015798']), importRow(3, null, ['1194', '10015798']),
  ])
  assert.deepEqual(reasonsOf(findPossibleDuplicates(pulte, [pulte, kb, unknown], { importRows })),
    [['CS-2003', ['ORDER']]])
})

test('a PDF request reads its order numbers from its own extraction', () => {
  const imported = request(1, 'CS-3001')
  const typed = request(2, 'CS-3002', {
    sourceDocument: { extraction: { structuredData: { document: { workOrderNumbers: ['2222050W'] } } } },
  })
  const importRows = toDuplicateImportRows([importRow(1, 'thread-b', ['2222050W'])])
  assert.deepEqual(reasonsOf(findPossibleDuplicates(typed, [imported, typed], { importRows })),
    [['CS-3001', ['ORDER']]])
})

test('completed and closed requests never count, on either side', () => {
  const open = request(1, 'CS-4001', { jobId: '1', lotNumber: '7' })
  const completed = request(2, 'CS-4002', { jobId: '1', lotNumber: '7', workflowStage: 'COMPLETED' })
  const closed = request(3, 'CS-4003', { jobId: '1', lotNumber: '7', closedAt: '2026-12-01T10:00:00Z' })
  const confirmed = request(4, 'CS-4004', { jobId: '1', lotNumber: '7', workflowStage: 'CONFIRMED' })
  assert.deepEqual(reasonsOf(findPossibleDuplicates(open, [open, completed, closed, confirmed])),
    [['CS-4004', ['HOUSE']]], 'a confirmed visit is still open')
  assert.deepEqual(findPossibleDuplicates(completed, [open, completed]), [])
})

test('a pair marked Not a duplicate no longer warns, in either direction', () => {
  const one = request(1, 'CS-5001', { jobId: '1', lotNumber: '7' })
  const two = request(2, 'CS-5002', { jobId: '1', lotNumber: '7' })
  const three = request(3, 'CS-5003', { jobId: '1', lotNumber: '7' })
  const notDuplicatePairs = [{ requestId: 2, otherRequestId: 1 }]
  assert.equal(notDuplicatePairKey(2, 1), notDuplicatePairKey(1, 2))
  assert.deepEqual(reasonsOf(findPossibleDuplicates(one, [one, two, three], { notDuplicatePairs })),
    [['CS-5003', ['HOUSE']]])
  const byRequest = possibleDuplicatesByRequest([one, two, three], { notDuplicatePairs })
  assert.deepEqual(reasonsOf(byRequest.get(2)), [['CS-5003', ['HOUSE']]])
  assert.deepEqual(reasonsOf(byRequest.get(3)), [['CS-5001', ['HOUSE']], ['CS-5002', ['HOUSE']]])
})

test('a New request draft is checked before it has an id', () => {
  const open = request(1, 'CS-6001', { jobId: '695', lotNumber: '3044' })
  assert.deepEqual(reasonsOf(findPossibleDuplicates({ jobId: '695', lotNumber: '3044', builderName: 'Pulte' }, [open])),
    [['CS-6001', ['HOUSE']]])
  assert.deepEqual(findPossibleDuplicates({ jobId: '', lotNumber: '', address: '' }, [open]), [])
})

test('the strongest matches come first, then the oldest request', () => {
  const draft = { jobId: '1', lotNumber: '7', conversationId: 'thread-c' }
  const older = request(1, 'CS-7001', { jobId: '1', lotNumber: '7' })
  const stronger = request(2, 'CS-7002', { jobId: '1', lotNumber: '7', conversationId: 'thread-c' })
  const newer = request(3, 'CS-7003', { jobId: '1', lotNumber: '7' })
  assert.deepEqual(findPossibleDuplicates(draft, [newer, older, stronger]).map((match) => match.request.requestNumber),
    ['CS-7002', 'CS-7001', 'CS-7003'])
})

test('import rows without a request or with bad values are read safely', () => {
  assert.deepEqual(toDuplicateImportRows([
    { request_id: null, conversation_id: 'x', order_numbers: ['1'] },
    { request_id: '9', conversation_id: 5, order_numbers: 'BY1' },
    { request_id: 8, conversation_id: 'thread', order_numbers: ['A1', 3] },
  ]), [
    { requestId: 9, conversationId: '', orderNumbers: [] },
    { requestId: 8, conversationId: 'thread', orderNumbers: ['A1'] },
  ])
})
