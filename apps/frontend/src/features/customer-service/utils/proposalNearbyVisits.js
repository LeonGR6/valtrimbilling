// Nearby visits for the request being planned: the scheduled visits it could share a
// day with and the open requests near it, nearest first in straight-line miles. It
// only reads the loaded requests; nothing calls Google and nothing is saved.
import { hasCoordinates, maxNearbyDrivingCandidates, nearbyCandidates, proximityBand } from './customerServiceProximity.js'
import { isCustomerServiceBusinessDay, parseServiceDate } from './customerServiceScheduling.js'
import { effectiveRequestWorkflowStage } from './requestInbox.js'
import { getCustomerServiceClock } from './dates.js'
import { proposalSuggestionSearchBusinessDays } from './proposalDraft.js'

export const proximityBandLabels = { GREEN: 'Near', YELLOW: 'Medium', ORANGE: 'Far', RED: 'Very far' }

// Within the last band in a straight line: the only candidates whose driving miles
// are worth asking Google for (driving is never shorter than the straight line).
export function isWithinNearbyRange(candidate, bands) {
  return candidate.miles !== null && (!bands || candidate.miles <= bands.distanceOrangeMaxMiles)
}

// Request ids sent for driving miles: the nearest candidates within range, each request
// once (the two held days of a proposal are the same place).
export function nearbyIdsToMeasure(candidates = [], bands) {
  const ids = candidates.filter((candidate) => isWithinNearbyRange(candidate, bands))
    .map((candidate) => Number(candidate.requestId))
  return [...new Set(ids)].slice(0, maxNearbyDrivingCandidates)
}

// Chip text and band. Driving miles from Google give the band, shown with the driving
// minutes without traffic when known ("23 min · 11.5 mi · Far", block R5): the planner
// works in minutes. Beyond the last band in a straight line is "Very far" without asking
// Google; otherwise the straight-line miles show with "≈" and no band.
export function nearbyVisitDistance(candidate, driving, bands) {
  if (candidate.miles === null) return { text: 'No coordinates', band: null }
  const straight = `≈ ${candidate.miles.toFixed(1)} mi`
  if (!isWithinNearbyRange(candidate, bands)) return { text: `${proximityBandLabels.RED} · ${straight}`, band: 'RED' }
  if (Number.isFinite(driving?.drivingMiles) && proximityBandLabels[driving.band]) {
    const minutes = Number.isInteger(driving.drivingMinutes) ? `${driving.drivingMinutes} min · ` : ''
    return { text: `${minutes}${driving.drivingMiles.toFixed(1)} mi · ${proximityBandLabels[driving.band]}`, band: driving.band }
  }
  return { text: straight, band: null }
}

// One row per community (per request when it has none), in the order of its nearest
// candidate, so one development does not fill the list. Ex.: CS-2496, CS-3403, CS-3402 and
// CS-2022, all in Echo Highlands at ≈ 63.2 mi, become one row that opens to the four.
export function groupNearbyCandidates(candidates = []) {
  const groups = new Map()
  for (const candidate of candidates) {
    const community = candidate.community?.trim() ?? ''
    const key = community ? `community:${community.toLowerCase()}` : `request:${candidate.requestId}`
    if (!groups.has(key)) groups.set(key, { key, title: community || candidate.requestNumber, candidates: [] })
    groups.get(key).candidates.push(candidate)
  }
  return [...groups.values()]
}

// What a community row holds, e.g. "2 scheduled visits · 1 held day · 1 open request".
export function nearbyGroupSummary(candidates = []) {
  const count = (matches) => candidates.filter(matches).length
  return [
    [count((candidate) => candidate.kind === 'VISIT' && !candidate.awaitingCustomer), 'scheduled visit'],
    [count((candidate) => candidate.kind === 'VISIT' && candidate.awaitingCustomer), 'held day'],
    [count((candidate) => candidate.kind === 'OPEN_REQUEST'), 'open request'],
  ].filter(([total]) => total > 0)
    .map(([total, label]) => `${total} ${label}${total === 1 ? '' : 's'}`)
    .join(' · ')
}

// Sections of the Nearby visits list, in this order. The ones that help group a visit
// start open; Very far and No coordinates start folded, so hundreds of far visits and
// requests are one line (decided 2 Dec 2026).
const nearbySectionOrder = [
  { band: 'GREEN', label: 'Near', defaultOpen: true },
  { band: 'YELLOW', label: 'Medium', defaultOpen: true },
  { band: 'ORANGE', label: 'Far', defaultOpen: true },
  { band: 'UNMEASURED', label: 'Straight-line miles', defaultOpen: true },
  { band: 'RED', label: 'Very far', defaultOpen: false },
  { band: 'NO_COORDINATES', label: 'No coordinates', defaultOpen: false },
]

// The section of a candidate: its driving band once Google measured it; until then (or
// when Google could not) its straight-line band. Without distance settings there are no
// bands, only straight-line miles.
export function nearbySectionBand(candidate, driving, bands) {
  if (candidate.miles === null) return 'NO_COORDINATES'
  const { band } = nearbyVisitDistance(candidate, driving, bands)
  if (band) return band
  return bands ? proximityBand(candidate.miles, bands) : 'UNMEASURED'
}

function nearbySectionRange(band, bands) {
  if (!bands) return ''
  const { distanceGreenMaxMiles: green, distanceYellowMaxMiles: yellow, distanceOrangeMaxMiles: orange } = bands
  return { GREEN: `up to ${green} mi`, YELLOW: `${green}–${yellow} mi`, ORANGE: `${yellow}–${orange} mi`, RED: `over ${orange} mi` }[band] ?? ''
}

// The non-empty sections, each with its candidates grouped by community.
export function nearbySections(candidates = [], drivingById = {}, bands = null) {
  const byBand = new Map()
  for (const candidate of candidates) {
    const band = nearbySectionBand(candidate, drivingById[candidate.requestId], bands)
    byBand.set(band, [...(byBand.get(band) ?? []), candidate])
  }
  return nearbySectionOrder.filter((section) => byBand.has(section.band)).map((section) => ({
    ...section,
    range: nearbySectionRange(section.band, bands),
    count: byBand.get(section.band).length,
    groups: groupNearbyCandidates(byBand.get(section.band)),
  }))
}

// Requests that still need a visit and have no scheduled appointment.
const openStages = ['NEEDS_REVIEW', 'READY_TO_PROPOSE', 'AWAITING_CUSTOMER', 'NEEDS_CONTACT']

// Last day a nearby visit can share: the due date while it is still ahead. A request
// already overdue looks as far as the time suggestions do (10 business days from today).
export function nearbyVisitsThrough(dueOn, today) {
  if (parseServiceDate(dueOn) && dueOn >= today) return { date: dueOn, byDueDate: true }
  let date = today
  let businessDays = 0
  for (const cursor = new Date(`${today}T12:00:00Z`); businessDays < proposalSuggestionSearchBusinessDays;
    cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    if (!isCustomerServiceBusinessDay(cursor.toISOString().slice(0, 10))) continue
    businessDays += 1
    date = cursor.toISOString().slice(0, 10)
  }
  return { date, byDueDate: false }
}

// A proposal waiting for the customer holds its offered days (block B, step B2). Each held
// day is a visit to group with, marked "Awaiting customer" (block B8; decided 9 Nov 2026): if
// that customer picks another day, a visit grouped with it still fits on its own, because
// its capacity was checked with the held day in the agenda.
export function getProposalNearbyVisits({ request, requests = [], technicians = [], now = new Date() }) {
  const today = getCustomerServiceClock(now).date
  const through = nearbyVisitsThrough(request.dueOn, today)
  if (!hasCoordinates(request)) return { hasCoordinates: false, through, candidates: [] }

  const place = (entry) => ({
    requestId: String(entry.id), requestNumber: entry.requestNumber, community: entry.community ?? '',
    latitude: entry.latitude, longitude: entry.longitude,
  })
  const scheduled = (entry) => entry.appointment?.state === 'SCHEDULED'
  const visits = requests
    .filter((entry) => scheduled(entry) && parseServiceDate(entry.customerWindow?.date))
    .map((entry) => ({
      ...place(entry),
      date: entry.customerWindow.date,
      start: entry.internalSlot?.start ?? entry.customerWindow.start,
      end: entry.internalSlot?.end ?? entry.customerWindow.end,
      technicianIds: (entry.technicianIds ?? []).map(String),
      technicianNames: (entry.assignedTechnicians ?? []).map((person) => person.name),
    }))
  const names = new Map(technicians.map((person) => [String(person.id), person.name]))
  const held = (entry) => Boolean(entry.proposalHolds?.length)
  const heldDays = requests.filter(held).flatMap((entry) => entry.proposalHolds
    .filter((hold) => parseServiceDate(hold.date))
    .map((hold) => ({
      ...place(entry),
      date: hold.date,
      start: hold.start,
      end: hold.end,
      technicianIds: hold.technicianIds.map(String),
      technicianNames: hold.technicianIds.map((id) => names.get(String(id)) ?? 'Unknown technician'),
      awaitingCustomer: true,
      optionNumber: hold.optionNumber,
      pickedByCustomer: hold.pickedByCustomer,
    })))
  const openRequests = requests
    .filter((entry) => !scheduled(entry) && !held(entry) && openStages.includes(effectiveRequestWorkflowStage(entry)))
    .map((entry) => ({ ...place(entry), stage: effectiveRequestWorkflowStage(entry), dueOn: entry.dueOn ?? null }))

  return {
    hasCoordinates: true,
    through,
    candidates: nearbyCandidates({
      requestId: String(request.id), origin: request, visits: [...visits, ...heldDays], openRequests,
      fromDate: today, throughDate: through.date, unavailableDates: request.customerUnavailableDates ?? [],
    }),
  }
}
