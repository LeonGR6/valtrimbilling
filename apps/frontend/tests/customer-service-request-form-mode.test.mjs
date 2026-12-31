import assert from 'node:assert/strict'
import test from 'node:test'
import {
  requestFormMode, requestFormModes, requestFormSchemas,
} from '../src/features/customer-service/utils/requestFormMode.js'
import { requestWorkflowStages } from '../src/features/customer-service/utils/requestInbox.js'

// M9 block 1 (7 Dec 2026): the 8 ways the request window opens, and what each one allows.
const saved = (workflowStage, values = {}) => ({ id: 1, requestNumber: 'CS-4390', workflowStage, ...values })
const modes = {
  NEW: {},
  RECOVER_EMAIL: { emailImport: { id: 'import-1' } },
  COMPLETE_RECOVERY_PDF: { emailImport: { id: 'import-1', requestId: 596 }, recoveryRequest: { requestNumber: 'CS-1596' } },
  REVIEW: { request: saved('NEEDS_REVIEW'), readOnly: true, canEdit: true },
  VIEW: { request: saved('READY_TO_PROPOSE'), readOnly: true, canEdit: true },
  EDIT: { request: saved('READY_TO_PROPOSE') },
  EDIT_PRIORITY_AND_NOTES: { request: saved('CONFIRMED') },
  EDIT_INTERNAL_NOTES: { request: saved('COMPLETED') },
}
const formOf = (name) => requestFormMode(modes[name])

test('each of the 8 ways to open the window is told apart and keeps its title', () => {
  const titles = Object.fromEntries(Object.keys(modes).map((name) => [name, formOf(name).title]))
  assert.deepEqual(Object.keys(modes).map((name) => formOf(name).mode), Object.values(requestFormModes))
  assert.deepEqual(titles, {
    NEW: 'New request',
    RECOVER_EMAIL: 'Recover email import',
    COMPLETE_RECOVERY_PDF: 'Complete recovery PDF · CS-1596',
    REVIEW: 'View request · CS-4390',
    VIEW: 'View request · CS-4390',
    EDIT: 'Edit request · CS-4390',
    EDIT_PRIORITY_AND_NOTES: 'Edit priority & notes · CS-4390',
    EDIT_INTERNAL_NOTES: 'Edit internal notes · CS-4390',
  })
})

test('what each mode lets the coordinator change', () => {
  const locks = Object.fromEntries(Object.keys(modes).map((name) => {
    const { requestData, priority, internalNotes, sourceEmail } = formOf(name).locks
    return [name, { requestData, priority, internalNotes, sourceEmail }]
  }))
  assert.deepEqual(locks, {
    NEW: { requestData: false, priority: false, internalNotes: false, sourceEmail: false },
    RECOVER_EMAIL: { requestData: false, priority: false, internalNotes: false, sourceEmail: true },
    COMPLETE_RECOVERY_PDF: { requestData: true, priority: true, internalNotes: false, sourceEmail: true },
    REVIEW: { requestData: true, priority: true, internalNotes: true, sourceEmail: true },
    VIEW: { requestData: true, priority: true, internalNotes: true, sourceEmail: true },
    EDIT: { requestData: false, priority: false, internalNotes: false, sourceEmail: true },
    EDIT_PRIORITY_AND_NOTES: { requestData: true, priority: false, internalNotes: false, sourceEmail: true },
    EDIT_INTERNAL_NOTES: { requestData: true, priority: true, internalNotes: false, sourceEmail: true },
  })
})

test('the customer phone, like the rest of the request data, can be changed only in three modes', () => {
  const editable = Object.keys(modes).filter((name) => !formOf(name).locks.requestData)
  assert.deepEqual(editable, ['NEW', 'RECOVER_EMAIL', 'EDIT'])
})

test('which buttons each mode shows', () => {
  const buttons = Object.fromEntries(Object.keys(modes).map((name) => [name, formOf(name).buttons]))
  const editor = (save) => ({ save, edit: null, closeRequest: false, openProposal: false, dismiss: 'Cancel' })
  assert.deepEqual(buttons, {
    NEW: editor('Save for review'),
    RECOVER_EMAIL: editor('Save for review'),
    COMPLETE_RECOVERY_PDF: editor('Save for review'),
    REVIEW: { save: null, edit: 'Edit request', closeRequest: true, openProposal: false, dismiss: 'Close' },
    VIEW: { save: null, edit: 'Edit request', closeRequest: true, openProposal: true, dismiss: 'Close' },
    EDIT: editor('Save changes'),
    EDIT_PRIORITY_AND_NOTES: editor('Save changes'),
    EDIT_INTERNAL_NOTES: editor('Save changes'),
  })
  assert.equal(requestFormMode({ request: saved('CONFIRMED'), readOnly: true }).buttons.edit, 'Edit priority & notes')
  assert.equal(requestFormMode({ request: saved('COMPLETED'), readOnly: true }).buttons.edit, 'Edit internal notes')
})

test('only the review of a request in Needs review shows Mark ready to propose', () => {
  assert.deepEqual(Object.keys(modes).filter((name) => formOf(name).showsReview), ['REVIEW'])
  // A request closed without a visit keeps its last stage, but it is no longer reviewed.
  const closed = requestFormMode({ request: saved('NEEDS_REVIEW', { closedAt: '2026-12-05T18:00:00Z' }), readOnly: true })
  assert.equal(closed.mode, requestFormModes.VIEW)
  assert.equal(closed.stage, 'CLOSED')
  assert.equal(closed.showsReview, false)
})

test('the stage label and the source choice show only where they apply', () => {
  assert.deepEqual(Object.keys(modes).filter((name) => formOf(name).showsStage),
    ['REVIEW', 'VIEW', 'EDIT_PRIORITY_AND_NOTES', 'EDIT_INTERNAL_NOTES'])
  assert.deepEqual(Object.keys(modes).filter((name) => formOf(name).showsSourceChoice), ['NEW'])
})

test('what a save checks in each mode', () => {
  assert.deepEqual(Object.fromEntries(Object.keys(modes).map((name) => [name, formOf(name).validation])), {
    NEW: 'DRAFT',
    RECOVER_EMAIL: 'IMPORTED_DRAFT',
    COMPLETE_RECOVERY_PDF: 'IMPORTED_DRAFT',
    REVIEW: 'DRAFT',
    VIEW: 'DRAFT',
    EDIT: 'DRAFT',
    EDIT_PRIORITY_AND_NOTES: 'PRIORITY_AND_NOTES',
    EDIT_INTERNAL_NOTES: 'INTERNAL_NOTES',
  })
  const imported = (workflowStage) => requestFormMode({ request: saved(workflowStage, { emailImportId: 'import-1' }) })
  assert.equal(imported('NEEDS_REVIEW').validation, 'IMPORTED_DRAFT')
  assert.equal(imported('READY_TO_PROPOSE').validation, 'IMPORTED_COMPLETE')
  // A stage outside review and planning saves only a complete request.
  assert.equal(requestFormMode({ request: saved('NEEDS_CONTACT') }).validation, 'COMPLETE')
  for (const name of Object.keys(modes)) assert.ok(requestFormSchemas[formOf(name).validation], name)
})

test('the subtitle tells what the view allows', () => {
  assert.equal(formOf('REVIEW').subtitle,
    'Review the saved request. Select Edit request to complete or correct its information.')
  assert.equal(requestFormMode({ ...modes.REVIEW, canEdit: false }).subtitle,
    'View the saved request. Request information is read-only in this workspace.')
  assert.equal(requestFormMode({ request: saved('CONFIRMED'), readOnly: true, canEdit: true }).subtitle,
    'View the saved request. Only priority and internal notes can be edited.')
  assert.equal(requestFormMode({ request: saved('COMPLETED'), readOnly: true, canEdit: true }).subtitle,
    'View the completed request. Only internal notes can be edited.')
  assert.equal(formOf('EDIT').subtitle,
    'Saves changes to this same request and preserves its folio and original source.')
  assert.equal(formOf('NEW').subtitle, 'Saves the request in Supabase and privately retains its optional source PDF.')
})

test('closing with unsaved changes asks the right question', () => {
  assert.equal(formOf('NEW').discard.title, 'Discard this request?')
  assert.equal(formOf('EDIT').discard.title, 'Discard changes?')
  assert.equal(formOf('VIEW').closeLabel, 'Close request view')
  assert.equal(formOf('EDIT').closeLabel, 'Close request editor')
  assert.equal(formOf('NEW').closeLabel, 'Close new request')
})

test('the label beside the title says Customer answered when the customer answered (9 Dec 2026)', () => {
  const request = {
    id: 1, requestNumber: 'CS-4390', workflowStage: 'READY_TO_PROPOSE',
    latestProposal: { status: 'COUNTER_PROPOSED', counterDates: ['2026-12-04'] },
  }
  const form = requestFormMode({ request, readOnly: true, canEdit: true })
  // The stored stage still drives the rules; only the label changes.
  assert.equal(form.stage, 'READY_TO_PROPOSE')
  assert.equal(form.displayStage, 'CUSTOMER_ANSWERED')
  assert.equal(form.buttons.openProposal, true)
  assert.equal(requestFormMode({ request: { ...request, latestProposal: null }, readOnly: true }).displayStage,
    'READY_TO_PROPOSE')
  assert.equal(requestFormMode().displayStage, 'NEEDS_REVIEW')
})

// Every stage the database stores (valtrim.service_request_workflow_stage) has a label beside the
// title. In progress (WORKING) had none until 14 Dec 2026, so the window fell back to "Needs review".
test('the window names every stored stage, In progress included', () => {
  for (const stage of ['NEEDS_REVIEW', 'READY_TO_PROPOSE', 'AWAITING_CUSTOMER', 'NEEDS_CONTACT', 'CONFIRMED', 'WORKING', 'COMPLETED']) {
    assert.ok(requestWorkflowStages[requestFormMode({ request: saved(stage), readOnly: true }).displayStage]?.label, stage)
  }
  assert.equal(requestWorkflowStages[requestFormMode({ request: saved('WORKING'), readOnly: true }).displayStage].label, 'In progress')
})
