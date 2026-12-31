import assert from 'node:assert/strict'
import test from 'node:test'
import {
  hasSourcePdf, requestWorkDetails, requestWorkFullText, requestWorkTitle,
} from '../src/features/customer-service/utils/requestListRow.js'
import { toCustomerServiceIntakeRecord } from '../src/features/customer-service/services/customerServiceIntakeRecord.js'

const importId = '00000000-0000-4000-8000-000000000901'
// As the light list returns a request: the attachments come with their name only.
const saved = ({ attachments = null, source = null, items = ['Front door sticks'], row = {} } = {}) => toCustomerServiceIntakeRecord({
  light: true, workOrderNumbers: [], workflowHistory: [], contacts: [{ role: 'PRIMARY', name: 'Ana Ruiz' }], property: {}, source,
  request: { id: 901, folio: 'CS-2901', workflow_stage: 'NEEDS_REVIEW', service_kind: 'ADJUSTMENT', service_task: 'GENERAL_FIX',
    estimated_duration_minutes: 60, crew_size: 1, email_import_id: attachments ? importId : null, ...row },
  items: items.map((description, index) => ({ id: index + 1, item_number: index + 1, description })),
  emailImport: attachments ? { id: importId, status: 'PROCESSED', has_body: true, source_payload: { attachments } } : null,
})

test('PDF opens only with a PDF, not with an email that brought photos (16 Dec 2026)', () => {
  assert.equal(hasSourcePdf(saved({ attachments: [{ name: 'IMG_1.jpg' }, { name: 'IMG_2.PNG' }] })), false)
  assert.equal(hasSourcePdf(saved({ attachments: [{ name: 'IMG_1.jpg' }, { name: 'Work Order.PDF' }] })), true)
  assert.equal(hasSourcePdf(saved({ attachments: [] })), false)
  assert.equal(hasSourcePdf(saved()), false)
  // Uploaded by hand, whatever its name, also while its file is still pending.
  const uploaded = { source_type: 'PDF', file_status: 'STORED', review_notes: [],
    file: { id: 9, bucket_id: 'customer-service', object_path: 'requests/901/scan', original_filename: 'scan' } }
  assert.equal(hasSourcePdf(saved({ source: uploaded })), true)
  assert.equal(hasSourcePdf(saved({ source: { ...uploaded, file_status: 'PENDING', file: null } })), true)
  assert.equal(hasSourcePdf(saved({ source: { source_type: 'EMAIL_TEXT', review_notes: [] } })), false)
})

test('Work says what was asked for, and its task goes in the line below (16 Dec 2026)', () => {
  const one = saved()
  assert.equal(requestWorkTitle(one), 'Front door sticks')
  assert.equal(requestWorkDetails(one), 'General fix · Adjustment · 1 item · 60 min · 1 person')
  assert.equal(requestWorkDetails(one, { withKind: false }), 'General fix · 1 item · 60 min · 1 person')
  const three = saved({ items: ['Front door sticks', 'Closet door off track', 'Missing handle'], row: { crew_size: 2 } })
  assert.equal(requestWorkTitle(three), 'Front door sticks · +2 more')
  assert.equal(requestWorkFullText(three), 'Front door sticks\nCloset door off track\nMissing handle')
  assert.equal(requestWorkDetails(three), 'General fix · Adjustment · 3 items · 60 min · 2 people')
  // A long description is cut at a word, so the row does not grow.
  const long = saved({ items: ['Primary bathroom — Shower enclosure door does not close, and it leaks on the left side — Repair', 'Other'] })
  assert.equal(requestWorkTitle(long), 'Primary bathroom — Shower enclosure door does not close, and it leaks… · +1 more')
  assert.ok(requestWorkTitle(saved({ items: ['x'.repeat(200)] })).length <= 71)
  // Nothing written yet.
  const empty = saved({ items: [], row: { service_task: null, service_kind: null, estimated_duration_minutes: null, crew_size: null } })
  assert.equal(requestWorkTitle(empty), 'Work not described')
  assert.equal(requestWorkDetails(empty), '')
})
