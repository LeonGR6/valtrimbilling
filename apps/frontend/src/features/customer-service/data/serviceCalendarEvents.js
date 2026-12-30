import { normalizeServiceWorkTypes, serviceWorkTypeOptions } from './workTypes.js'
import { assignedPrototypeTechnicianIds, prototypeTechnicians } from './prototypeTechnicians.js'
import { customerServiceWindows } from '../utils/customerServiceScheduling.js'

export { serviceWorkTypeOptions } from './workTypes.js'

export function getServiceWorkTypeFilterOptions(events) {
  const options = new Map(serviceWorkTypeOptions.map((option) => [option.value, option]))
  for (const event of events) {
    for (const value of normalizeServiceWorkTypes(event.extendedProps?.workTypes)) {
      if (!options.has(value)) {
        options.set(value, {
          value,
          label: value === 'Woodwork' ? 'Woodwork (legacy)' : value,
        })
      }
    }
  }
  return [...options.values()]
}

// The Calendar's Technician filter: who has a visit or a held day, by name. The technician
// chosen stays an option when their last visit leaves the Calendar, so the filter never goes
// blank over an empty calendar (15 Dec 2026). roster: [{ id, name }]; selected: an id or 'all'.
export function getServiceTechnicianFilterOptions(events, roster = [], selected = 'all') {
  const names = new Map()
  for (const event of events) {
    const { technicianId, technician, assignedTechnicians } = event.extendedProps ?? {}
    for (const person of assignedTechnicians ?? [{ id: technicianId, name: technician }]) {
      if (person.id && person.name) names.set(String(person.id), person.name)
    }
  }
  if (selected !== 'all' && !names.has(String(selected))) {
    names.set(String(selected), roster.find((person) => String(person.id) === String(selected))?.name ?? 'Unknown technician')
  }
  return [...names].map(([value, label]) => ({ value, label }))
    .sort((left, right) => left.label.localeCompare(right.label))
}

export function filterServiceCalendarEvents(events, {
  technician = 'all',
  status = 'all',
  workType = 'all',
} = {}) {
  const selectedWorkTypes = normalizeServiceWorkTypes(workType)
  return events.filter((event) => {
    const props = event.extendedProps ?? {}
    const technicianMatches = technician === 'all'
      || (props.technicianIds ?? [props.technicianId]).some((id) => String(id) === String(technician))
    const statusMatches = status === 'all' || props.status === status
    const workTypeMatches = workType === 'all'
      || normalizeServiceWorkTypes(props.workTypes).some((type) => selectedWorkTypes.includes(type))
    return technicianMatches && statusMatches && workTypeMatches
  })
}

export const serviceAppointmentStatusOptions = [
  { value: 'SCHEDULED', label: 'Scheduled' },
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'AWAITING_CUSTOMER', label: 'Awaiting customer' },
  { value: 'WORKING', label: 'In progress' },
  { value: 'OVERDUE', label: 'Overdue' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'CANCELLED', label: 'Cancelled' },
]

export const serviceAppointmentStatusLabels = Object.fromEntries(
  serviceAppointmentStatusOptions.map(({ value, label }) => [value, label]),
)

// The Calendar's Status filter (finding H-16, 14 Dec 2026): only what a Calendar event can be, a
// confirmed visit, one under way, a completed one and a day held by a sent proposal. Scheduled,
// Overdue and Cancelled never matched one: a cancelled visit leaves the Calendar, and overdue is
// a flag of the request, not of its visit. They stay above as labels of the prototype events.
export const serviceCalendarStatusFilterOptions = ['CONFIRMED', 'AWAITING_CUSTOMER', 'WORKING', 'COMPLETED']
  .map((value) => ({ value, label: serviceAppointmentStatusLabels[value] }))

// Year was removed on 2 Dec 2026: its chips could not be read. Package 3 of the calendar
// review (Day as a route per technician) waits until after launch, to be decided with the
// technicians' route (D3).
export const serviceCalendarViewOptions = [
  { value: 'dayGridMonth', label: 'Month' },
  { value: 'timeGridWeek', label: 'Week' },
  { value: 'timeGridDay', label: 'Day' },
  { value: 'listWeek', label: 'List' },
]

// The same windows the server validates against.
export const serviceCustomerWindowOptions = customerServiceWindows

function timeToMinutes(value) {
  const match = String(value ?? '').match(/^(\d{2}):(\d{2})$/u)
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours > 23 || minutes > 59) return null
  return hours * 60 + minutes
}

function minutesToTime(value) {
  const hours = Math.floor(value / 60)
  const minutes = value % 60
  if (hours > 23) return null
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}

export function resolveServiceCustomerWindow(start, end) {
  const exactWindow = serviceCustomerWindowOptions.find((window) => (
    window.start === start && window.end === end
  ))
  if (exactWindow) return { ...exactWindow, derived: false }

  const startMinutes = timeToMinutes(start)
  if (startMinutes === null) return null
  const containingWindow = serviceCustomerWindowOptions.find((window) => {
    const windowStart = timeToMinutes(window.start)
    const windowEnd = timeToMinutes(window.end)
    return startMinutes >= windowStart && startMinutes < windowEnd
  })
  if (containingWindow) return { ...containingWindow, derived: true }

  const derivedEnd = minutesToTime(startMinutes + 120)
  if (!derivedEnd) return null
  return {
    start,
    end: derivedEnd,
    label: `${start}–${derivedEnd}`,
    exceptional: true,
    derived: true,
  }
}

export function getServiceCalendarEventDisplayMode(viewType) {
  if (viewType === 'listWeek') return 'list'
  if (viewType === 'dayGridMonth') return 'compact'
  return 'timed'
}

export function getServiceCalendarViewDescription(viewType) {
  if (viewType === 'dayGridMonth') {
    return 'Monthly grid · Select a day number to open its daily schedule'
  }
  if (viewType === 'listWeek') {
    return 'Weekly agenda · Visits are grouped by day'
  }
  if (viewType === 'timeGridDay') {
    return 'Daily route · Customer windows: 8–10, 10–12 and 12–2'
  }
  return 'Weekly schedule · Appointments are shown by their two-hour customer window'
}

// The Calendar opens in Week, the view used day to day (package 2 of the calendar review,
// 30 Nov 2026).
export const serviceCalendarInitialView = 'timeGridWeek'

// How many weeks (rows) the Month view shows between its first and last day, so the rows share
// the height of the calendar (30 Dec 2026). The days are rounded first: the clock change makes
// one of them 23 or 25 hours long.
export function countCalendarWeeks(start, end) {
  const days = Math.round((end - start) / 86_400_000)
  return Math.max(1, Math.ceil(days / 7))
}

const periodUnits = {
  dayGridMonth: 'month', timeGridWeek: 'week', listWeek: 'week', timeGridDay: 'day',
}

// The summary line above the calendar (package 2, 30 Nov 2026), from the events shown with
// the current filters whose day falls in [start, end) (YYYY-MM-DD). Held days count by
// request: a proposal that holds two days is one request awaiting the customer.
export function summarizeServicePeriod(events, { start, end }) {
  const shown = events.filter((event) => {
    const date = String(event.start ?? '').slice(0, 10)
    return event.extendedProps?.calendarType === 'CUSTOMER_SERVICE' && date >= start && date < end
  })
  const count = (status) => shown.filter((event) => event.extendedProps.status === status).length
  return {
    visits: shown.filter((event) => event.extendedProps.status !== 'AWAITING_CUSTOMER').length,
    working: count('WORKING'),
    completed: count('COMPLETED'),
    awaiting: new Set(shown.filter((event) => event.extendedProps.status === 'AWAITING_CUSTOMER')
      .map((event) => String(event.extendedProps.requestId))).size,
  }
}

// e.g. "This week: 4 visits · 1 completed · 1 awaiting customer". The period is "This week"
// (or month) or "Today" while it contains today; otherwise the calendar's own title.
export function servicePeriodSummaryText(summary, { viewType, title, start, end, today }) {
  const unit = periodUnits[viewType] ?? 'period'
  const current = today >= start && today < end
  const period = current ? (unit === 'day' ? 'Today' : `This ${unit}`) : title
  const parts = [`${summary.visits} ${summary.visits === 1 ? 'visit' : 'visits'}`]
  if (summary.working) parts.push(`${summary.working} in progress`)
  if (summary.completed) parts.push(`${summary.completed} completed`)
  if (summary.awaiting) parts.push(`${summary.awaiting} awaiting customer`)
  return `${period}: ${parts.join(' · ')}`
}

export function formatWorkTypes(workTypes = []) {
  const normalized = normalizeServiceWorkTypes(workTypes)
  return normalized.length ? normalized.join(' & ') : 'Work type pending'
}

export function getServiceEventTone(status) {
  if (status === 'COMPLETED') return 'completed'
  if (status === 'OVERDUE') return 'overdue'
  if (status === 'CANCELLED') return 'cancelled'
  // A day held by a sent proposal: tentative until the customer answers.
  if (status === 'AWAITING_CUSTOMER') return 'awaiting'
  // An in-progress visit is still a confirmed appointment; it shares that tone.
  if (status === 'CONFIRMED' || status === 'WORKING') return 'confirmed'
  return 'scheduled'
}

// The property's saved coordinates, or null when either one is missing.
function requestCoordinates(request) {
  const latitude = Number(request.latitude)
  const longitude = Number(request.longitude)
  return request.latitude != null && request.longitude != null && Number.isFinite(latitude) && Number.isFinite(longitude)
    ? { latitude, longitude }
    : null
}

function createPrototypeCalendarEvent(request) {
  const isCalendarVisit = ['CONFIRMED', 'WORKING', 'COMPLETED'].includes(request.workflowStage)
  const date = request.customerWindow?.date
  const customerWindow = resolveServiceCustomerWindow(
    request.customerWindow?.start,
    request.customerWindow?.end,
  )

  if (!isCalendarVisit || !date || !customerWindow) return null

  const workTypes = normalizeServiceWorkTypes(request.workType)
  const technicianIds = assignedPrototypeTechnicianIds(request)
  const technicianId = technicianIds[0] ?? null
  const assignedTechnicians = request.assignedTechnicians ?? technicianIds.map((id) => ({
    id, name: prototypeTechnicians.find((person) => person.id === id)?.name ?? request.technicianName ?? 'Unknown technician',
  }))

  return {
    id: `service-${request.id}`,
    title: `CS · ${formatWorkTypes(workTypes)}`,
    start: `${date}T${customerWindow.start}:00`,
    end: `${date}T${customerWindow.end}:00`,
    allDay: false,
    extendedProps: {
      calendarType: 'CUSTOMER_SERVICE',
      requestId: request.id,
      requestNumber: request.requestNumber,
      reportedOn: request.reportedAt ?? null,
      dueOn: request.dueOn ?? null,
      status: ['COMPLETED', 'WORKING'].includes(request.workflowStage) ? request.workflowStage : 'CONFIRMED',
      workTypes,
      technicianId,
      technicianIds,
      assignedTechnicians,
      technician: assignedTechnicians.map((person) => person.name).join(', '),
      homeowner: request.contactName,
      // The email Resend goes to, shown before sending (10 Dec 2026).
      customerEmail: request.contactEmail ?? '',
      customerPhone: request.contactPhone ?? '',
      community: request.community,
      lotNumber: request.lotNumber,
      address: request.address ?? '',
      coordinates: requestCoordinates(request),
      issue: request.issue,
      notes: request.customerAvailabilityNotes ?? '',
      customerWindow,
      internalSlot: request.internalSlot ?? null,
      // Present only for appointments saved in Supabase; enables cancelling.
      appointment: request.appointment ?? null,
    },
  }
}

// The visits of the requests (from their saved appointments) and the days held by sent
// proposals are added separately. Requests without a dated visit give no event.
export function createServiceCalendarEventsFromRequests(requests) {
  return requests.map(createPrototypeCalendarEvent).filter(Boolean)
}

// The Calendar event of one request's visit, so a visit picked in the Proposal Workspace day
// agenda opens the same detail as in Calendar. Null when the request has no dated visit.
export function serviceCalendarEventForRequest(requests, requestId) {
  const request = requests.find((entry) => String(entry.id) === String(requestId))
  return request ? createServiceCalendarEventsFromRequests([request])[0] ?? null : null
}

// The visit being planned, as the same detail Calendar shows, for the slot shown in the
// Proposal Workspace day agenda. It is not saved and reserves nothing (status PROPOSED).
// A day offered in a sent proposal uses status AWAITING_CUSTOMER: it is held until the
// customer answers. visit: { date, windowStart, start, end, technicianNames, and for a
// held day technicianIds, optionNumber and optionCount }
export function proposedServiceCalendarEvent(request, visit, status = 'PROPOSED') {
  const customerWindow = serviceCustomerWindowOptions.find((window) => window.start === visit?.windowStart)
  if (!request || !customerWindow || !visit.date) return null
  const workTypes = normalizeServiceWorkTypes(request.workType)
  const technicianIds = (visit.technicianIds ?? []).map(String)
  return {
    id: `${status === 'PROPOSED' ? 'proposed' : 'held'}-${request.id}-${visit.optionNumber ?? visit.date}`,
    title: `CS · ${formatWorkTypes(workTypes)}`,
    start: `${visit.date}T${customerWindow.start}:00`,
    end: `${visit.date}T${customerWindow.end}:00`,
    allDay: false,
    extendedProps: {
      calendarType: 'CUSTOMER_SERVICE',
      requestId: request.id,
      requestNumber: request.requestNumber,
      reportedOn: request.reportedAt ?? null,
      dueOn: request.dueOn ?? null,
      status,
      workTypes,
      technician: (visit.technicianNames ?? []).join(', '),
      technicianIds,
      assignedTechnicians: technicianIds.map((id, index) => ({ id, name: visit.technicianNames?.[index] ?? '' })),
      proposalOption: visit.optionNumber ?? null,
      proposalOptions: visit.optionCount ?? null,
      pickedByCustomer: Boolean(visit.pickedByCustomer),
      homeowner: request.contactName,
      // The email Resend goes to, shown before sending (10 Dec 2026).
      customerEmail: request.contactEmail ?? '',
      customerPhone: request.contactPhone ?? '',
      community: request.community,
      lotNumber: request.lotNumber,
      address: request.address ?? '',
      coordinates: requestCoordinates(request),
      issue: request.issue || request.description || '',
      notes: request.customerAvailabilityNotes ?? '',
      customerWindow: { ...customerWindow, derived: false },
      internalSlot: { start: visit.start, end: visit.end },
      appointment: null,
    },
  }
}

// The days a sent proposal holds, shown in Calendar as tentative so the coordinator sees
// that the day may be taken if the customer accepts (decided 24 Nov 2026). They come from
// service_proposal_holds, which lists only proposals still waiting: when the customer
// answers or the proposal closes, they leave Calendar. The other day a customer picked stays
// as "picked by the customer" until the coordinator approves or replaces it (2 Dec 2026).
// technicians: [{ id, name }], everyone on the roster: a day can be held for a technician who
// was deactivated after the proposal was sent, and it keeps their name (15 Dec 2026).
export function createHeldServiceCalendarEvents(requests, technicians = []) {
  const nameOf = (id) => technicians.find((person) => String(person.id) === String(id))?.name ?? 'Unknown technician'
  return requests.flatMap((request) => {
    const holds = request.proposalHolds ?? []
    return holds.map((hold) => proposedServiceCalendarEvent(request, {
      date: hold.date, windowStart: hold.windowStart, start: hold.start, end: hold.end,
      technicianIds: hold.technicianIds, technicianNames: (hold.technicianIds ?? []).map(nameOf),
      optionNumber: hold.optionNumber, optionCount: holds.length, pickedByCustomer: hold.pickedByCustomer,
    }, 'AWAITING_CUSTOMER')).filter(Boolean)
  })
}

function startOfWeek(referenceDate) {
  const date = new Date(referenceDate)
  date.setHours(12, 0, 0, 0)
  const day = date.getDay()
  const distanceToMonday = day === 0 ? -6 : 1 - day
  date.setDate(date.getDate() + distanceToMonday)
  return date
}

function addDays(date, days) {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

function toDateString(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function atTime(date, time) {
  return `${toDateString(date)}T${time}:00`
}

function createServiceEvent({
  id,
  requestId,
  requestNumber,
  day,
  start,
  end,
  status = 'SCHEDULED',
  workTypes,
  technicianId,
  technician,
  homeowner,
  community,
  lotNumber,
  address,
  issue,
  notes = '',
}) {
  const customerWindow = resolveServiceCustomerWindow(start, end)
  if (!customerWindow) return null
  const normalizedWorkTypes = normalizeServiceWorkTypes(workTypes)

  return {
    id,
    title: `CS · ${formatWorkTypes(normalizedWorkTypes)}`,
    start: atTime(day, customerWindow.start),
    end: atTime(day, customerWindow.end),
    allDay: false,
    extendedProps: {
      calendarType: 'CUSTOMER_SERVICE',
      requestId,
      requestNumber,
      status,
      workTypes: normalizedWorkTypes,
      technicianId,
      technician,
      homeowner,
      community,
      lotNumber,
      address,
      issue,
      notes,
      customerWindow,
      internalSlot: { start, end },
    },
  }
}

export function createInitialServiceCalendarEvents(referenceDate = new Date()) {
  const monday = startOfWeek(referenceDate)

  return [
    createServiceEvent({
      id: 'service-cs-1045',
      requestId: 1,
      requestNumber: 'CS-1045',
      day: addDays(monday, 0),
      start: '09:00',
      end: '10:00',
      status: 'SCHEDULED',
      workTypes: ['HW', 'WS'],
      technicianId: 3,
      technician: 'Mike Rodriguez',
      homeowner: 'Maria Lopez',
      community: 'Andara',
      lotNumber: '24',
      address: '123 Main Street, Murrieta, CA 92562',
      issue: 'Interior door rubbing and will not close',
      notes: 'Call the homeowner 15 minutes before arrival.',
    }),
    createServiceEvent({
      id: 'service-cs-1049',
      requestId: 5,
      requestNumber: 'CS-1049',
      day: addDays(monday, 1),
      start: '10:30',
      end: '12:00',
      status: 'CONFIRMED',
      workTypes: ['HW'],
      technicianId: 2,
      technician: 'Carlos Mendez',
      homeowner: 'Emily Davis',
      community: 'Willow',
      lotNumber: '5',
      address: '654 Cedar Drive, Murrieta, CA 92563',
      issue: 'Hinge damaged',
      notes: 'Replacement hinge is already in the service vehicle.',
    }),
    createServiceEvent({
      id: 'service-cs-1047',
      requestId: 3,
      requestNumber: 'CS-1047',
      day: addDays(monday, 2),
      start: '13:00',
      end: '14:00',
      status: 'SCHEDULED',
      workTypes: ['WS'],
      technicianId: 2,
      technician: 'Carlos Mendez',
      homeowner: 'Sarah Johnson',
      community: 'Astaire',
      lotNumber: '7',
      address: '789 Pine Street, Murrieta, CA 92563',
      issue: 'Missing closet pole',
    }),
    createServiceEvent({
      id: 'service-cs-1052',
      requestId: 8,
      requestNumber: 'CS-1052',
      day: addDays(monday, 3),
      start: '08:30',
      end: '10:00',
      status: 'OVERDUE',
      workTypes: ['HW', 'WS'],
      technicianId: 1,
      technician: 'Daniel Ruiz',
      homeowner: 'Peter Nguyen',
      community: 'Astaire',
      lotNumber: '14',
      address: '212 Willow Bend, Murrieta, CA 92563',
      issue: 'Pocket door off track',
    }),
    createServiceEvent({
      id: 'service-cs-1056',
      requestId: 12,
      requestNumber: 'CS-1056',
      day: addDays(monday, 4),
      start: '12:00',
      end: '14:00',
      status: 'SCHEDULED',
      workTypes: ['HW'],
      technicianId: 3,
      technician: 'Mike Rodriguez',
      homeowner: 'Luis Ortega',
      community: 'Cedar Grove',
      lotNumber: '11',
      address: '605 Amberwood Road, Temecula, CA 92592',
      issue: 'Weather strip on the garage entry door',
    }),
    createServiceEvent({
      id: 'service-cs-1055-completed',
      requestId: 11,
      requestNumber: 'CS-1055',
      day: addDays(monday, -5),
      start: '09:00',
      end: '10:00',
      status: 'COMPLETED',
      workTypes: ['HW'],
      technicianId: 4,
      technician: 'Anthony Clark',
      homeowner: 'Grace Patel',
      community: 'Stonebrook',
      lotNumber: '30',
      address: '17 Foxglove Street, Menifee, CA 92584',
      issue: 'Closet doors out of alignment',
      notes: 'Homeowner signed off on the completed adjustment.',
    }),
  ]
}

export function createServiceCalendarEvent({
  request,
  date,
  start,
  end,
  status,
  workTypes,
  technicianId,
  technician,
  notes,
}) {
  const customerWindow = resolveServiceCustomerWindow(start, end)
  if (!customerWindow) return null
  const normalizedWorkTypes = normalizeServiceWorkTypes(workTypes)

  return {
    id: `service-${Date.now()}`,
    title: `CS · ${formatWorkTypes(normalizedWorkTypes)}`,
    start: `${date}T${customerWindow.start}:00`,
    end: `${date}T${customerWindow.end}:00`,
    allDay: false,
    extendedProps: {
      calendarType: 'CUSTOMER_SERVICE',
      requestId: request.id,
      requestNumber: request.requestNumber,
      reportedOn: request.reportedAt ?? null,
      dueOn: request.dueOn ?? null,
      status,
      workTypes: normalizedWorkTypes,
      technicianId,
      technician,
      homeowner: request.contactName,
      // The email Resend goes to, shown before sending (10 Dec 2026).
      customerEmail: request.contactEmail ?? '',
      customerPhone: request.contactPhone ?? '',
      community: request.community,
      lotNumber: request.lotNumber,
      address: `${request.street}, ${request.city}, ${request.state} ${request.postalCode}`,
      issue: request.issue,
      notes,
      customerWindow,
      internalSlot: { start, end },
    },
  }
}
