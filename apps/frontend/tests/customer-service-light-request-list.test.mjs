import assert from 'node:assert/strict'
import test from 'node:test'
import { createCustomerServiceRequestStore } from '../src/features/customer-service/context/customerServiceRequestStore.js'
import { createCustomerServiceIntakeRepository } from '../src/features/customer-service/services/customerServiceIntakeRepository.js'
import { toCustomerServiceIntakeRecord } from '../src/features/customer-service/services/customerServiceIntakeRecord.js'
import { findPossibleDuplicates } from '../src/features/customer-service/utils/possibleDuplicates.js'

// M8 step 2 (7 Dec 2026): the request list is light. It carries no email body, PDF text
// or analysis; a request is read in full only when a dialog shows or edits it.
const importId = '00000000-0000-4000-8000-000000000801'
const updatedAt = '2026-12-07T18:00:00.123456+00:00'

function emailRecord({ light = false, id = 801, updated = updatedAt } = {}) {
  const payload = light
    ? { subject: 'Work order BY2679226-001', from: { emailAddress: { address: 'builder@example.com' } },
      conversationId: 'thread-801', attachments: [{ name: 'work-order.pdf' }] }
    : { subject: 'Work order BY2679226-001', from: { emailAddress: { address: 'builder@example.com' } },
      conversationId: 'thread-801', attachments: [{ id: 'pdf-1', name: 'work-order.pdf' }],
      bodyText: 'Homeowner Elena Rivera reports the entry door does not close.' }
  return {
    ...(light && { light: true, workOrderNumbers: ['BY2679226-001'] }),
    request: { id, folio: `CS-${id}`, submission_key: importId, email_import_id: importId, priority: 'MEDIUM',
      reported_on: null, reported_on_source: 'MANUAL', due_on: null, workflow_stage: 'NEEDS_REVIEW',
      homeowner_name: 'Elena Rivera', created_at: '2026-12-07T17:00:00Z', updated_at: updated,
      reviewed_at: null, valtrim_items_confirmed: false },
    property: { job_id: 688, lot_number: '2200', address: '142 Bridle Drive', latitude: null, longitude: null },
    contacts: [{ id: 1, role: 'PRIMARY', name: 'Elena Rivera', email: null, phone: null }],
    items: [{ id: 2, item_number: 1, description: 'Adjust the entry door', material_required: false, chargeable: false }],
    source: null,
    emailImport: light
      ? { id: importId, status: 'PROCESSED', source_payload: payload, has_body: true, has_extraction: true }
      : { id: importId, status: 'PROCESSED', attachment_refs: [], source_payload: payload,
        extraction_payload: { document: { workOrderNumbers: ['BY2679226-001'] }, contacts: [], items: [] } },
    workflowHistory: [{ id: 3, previous_stage: null, new_stage: 'NEEDS_REVIEW', changed_at: '2026-12-07T17:00:00Z' }],
  }
}

function pdfRecord({ light = false } = {}) {
  const record = emailRecord({ light, id: 802 })
  return {
    ...record,
    request: { ...record.request, email_import_id: null, submission_key: 'pdf-802' },
    emailImport: null,
    source: { source_type: 'PDF', file_status: 'STORED', file_error: null, review_notes: [],
      file: { id: 9, bucket_id: 'customer-service', object_path: 'requests/802/order.pdf', original_filename: 'order.pdf' },
      ...(light
        ? { has_email_text: false, has_extraction: true }
        : { extracted_text: 'Work order BY2679226-001', extraction_model: 'test',
          extraction_payload: { document: { workOrderNumbers: ['BY2679226-001'] } } }) },
  }
}

test('a light email request keeps what the list shows but not the email body or the analysis', () => {
  const light = toCustomerServiceIntakeRecord(emailRecord({ light: true }))
  const full = toCustomerServiceIntakeRecord(emailRecord())
  assert.equal(light.detailLoaded, false)
  assert.equal(full.detailLoaded, true)
  for (const key of ['requestNumber', 'updatedAt', 'workflowStage', 'contactName', 'address', 'conversationId', 'description']) {
    assert.equal(light[key], full[key], key)
  }
  assert.deepEqual(light.workOrderNumbers, ['BY2679226-001'])
  assert.deepEqual(light.workOrderNumbers, full.workOrderNumbers)
  assert.equal(light.sourceEmail.subject, 'Work order BY2679226-001')
  assert.equal(light.sourceEmail.from, 'builder@example.com')
  assert.deepEqual(light.sourceEmail.attachmentNames, ['work-order.pdf'])
  assert.equal(light.sourceEmail.body, '')
  assert.ok(full.sourceEmail.body.includes('entry door'))
  // The list still knows the request has an email to open; the analysis comes with the full read.
  assert.equal(light.sourceDocument.sourceType, 'EMAIL_TEXT')
  assert.equal(light.sourceDocument.extraction, null)
  assert.ok(full.sourceDocument.extraction)
})

test('a light request whose email had no body and no analysis has no source to open', () => {
  const record = emailRecord({ light: true })
  record.emailImport = { ...record.emailImport, has_body: false, has_extraction: false }
  assert.equal(toCustomerServiceIntakeRecord(record).sourceDocument, null)
})

test('a light PDF request keeps its file and order numbers without the PDF text', () => {
  const light = toCustomerServiceIntakeRecord(pdfRecord({ light: true }))
  const full = toCustomerServiceIntakeRecord(pdfRecord())
  assert.equal(light.sourceDocument.sourceType, 'PDF')
  assert.equal(light.sourceDocument.extraction, null)
  assert.equal(light.sourceDocument.storage.originalFilename, 'order.pdf')
  assert.equal(full.sourceDocument.extraction.text, 'Work order BY2679226-001')
  assert.deepEqual(light.workOrderNumbers, ['BY2679226-001'])
})

test('the possible duplicate warning still finds the same order number on light requests', () => {
  const first = toCustomerServiceIntakeRecord(pdfRecord({ light: true }))
  const second = toCustomerServiceIntakeRecord(emailRecord({ light: true }))
  const [match] = findPossibleDuplicates(second, [first, second])
  assert.equal(match.request.requestNumber, 'CS-802')
  assert.ok(match.reasons.includes('ORDER'))
})

function repositoryFor(rows) {
  const calls = []
  const repository = createCustomerServiceIntakeRepository({
    uploadPdf: async () => assert.fail('No upload expected.'),
    getClient: async () => ({
      rpc: async (name, params) => {
        calls.push({ name, params })
        if (name === 'list_customer_service_requests') return { data: rows.list() }
        if (name === 'read_customer_service_request_intakes') return { data: await rows.full(params.p_request_id) }
        return assert.fail(`Unexpected RPC ${name}`)
      },
    }),
  })
  return { repository, calls }
}

test('the list reads the light function and opening a request reads only that one in full', async () => {
  const { repository, calls } = repositoryFor({
    list: () => [emailRecord({ light: true, id: 801 }), emailRecord({ light: true, id: 803 })],
    full: async (id) => [emailRecord({ id })],
  })
  const store = createCustomerServiceRequestStore(repository)
  await store.reloadRequests()
  assert.deepEqual(calls.map((call) => call.name), ['list_customer_service_requests'])
  assert.deepEqual(store.getSnapshot().requests.map((entry) => entry.detailLoaded), [false, false])

  const full = await store.loadRequestDetail(803)
  assert.deepEqual(calls[1], { name: 'read_customer_service_request_intakes', params: { p_request_id: 803 } })
  assert.equal(full.detailLoaded, true)
  // Replaced in place: the list keeps its order.
  assert.deepEqual(store.getSnapshot().requests.map((entry) => [entry.id, entry.detailLoaded]), [[801, false], [803, true]])
  // Already full: no second read.
  assert.equal(await store.loadRequestDetail(803), full)
  assert.equal(calls.length, 2)
})

test('two dialogs opening the same request share one read', async () => {
  let release
  const { repository, calls } = repositoryFor({
    list: () => [emailRecord({ light: true })],
    full: (id) => new Promise((resolve) => { release = () => resolve([emailRecord({ id })]) }),
  })
  const store = createCustomerServiceRequestStore(repository)
  await store.reloadRequests()
  const first = store.loadRequestDetail(801)
  const second = store.loadRequestDetail('801')
  await new Promise((resolve) => setImmediate(resolve))
  release()
  assert.equal(await first, await second)
  assert.equal(calls.filter((call) => call.name === 'read_customer_service_request_intakes').length, 1)
})

test('a reload keeps an opened request while it is unchanged and takes the light one once it changes', async () => {
  let listUpdatedAt = updatedAt
  const { repository } = repositoryFor({
    list: () => [emailRecord({ light: true, updated: listUpdatedAt })],
    full: async (id) => [emailRecord({ id })],
  })
  const store = createCustomerServiceRequestStore(repository)
  await store.reloadRequests()
  const full = await store.loadRequestDetail(801)
  await store.reloadRequests()
  assert.equal(store.getSnapshot().requests[0], full)

  listUpdatedAt = '2026-12-07T19:00:00.000000+00:00'
  await store.reloadRequests()
  const [current] = store.getSnapshot().requests
  assert.equal(current.detailLoaded, false)
  assert.equal(current.updatedAt, listUpdatedAt)
})

test('an older full read never replaces a newer saved copy', async () => {
  let release
  const { repository } = repositoryFor({
    list: () => [emailRecord({ light: true })],
    full: (id) => new Promise((resolve) => { release = () => resolve([emailRecord({ id })]) }),
  })
  const saved = { ...toCustomerServiceIntakeRecord(emailRecord({ updated: '2026-12-07T20:00:00Z' })), internalNotes: 'Saved meanwhile' }
  const store = createCustomerServiceRequestStore({ ...repository, update: async () => saved })
  await store.reloadRequests()
  const pending = store.loadRequestDetail(801)
  await new Promise((resolve) => setImmediate(resolve))
  await store.updateRequest(store.getSnapshot().requests[0], {})
  release()
  await pending
  assert.equal(store.getSnapshot().requests[0], saved)
})
