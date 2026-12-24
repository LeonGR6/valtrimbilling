import { activityTypeMap, getLotsLabel } from '../data/calendarEvents.js'
import { normalizePhoneNumber } from '../../../utils/phoneNumbers.js'

function findPerson(records, id, fallbackName) {
  return records.find((record) => record.id === id)
    ?? records.find((record) => record.name === fallbackName)
    ?? null
}

function createContact(kind, role, fallbackName, person) {
  return {
    kind,
    role,
    name: person?.name ?? fallbackName ?? '',
    email: person?.email?.trim() ?? '',
    phone: person?.phone?.trim() ?? '',
    officePhone: person?.officePhone?.trim() ?? '',
  }
}

export function getEventContacts(eventProps, jobs, people, builderContacts) {
  const job = jobs.find((item) => item.id === eventProps.jobId) ?? null
  const supervisor = findPerson(people, job?.supervisorId, eventProps.foreman)
  const superintendent = findPerson(
    builderContacts,
    job?.superintendentId,
    eventProps.superintendent,
  )
  // The Job's Scheduling contact (Company Contacts): the Calendar's emails go out in that person's name.
  const scheduling = job?.schedulingId
    ? people.find((record) => record.id === job.schedulingId) ?? null
    : null

  return {
    scheduling: scheduling ? createContact('SCHEDULING', 'Scheduling', '', scheduling) : null,
    supervisor: createContact(
      'SUPERVISOR',
      'Supervisor',
      eventProps.foreman,
      supervisor,
    ),
    superintendent: createContact(
      'JOBSITE_SUPERINTENDENT',
      'Jobsite Superintendent',
      eventProps.superintendent,
      superintendent,
    ),
  }
}

export function normalizeSmsPhone(phone) {
  return normalizePhoneNumber(phone) ?? ''
}

export function buildEmailUrl(email, subject, body, { cc = '' } = {}) {
  const recipient = String(email ?? '').trim()
  if (!recipient) return ''
  const copy = String(cc ?? '').trim()

  return `mailto:${recipient}?${copy ? `cc=${encodeURIComponent(copy)}&` : ''}subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
}

/**
 * Who goes in copy of an email written from the Calendar: the Job's Scheduling contact, unless that person
 * is the one writing it or the one it is written to. Returns the contact, or null.
 */
export function schedulingCopy(scheduling, { recipientEmail = '', userEmail = '' } = {}) {
  const email = String(scheduling?.email ?? '').trim().toLowerCase()
  if (!email) return null
  const same = (value) => String(value ?? '').trim().toLowerCase() === email
  return same(recipientEmail) || same(userEmail) ? null : scheduling
}

export function buildSmsUrl(phone, body) {
  const recipient = normalizeSmsPhone(phone)
  if (!recipient) return ''

  return `sms:${recipient}?body=${encodeURIComponent(body)}`
}

// Emails and SMS write the event name in full; the Calendar keeps its short labels.
const contactEventLabels = {
  EXT: 'Exterior Frames',
  DM: 'Doors & Molding Drop',
  HW: 'Hardware',
}

// The events that hang from a stage go by their own name. EXT and DM each have an install
// only, so that one says which, without "Drop".
const contactVariantLabels = {
  'install-only': {
    EXT: 'Exterior Frames Install Only',
    DM: 'Doors & Molding Install Only',
  },
  'baseboard-install': { DM: 'Baseboard Install' },
  'lock-up': { HW: 'Lock Up' },
  weatherstripping: { HW: 'Weatherstripping' },
}

export function getContactEventLabel({ activityType, variant }) {
  return contactVariantLabels[variant]?.[activityType]
    ?? contactEventLabels[activityType]
    ?? activityTypeMap[activityType]?.label
    ?? ''
}

// The Lots of the event that was opened: in a split, only those of its division
// (phaseLotNumbers has the Lots of the whole activity).
function getContactLotsLabel({ lotStart, lotEnd, lotNumbers }) {
  return lotNumbers?.length ? getLotsLabel(lotStart, lotEnd, lotNumbers) : ''
}

// The ready-made messages of the contact dialog. Blank keeps the greeting and the event context only.
export const contactMessageTemplates = [
  { value: 'blank', label: 'Blank' },
  { value: 'reminder', label: 'Friendly reminder' },
  { value: 'final', label: 'Final confirmation' },
]

// How the ready-made messages name the work, in a sentence ("the exterior frame delivery").
const contactWorkLabels = {
  EXT: 'exterior frame delivery',
  DM: 'doors & molding drop',
  HW: 'hardware delivery',
  SHUTTER: 'shutter delivery',
}

const contactVariantWorkLabels = {
  'install-only': {
    EXT: 'exterior frames install',
    DM: 'doors & molding install',
  },
  'baseboard-install': { DM: 'baseboard install' },
  'lock-up': { HW: 'lock up' },
  weatherstripping: { HW: 'weatherstripping' },
}

export function getContactWorkLabel({ activityType, variant }) {
  return contactVariantWorkLabels[variant]?.[activityType]
    ?? contactWorkLabels[activityType]
    ?? getContactEventLabel({ activityType, variant }).toLowerCase()
}

// "2026-12-03" → "12/3", the way the builders write it.
export function formatContactDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(String(value ?? ''))
  return match ? `${Number(match[2])}/${Number(match[3])}` : ''
}

// "Phase 15, Building 3 (Lots 106–107)": the Phase and Building, with the Lots of the event that was opened.
function getContactScope(eventProps) {
  const place = [eventProps.phase, eventProps.building].filter(Boolean).join(', ')
  const lots = getContactLotsLabel(eventProps)
  if (place && lots) return `${place} (${lots})`
  return place || lots || `Job #${eventProps.jobCode}`
}

/**
 * The subject and body of a ready-made message (Friendly reminder, Final confirmation) for the event
 * that was opened, on its date. Returns null for Blank.
 */
export function createTemplateContactMessage(template, eventProps, eventDate, contactName = '') {
  const greeting = contactGreeting(contactName)
  const scope = getContactScope(eventProps)
  const work = getContactWorkLabel(eventProps)
  const date = formatContactDate(eventDate)
  const onDate = date ? ` for ${date}` : ''
  const scheduledOn = date ? ` scheduled for ${date}` : ''
  const subjectDate = date ? ` – ${date}` : ''
  const subjectScope = [eventProps.community, scope].filter(Boolean).join(' ')

  if (template === 'reminder') {
    return {
      subject: `Friendly reminder: ${subjectScope} ${work}${subjectDate}`,
      body: `${greeting}\n\nThis is a friendly reminder to confirm that the ${work} for ${scope} is still on schedule${onDate}. If a new date is needed, please provide an updated schedule.\n`,
    }
  }
  if (template === 'final') {
    return {
      subject: `Final confirmation: ${subjectScope} ${work}${subjectDate}`,
      body: `${greeting}\n\nThis is our final confirmation for the ${scope} ${work}${scheduledOn}. Please confirm if we are good to proceed as scheduled.\n`,
    }
  }
  return null
}

export function createEventContactSubject(eventProps, eventLabel) {
  return `Valtrim Job #${eventProps.jobCode} · ${eventLabel}`
}

function contactGreeting(contactName) {
  const greetingName = String(contactName ?? '').trim().split(/\s+/)[0]
  return greetingName ? `Hello ${greetingName},` : 'Hello,'
}

export function createEventContactMessage(eventProps, eventLabel, contactName) {
  const greeting = contactGreeting(contactName)
  const context = [
    `Job #${eventProps.jobCode}`,
    eventProps.community,
    eventProps.phase,
    eventProps.building,
    getContactLotsLabel(eventProps),
    `${eventLabel} event`,
  ].filter(Boolean).join(' · ')

  return `${greeting}\n\nRegarding ${context}:\n\n`
}
