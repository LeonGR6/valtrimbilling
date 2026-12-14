// Which edits send a request back to Needs review, as the server decides when it saves one
// (private.update_customer_service_request_intake): from Ready to propose or Needs contact, a
// change to the property (Job, lot, address, or the Job's coordinates), the work items, or the
// service kind, work type, task, duration or crew. The editor asks before saving such a change
// (finding H-02, 14 Dec 2026); the server still decides.
import { toCustomerServiceIntakePayload } from './customerServiceIntake.js'

export const reviewResetStages = ['READY_TO_PROPOSE', 'NEEDS_CONTACT']

// Said in the editor of a request in those stages, before anything changes.
export const reviewResetNotice = 'Changes to the property, work items, service kind, work type, service task, '
  + 'duration or crew will require a new review.'

const changeNames = {
  job: 'the Project / Job',
  lot: 'the lot',
  address: 'the address',
  items: 'the work items',
  serviceKind: 'the service kind',
  workType: 'the work type',
  serviceTask: 'the service task',
  duration: 'the duration',
  crew: 'the crew',
}

const text = (value) => String(value ?? '').trim() || null
// "Warranty", "General fix" and GENERAL_FIX compare as the server stores them.
const code = (value) => text(value)?.toUpperCase().replace(/\s+/gu, '_') ?? null
const whole = (value) => {
  if (value === '' || value == null) return null
  const number = Number(value)
  return Number.isFinite(number) ? Math.trunc(number) : null
}
const coordinate = (value) => (value === '' || value == null || !Number.isFinite(Number(value)) ? null : Number(value))
const itemsKey = (items) => JSON.stringify([...items]
  .sort((left, right) => Number(left.itemNumber) - Number(right.itemNumber))
  .map((item) => [Number(item.itemNumber), String(item.description ?? '').trim(),
    Boolean(item.materialRequired), Boolean(item.chargeable)]))

// The changes in values (the form as it is saved) that send the saved request back to review,
// in the order the form shows them; [] when saving keeps its stage. job: the Job being saved,
// with its coordinates; the server takes the property's location from it, so coordinates
// changed in the Jobs catalog count too ('location'). Left out (undefined), they are not checked.
export function reviewResetChanges(request, values, { job } = {}) {
  if (!request || request.closedAt || !reviewResetStages.includes(request.workflowStage)) return []
  const { property, request: fields, items } = toCustomerServiceIntakePayload(values)
  const savedJobId = text(request.jobId) == null ? null : Number(request.jobId)
  const changes = []
  if (savedJobId !== property.jobId) changes.push('job')
  if (text(request.lotNumber) !== property.lotNumber) changes.push('lot')
  if (text(request.address) !== property.address) changes.push('address')
  if (job !== undefined && !changes.includes('job')
    && (coordinate(request.latitude) !== coordinate(job?.coordinates?.latitude)
      || coordinate(request.longitude) !== coordinate(job?.coordinates?.longitude))) changes.push('location')
  if (itemsKey(request.requestedWorkItems ?? []) !== itemsKey(items)) changes.push('items')
  if (code(request.serviceKind) !== code(fields.serviceKind)) changes.push('serviceKind')
  if (code(request.workType) !== code(fields.workCategory)) changes.push('workType')
  if (code(request.serviceTask) !== code(fields.serviceTask)) changes.push('serviceTask')
  if (whole(request.estimatedDurationMinutes) !== fields.estimatedDurationMinutes) changes.push('duration')
  if (whole(request.crewSize) !== fields.crewSize) changes.push('crew')
  return changes
}

const listed = (names) => (names.length < 2 ? names.join('')
  : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)

// The question the editor asks before saving those changes.
export function reviewResetQuestion(request, changes) {
  const folio = request.requestNumber
  const changed = changes.filter((change) => change !== 'location').map((change) => changeNames[change])
  const why = [
    changed.length ? `You changed ${listed(changed)}.` : '',
    changes.includes('location')
      ? `The Job's coordinates changed in the Jobs catalog since ${folio} was saved, so saving also updates its location.`
      : '',
  ].filter(Boolean).join(' ')
  return {
    title: `Send ${folio} back to review?`,
    text: `${why} Saving sends ${folio} back to Needs review: it must be reviewed again in Requests before a proposal can be sent.`,
  }
}
