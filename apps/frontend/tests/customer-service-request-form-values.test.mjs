import assert from 'node:assert/strict'
import test from 'node:test'
import { toCustomerServiceIntakeRecord } from '../src/features/customer-service/services/customerServiceIntakeRecord.js'
import {
  describedRequestedWorkItemCount, formatPdfSize, maxEmailTextCharacters, reportedAtSourceLabels, requestFormDefaults,
} from '../src/features/customer-service/utils/requestFormValues.js'

// M9 block 2 (7 Dec 2026): what the request window starts from and shows, out of the window.

test('a new request starts on the California day, at medium priority, with one empty work item', () => {
  // 11:30 PM in California is already Dec 8 in UTC.
  const values = requestFormDefaults(null, new Date('2026-12-08T07:30:00Z'))
  assert.equal(values.reportedAt, '2026-12-07')
  assert.equal(values.priority, 'MEDIUM')
  assert.equal(values.contactPhoneCountry, 'US')
  assert.deepEqual(values.additionalContacts, [])
  assert.equal(values.requestedWorkItems.length, 1)
  assert.equal(values.requestedWorkItems[0].description, '')
  for (const field of ['builderName', 'jobId', 'address', 'coordinates', 'contactName', 'serviceTask', 'internalNotes']) {
    assert.equal(values[field], '', field)
  }
})

test('a saved request starts from what it has saved', () => {
  const request = toCustomerServiceIntakeRecord({
    request: { id: 7, folio: 'CS-7007', submission_key: 'manual-7', reported_on: '2026-12-01', reported_on_source: 'MANUAL',
      due_on: '2026-12-08', priority: 'HIGH', workflow_stage: 'NEEDS_REVIEW', homeowner_name: 'Elena Rivera',
      internal_notes: 'Gate code 1234', created_at: '2026-12-01T17:00:00Z', updated_at: '2026-12-01T17:00:00Z' },
    property: { job_id: null, lot_number: '30', address: '142 Bridle Drive', latitude: null, longitude: null },
    contacts: [{ id: 1, role: 'PRIMARY', name: 'Elena Rivera', email: null, phone: null }],
    items: [{ id: 2, item_number: 1, description: 'Adjust the entry door', material_required: false, chargeable: false }],
    source: null, emailImport: null, workflowHistory: [],
  })
  const values = requestFormDefaults(request, new Date('2026-12-07T18:00:00Z'))
  assert.equal(values.reportedAt, '2026-12-01')
  assert.equal(values.priority, 'HIGH')
  assert.equal(values.contactName, 'Elena Rivera')
  assert.equal(values.internalNotes, 'Gate code 1234')
  assert.deepEqual(values.requestedWorkItems.map((item) => item.description), ['Adjust the entry door'])
})

test('only work items with a description count for the general fix duration', () => {
  assert.equal(describedRequestedWorkItemCount([{ description: 'Adjust door' }, { description: '   ' },
    { description: '' }, { description: 'Caulk tub' }]), 2)
  assert.equal(describedRequestedWorkItemCount([]), 0)
})

test('the PDF size reads in KB below one megabyte and in MB above it', () => {
  assert.equal(formatPdfSize(300), '1 KB')
  assert.equal(formatPdfSize(2048), '2 KB')
  assert.equal(formatPdfSize(1.5 * 1024 * 1024), '1.5 MB')
})

test('every source of the reported date has a label, and pasted email text keeps its limit', () => {
  assert.deepEqual(Object.keys(reportedAtSourceLabels), ['EMAIL_SENT', 'ORDER_DATE', 'SCHEDULED_DATE', 'MANUAL'])
  assert.equal(maxEmailTextCharacters, 50_000)
})
