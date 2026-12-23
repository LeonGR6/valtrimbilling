// Planner helpers for travel minutes calculated with Google Routes API by the
// customer-service-travel-estimates Edge Function. A value the coordinator typed is
// never replaced. A Google value is replaced only when the traffic setting changed or,
// with traffic, its departure moved to another 30-minute slot. A failure stays blank.
import { customerServiceTimeZone, travelLegKey } from './customerServiceScheduling.js'

const isRecordId = (id) => /^\d+$/u.test(String(id))
const DEPARTURE_SLOT_MS = 30 * 60 * 1000

const departureSlot = (instant) => (instant ? Math.floor(Date.parse(instant) / DEPARTURE_SLOT_MS) : null)

const californiaTime = new Intl.DateTimeFormat('en-US', {
  timeZone: customerServiceTimeZone,
  hour: 'numeric',
  minute: '2-digit',
})

export function formatDepartureTime(instant) {
  return californiaTime.format(new Date(instant))
}

// Traffic model the server uses for this leg: none when traffic is OFF or the
// departure is unknown or already past (Google only accepts future departures).
export function expectedTrafficModel(leg, trafficMode = 'OFF', now = new Date()) {
  if (trafficMode === 'OFF' || !leg.departureAt || Date.parse(leg.departureAt) <= now.getTime()) return null
  return trafficMode
}

// Why a Google value must be calculated again, mirroring the server rule:
// 'TRAFFIC_SETTING' when it was calculated with another traffic setting, and
// 'DEPARTURE' when, with traffic, the departure moved to another 30-minute slot.
export function travelLegStaleReason(leg, details, trafficMode = 'OFF', now = new Date()) {
  const expected = expectedTrafficModel(leg, trafficMode, now)
  if ((details?.trafficModel ?? null) !== expected) return 'TRAFFIC_SETTING'
  if (expected === null) return null
  return departureSlot(details.trafficDepartureAt) !== departureSlot(leg.departureAt) ? 'DEPARTURE' : null
}

// Legs the planner sends to Google Maps: empty legs between saved requests, and Google
// values that must be calculated again. Typed values are never sent.
export function travelLegsToEstimate(travelLegs = [], routesMinutes = {}, travelDetails = {}, trafficMode = 'OFF', now = new Date()) {
  return travelLegs
    .filter((leg) => isRecordId(leg.fromRequestId) && isRecordId(leg.toRequestId) && (
      leg.minutes === null
      || (routesMinutes[leg.key] === leg.minutes
        && travelLegStaleReason(leg, travelDetails[leg.key], trafficMode, now) !== null)
    ))
    .map((leg) => ({
      fromRequestId: Number(leg.fromRequestId),
      toRequestId: Number(leg.toRequestId),
      ...(leg.departureAt ? { departureAt: leg.departureAt } : {}),
    }))
}

// Google legs that must be calculated again before registering, because a registered
// appointment reserves time with these minutes. A typed value is never out of date. A
// leg Google could not refresh (its key in refreshFailedKeys) keeps its saved value and
// does not block, the same way the server keeps it.
export function outdatedTravelLegs({
  travelLegs = [], travelMinutes = {}, routesMinutes = {}, travelDetails = {}, trafficMode = 'OFF',
  refreshFailedKeys = [], now = new Date(),
}) {
  return travelLegs.filter((leg) => leg.minutes !== null
    && !refreshFailedKeys.includes(leg.key)
    && travelLegSource(leg.key, travelMinutes, routesMinutes) === 'ROUTES_API'
    && travelLegStaleReason(leg, travelDetails[leg.key], trafficMode, now) !== null)
}

// Fills blank legs and replaces Google values; a typed value always stays.
export function applyTravelEstimates(values, results = [], routesMinutes = {}) {
  const travelMinutes = { ...(values.travelMinutes ?? {}) }
  for (const result of results) {
    const key = travelLegKey(result.fromRequestId, result.toRequestId)
    if (!Number.isInteger(result.minutes)) continue
    const current = travelMinutes[key]
    if (current === undefined || routesMinutes[key] === current) travelMinutes[key] = result.minutes
  }
  return { ...values, travelMinutes }
}

// Minutes Google returned, by leg key, so the planner can label them until edited.
export function routesMinutesByLeg(results = []) {
  return Object.fromEntries(results
    .filter((result) => result.source === 'ROUTES_API' && Number.isInteger(result.minutes))
    .map((result) => [travelLegKey(result.fromRequestId, result.toRequestId), result.minutes]))
}

// Traffic details returned with Google values, by leg key.
export function travelDetailsByLeg(results = []) {
  return Object.fromEntries(results
    .filter((result) => result.source === 'ROUTES_API' && Number.isInteger(result.minutes))
    .map((result) => [travelLegKey(result.fromRequestId, result.toRequestId), {
      staticMinutes: result.staticMinutes ?? null,
      trafficModel: result.trafficModel ?? null,
      trafficDepartureAt: result.trafficDepartureAt ?? null,
    }]))
}

// Adds one calculation to the Google values already shown. Each calculation sends only
// the legs that need it, so the minutes and traffic details of the other legs stay.
export function mergeTravelEstimateResults(current = {}, results = []) {
  return {
    routes: { ...current.routes, ...routesMinutesByLeg(results) },
    details: { ...current.details, ...travelDetailsByLeg(results) },
  }
}

// The travel calculated on this screen, before the schedule is read again: its minutes, which of
// them Google gave, their traffic details, and what was saved for each leg until then
// (savedBefore, null when nothing was).
export const noCalculatedTravel = { minutes: {}, routes: {}, details: {}, savedBefore: {} }

export function addCalculatedTravel(current, results = [], savedMinutes = {}) {
  const answered = results.filter((result) => Number.isInteger(result.minutes))
    .map((result) => [travelLegKey(result.fromRequestId, result.toRequestId), result.minutes])
  return {
    ...current,
    ...mergeTravelEstimateResults(current, results),
    minutes: { ...current.minutes, ...Object.fromEntries(answered) },
    savedBefore: { ...current.savedBefore, ...Object.fromEntries(answered.map(([key]) => [key, savedMinutes[key] ?? null])) },
  }
}

// False once other minutes were saved for the leg after it was calculated here (another
// coordinator, or the day-before traffic check): the saved ones are newer.
export function isLatestCalculation(calculated, key, savedMinutes = {}) {
  return savedMinutes[key] === undefined || savedMinutes[key] === calculated.savedBefore?.[key]
}

// The travel a plan uses: what is saved, what was calculated here since and what the coordinator
// typed (null: left blank on purpose). known is the same without what was typed. The saved
// minutes are read every time, so one that Google calculated again never stays behind as an old
// number that looks typed (finding 7, 22 Dec 2026). saved: { minutes, routes, details }.
export function currentTravel({ saved, calculated = noCalculatedTravel, typedMinutes = {} }) {
  const latest = (entries) => Object.fromEntries(Object.entries(entries ?? {})
    .filter(([key]) => isLatestCalculation(calculated, key, saved.minutes)))
  const known = { ...saved.minutes, ...latest(calculated.minutes) }
  return {
    known,
    minutes: Object.fromEntries(Object.entries({ ...known, ...typedMinutes }).filter(([, minutes]) => minutes !== null)),
    routes: { ...saved.routes, ...latest(calculated.routes) },
    details: { ...saved.details, ...latest(calculated.details) },
  }
}

// Warnings to show: legs Google could not fill, and moved legs Google could not
// refresh (the server keeps their saved minutes and returns them as STORED).
export function travelEstimateMessages(results = []) {
  return results
    .filter((result) => result.message && (result.minutes === null || result.status === 'STORED'))
    .map((result) => result.message)
}

// 'ROUTES_API' while the field still holds the Google value, 'MANUAL' once typed.
export function travelLegSource(key, travelMinutes = {}, routesMinutes = {}) {
  const minutes = travelMinutes[key]
  if (minutes === undefined || minutes === null) return null
  return routesMinutes[key] === minutes ? 'ROUTES_API' : 'MANUAL'
}

// Text under a leg. Shows the traffic time and the minutes without traffic when the
// Google value used traffic.
export function travelLegHelperText({ leg, source, details, trafficMode = 'OFF', now = new Date() }) {
  const names = leg.technicianNames.join(', ')
  if (leg.minutes === null) return `Missing: calculate it with Google Maps or type it · ${names}`
  if (source !== 'ROUTES_API') return `Manual estimate · ${names}`
  const staleReason = travelLegStaleReason(leg, details, trafficMode, now)
  if (staleReason === 'TRAFFIC_SETTING') return `Traffic setting changed: calculate again · ${names}`
  if (staleReason === 'DEPARTURE') return `Departure moved: calculate again · ${names}`
  if (details?.trafficModel && details.trafficDepartureAt && Number.isInteger(details.staticMinutes)) {
    return `Google Maps with traffic at ${formatDepartureTime(details.trafficDepartureAt)} · ${details.staticMinutes} min without traffic · ${names}`
  }
  return `Google Maps driving estimate · ${names}`
}

// The driving route a travel leg measures, in Google Maps (25 Nov 2026): from the earlier
// visit to the later one, by their saved coordinates. Null when either has none, or when
// both share one point (visits of the same Job): Google Maps has no route to show there.
export function travelLegDirectionsUrl(leg, requests = []) {
  const point = (id) => {
    const entry = requests.find((request) => String(request.id) === String(id))
    return Number.isFinite(entry?.latitude) && Number.isFinite(entry?.longitude) ? `${entry.latitude},${entry.longitude}` : null
  }
  const origin = point(leg.fromRequestId)
  const destination = point(leg.toRequestId)
  if (!origin || !destination || origin === destination) return null
  return `https://www.google.com/maps/dir/?${new URLSearchParams({ api: '1', origin, destination, travelmode: 'driving' })}`
}
