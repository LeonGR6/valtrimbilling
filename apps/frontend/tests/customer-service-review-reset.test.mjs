import test from 'node:test'
import assert from 'node:assert/strict'
import { requestFormDefaults } from '../src/features/customer-service/utils/requestFormValues.js'
import {
  reviewResetChanges,
  reviewResetQuestion,
} from '../src/features/customer-service/utils/requestReviewReset.js'
import {
  customerServiceViewNames,
  editUnavailableMessage,
  requestHomeView,
} from '../src/features/customer-service/utils/requestInbox.js'

// Finding H-02 (14 Dec 2026): the editor asks before saving a change that sends the request
// back to Needs review, as the server decides (private.update_customer_service_request_intake).

const request = {
  id: 2022,
  requestNumber: 'CS-2022',
  workflowStage: 'READY_TO_PROPOSE',
  reportedAt: '2026-12-10',
  priority: 'MEDIUM',
  builderName: 'Toll Brothers',
  jobId: '12',
  community: 'Metro Heights',
  lotNumber: '7',
  address: '123 Main St',
  latitude: 33.1,
  longitude: -117.2,
  contactName: 'Anelda Customer',
  contactEmail: 'customer@example.com',
  contactPhone: '',
  additionalContacts: [],
  // As the saved record reads them: option labels for kind and work type, the code for the task.
  serviceKind: 'Paid Extra',
  workType: 'Doors',
  serviceTask: 'GENERAL_FIX',
  estimatedDurationMinutes: 60,
  crewSize: 2,
  requestedWorkItems: [
    { id: '1', itemNumber: '1', description: 'Adjust the front door', materialRequired: false, chargeable: false },
  ],
  internalNotes: '',
}
const job = { id: 12, coordinates: { latitude: 33.1, longitude: -117.2 } }
const form = (changes = {}) => ({ ...requestFormDefaults(request), ...changes })

test('saving the request as it opened, or with other fields, keeps its stage', () => {
  assert.deepEqual(reviewResetChanges(request, form(), { job }), [])
  assert.deepEqual(reviewResetChanges(request, form({
    contactPhone: '6195550100', contactEmail: 'new@example.com', priority: 'HIGH', internalNotes: 'Call after 5',
    reportedAt: '2026-12-09',
  }), { job }), [])
  // "PAID EXTRA" is how the server stores "Paid Extra": not a change.
  assert.deepEqual(reviewResetChanges({ ...request, serviceKind: 'PAID_EXTRA' }, form(), { job }), [])
})

test('the property, the work and its planning send it back to review, named in the form order', () => {
  assert.deepEqual(reviewResetChanges(request, form({ estimatedDurationMinutes: '90' }), { job }), ['duration'])
  assert.deepEqual(reviewResetChanges(request, form({
    address: '125 Main St',
    crewSize: 1,
    serviceKind: 'Adjustment',
    requestedWorkItems: [
      { id: '1', itemNumber: 1, description: 'Adjust the front door', materialRequired: true, chargeable: false },
    ],
  }), { job }), ['address', 'items', 'serviceKind', 'crew'])
  assert.deepEqual(reviewResetChanges(request, form({ jobId: '13', lotNumber: ' 8 ' }), { job: { id: 13 } }), ['job', 'lot'])
  // A new work item, or an empty one left at the end, is compared as the server saves it.
  const items = form().requestedWorkItems
  assert.deepEqual(reviewResetChanges(request, form({
    requestedWorkItems: [...items, { id: 'new', itemNumber: 2, description: '  ' }],
  }), { job }), [])
  assert.deepEqual(reviewResetChanges(request, form({
    requestedWorkItems: [...items, { id: 'new', itemNumber: 2, description: 'Replace the hinge' }],
  }), { job }), ['items'])
})

test("the Job's coordinates changed in the Jobs catalog send it back too", () => {
  const moved = { id: 12, coordinates: { latitude: 33.2, longitude: -117.2 } }
  assert.deepEqual(reviewResetChanges(request, form(), { job: moved }), ['location'])
  // Without the Job, the coordinates are not checked: the server still decides.
  assert.deepEqual(reviewResetChanges(request, form()), [])
})

test('only Ready to propose and Needs contact go back to review', () => {
  const changed = form({ estimatedDurationMinutes: '90' })
  assert.deepEqual(reviewResetChanges({ ...request, workflowStage: 'NEEDS_CONTACT' }, changed, { job }), ['duration'])
  assert.deepEqual(reviewResetChanges({ ...request, workflowStage: 'NEEDS_REVIEW' }, changed, { job }), [])
  assert.deepEqual(reviewResetChanges({ ...request, closedAt: '2026-12-11T16:00:00Z' }, changed, { job }), [])
  assert.deepEqual(reviewResetChanges(null, changed, { job }), [])
})

test('the question says what changed and what saving does', () => {
  assert.deepEqual(reviewResetQuestion(request, ['duration']), {
    title: 'Send CS-2022 back to review?',
    text: 'You changed the duration. Saving sends CS-2022 back to Needs review: it must be reviewed again in '
      + 'Requests before a proposal can be sent.',
  })
  assert.equal(reviewResetQuestion(request, ['address', 'items', 'crew']).text.split('.')[0],
    'You changed the address, the work items and the crew')
  assert.equal(reviewResetQuestion(request, ['location']).text,
    "The Job's coordinates changed in the Jobs catalog since CS-2022 was saved, so saving also updates its location. "
    + 'Saving sends CS-2022 back to Needs review: it must be reviewed again in Requests before a proposal can be sent.')
})

test('a request that left the tab on screen is opened where it waits now', () => {
  assert.equal(requestHomeView({ ...request, workflowStage: 'NEEDS_REVIEW' }), 'REQUESTS')
  assert.equal(requestHomeView({ ...request, workflowStage: 'AWAITING_CUSTOMER' }), 'PROPOSALS')
  assert.equal(requestHomeView({ ...request, workflowStage: 'CONFIRMED' }), 'CALENDAR')
  assert.equal(requestHomeView({ ...request, closedAt: '2026-12-11T16:00:00Z' }), 'HISTORY')
  assert.equal(customerServiceViewNames[requestHomeView({ ...request, workflowStage: 'NEEDS_REVIEW' })], 'Requests')
})

test('an editor whose request changed meanwhile says why it cannot save', () => {
  assert.equal(editUnavailableMessage(request),
    'CS-2022 changed while you were editing and can no longer be edited here. '
    + 'These changes cannot be saved: close the editor to see it as it is now.')
})
