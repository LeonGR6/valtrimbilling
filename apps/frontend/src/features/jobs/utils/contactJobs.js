import { jobContactRoles } from '../data/jobContactRoles.js'

// The parts a contact has in active Jobs. Before it is deactivated, someone else takes each one.

const COMPANY_PARTS = [
  { field: 'supervisorId', type: 'SUPERVISOR', label: 'Supervisor' },
  ...jobContactRoles.filter((role) => role.source === 'company'),
]
const SUPERINTENDENT = jobContactRoles.find((role) => role.field === 'superintendentId')

const byName = (left, right) => left.name.localeCompare(right.name)
const byCode = (left, right) => String(left.code).localeCompare(String(right.code), 'en', { numeric: true })
const sameId = (left, right) => left != null && String(left) === String(right)

function partsOf(parts, contactId, jobs, candidatesOf) {
  return parts.flatMap((part) => {
    const own = jobs.filter((job) => job.isActive && sameId(job[part.field], contactId)).sort(byCode)
    if (own.length === 0) return []
    return [{
      type: part.type,
      field: part.field,
      label: part.label,
      optional: Boolean(part.optional),
      jobs: own.map((job) => ({ id: job.id, code: job.code, community: job.community })),
      candidates: candidatesOf(part).filter((person) => !sameId(person.id, contactId)).sort(byName)
        .map((person) => ({ id: person.id, name: person.name })),
    }]
  })
}

/** What a Company Contact does in active Jobs, with the active contacts of that type who can take it. */
export function companyContactParts(contact, jobs, people) {
  return partsOf(COMPANY_PARTS, contact.id, jobs, (part) =>
    people.filter((person) => person.isActive && (person.types ?? []).includes(part.type)))
}

/** The active Jobs of a Jobsite Superintendent, with the other active ones of the same Builder. */
export function superintendentParts(contact, jobs, contacts) {
  return partsOf([SUPERINTENDENT], contact.id, jobs, () => contacts.filter((candidate) =>
    candidate.isActive && candidate.type === SUPERINTENDENT.type && sameId(candidate.builderId, contact.builderId)))
}

/** { SUPERVISOR: 12, ESTIMATOR: null } ready to send, or null while a part that needs someone has nobody. */
export function chosenReplacements(parts, chosen) {
  const result = {}
  for (const part of parts) {
    const value = chosen[part.type]
    if (value === undefined || value === '') return null
    if (value === 'NONE' && !part.optional) return null
    result[part.type] = value === 'NONE' ? null : Number(value)
  }
  return result
}
