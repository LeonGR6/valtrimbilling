import assert from 'node:assert/strict'
import test from 'node:test'

import {
  groupPoFilesByJob,
  poFileStoragePath,
  toPoFile,
  toPoOrder,
  waitingPoFiles,
} from '../src/features/change-orders/services/changeOrderPoFileRecord.js'
import {
  importSummary,
  orderNextStep,
  poOrderLabel,
  poPrintedProject,
  reviewPath,
  singleDraftToOpen,
} from '../src/features/change-orders/utils/poImport.js'

const job = {
  id: 22,
  builderId: 3,
  builder: 'KB HOMES INLAND EMPIRE',
  community: 'RANCHO MADRINA',
  sequenceSheet: { plans: [{ id: 1, code: '2' }], phases: [{ id: 10, name: '44', building: '', lots: [{ id: 101, lotNumber: '9', planId: 1 }] }] },
}

const order = (fields) => toPoOrder({
  id: 5, file_id: 'f1', job_id: 22, position: 1, po_number: '50593297', document_kind: 'FIELD_PO',
  issued_date: '2026-10-09', builder_text: 'KB Home', project_text: 'Rancho Madrina 425921 - 116',
  requested_by_text: 'Michael Perez', description: 'front door casing', total_amount: 453.08, warnings: [],
  change_order_po_lines: [{ line_number: 1, lots: ['9'], lots_checked: true, description: 'replace the front door casing', amount: 453.08 }],
  ...fields,
})

test('a PDF waiting for a Job has no Job, lives under inbox/ and is not in any Job folder', () => {
  const waiting = toPoFile({ id: 'a', job_id: null, original_name: 'scan.pdf', size_bytes: 10 })
  const filed = toPoFile({ id: 'b', job_id: 22, original_name: 'po.pdf', size_bytes: 10 })
  assert.equal(waiting.jobId, null)
  assert.equal(poFileStoragePath(null, 'abc'), 'inbox/abc.pdf')
  assert.equal(poFileStoragePath(22, 'abc'), '22/abc.pdf')
  assert.deepEqual(Object.keys(groupPoFilesByJob([waiting, filed])), ['22'])
  assert.deepEqual(waitingPoFiles([waiting, filed]).map((file) => file.id), ['a'])
})

test('what the reading found about the Job and who asked is read from the row', () => {
  const read = order({ community_text: 'Rancho Madrina', change_order_po_lines: [{ line_number: 1, lots: [], place: 'Sales Office', amount: 10 }] })
  assert.deepEqual([read.community, read.requestedBy, read.lines[0].place], ['Rancho Madrina', 'Michael Perez', 'Sales Office'])
})

test('an order reads in one line, and so does what the PDF prints about its project', () => {
  assert.equal(poOrderLabel(order({})), 'Field PO 50593297 · Lot 9 · $453.08')
  assert.equal(poOrderLabel(order({ po_number: null, total_amount: null })), 'Field PO without a number · Lot 9')
  assert.equal(poPrintedProject([order({}), order({ id: 6 })]), 'KB Home · Rancho Madrina 425921 - 116')
})

test('an order with its Job: already on an Extra / CO, ready to be a Draft, or needing a person', () => {
  const exists = orderNextStep(order({}), job, [{ id: 1, number: 'CO-0004', poCoNumber: '50593297', status: 'DRAFT' }])
  assert.deepEqual([exists.state, exists.changeOrders[0].number], ['exists', 'CO-0004'])

  const ready = orderNextStep(order({}), job, [])
  assert.equal(ready.state, 'ready')
  assert.equal(ready.draft.rpc.p_requested_by, 'Michael Perez')

  const review = orderNextStep(order({ po_number: null }), job, [])
  assert.deepEqual([review.state, review.reasons], ['review', ['The PO has no order number printed.']])
})

test('the form opens filled from one order of a PDF', () => {
  assert.equal(reviewPath(22, 'f1', 5), '/change-orders/new?job=22&poFile=f1&poOrder=5')
})

test('a batch is told in words, and one PDF with one Draft opens that Draft', () => {
  const created = { key: 'a', phase: 'ready', jobId: 22, outcomes: { 5: { state: 'created', changeOrderId: 91 } } }
  const mixed = { key: 'b', phase: 'ready', jobId: 22, outcomes: { 6: { state: 'review' }, 7: { state: 'exists' }, 8: { state: 'created', changeOrderId: 92 } } }
  const needsJob = { key: 'c', phase: 'ready', jobId: null, outcomes: {} }
  const failed = { key: 'd', phase: 'failed', jobId: null, outcomes: {} }
  assert.equal(
    importSummary([created, mixed, needsJob, failed]),
    '2 Drafts created · 1 to review · 1 already on an Extra / CO · 1 PDF needs its Job · 1 PDF could not be read',
  )
  assert.equal(importSummary([]), '')
  assert.equal(singleDraftToOpen([created]), 91)
  assert.equal(singleDraftToOpen([mixed]), null)
  assert.equal(singleDraftToOpen([created, mixed]), null)
  assert.equal(singleDraftToOpen([needsJob]), null)
})
