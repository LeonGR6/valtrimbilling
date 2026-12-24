import { formatTime } from './dates.js'
import { travelLegKey } from './customerServiceScheduling.js'

// Calendar → Day view map (11 Dec 2026, plan B1): the visits of one day as numbered pins, one
// color per technician, with a line joining each technician's visits in order: by road when the
// leg has the route Google gave with its minutes (service_travel_estimates.route_polyline),
// else straight and dashed. The days
// a proposal holds for a customer who has not answered are left out: no one goes there yet.
// The map follows the Calendar's filters, so choosing one technician shows their route.

// Theme palette keys, one per technician of the day (by name), so a technician keeps their
// color on every day they share with the same people, and when the Calendar is filtered
// (15 Dec 2026). Red and purple stay for Overdue and Awaiting customer.
export const dayMapTechnicianColors = ['primary', 'answered', 'warning', 'success', 'info', 'atRisk']

// Google Maps takes about 11 stops in a link on a computer; the first 10 keep a margin.
export const googleMapsStopLimit = 10

const notOnTheRoad = ['AWAITING_CUSTOMER', 'PROPOSED']

// When the work starts (planned work), else the customer window.
const startOf = (event) => event.extendedProps?.internalSlot?.start ?? String(event.start ?? '').slice(11, 16)

// The visits of date (YYYY-MM-DD) among events (the Calendar's, already filtered). pins: the
// visits with a location, numbered 1, 2, 3… in the order of the day; missing: the ones without
// one (they keep their number); technicians: who works that day, with their color and number
// of visits; routes: for each technician with two or more pins, the segments between them in
// order ({ byRoad, path }). travelRoutes: saved encoded polylines by travel leg key. allEvents:
// the Calendar's events before its filters, which give each technician their color.
export function dayMapVisits(events, date, travelRoutes = {}, allEvents = events) {
  const visits = visitsOn(events, date)
    .sort((left, right) => startOf(left).localeCompare(startOf(right))
      || String(left.extendedProps.requestNumber ?? '').localeCompare(String(right.extendedProps.requestNumber ?? '')))

  const colorOf = new Map(techniciansOf(visitsOn(allEvents, date))
    .map((person, index) => [person.id, dayMapTechnicianColors[index % dayMapTechnicianColors.length]]))
  const technicians = techniciansOf(visits).map((person) => ({ ...person, color: colorOf.get(person.id) }))

  const all = visits.map((event, index) => {
    const props = event.extendedProps
    const technicianIds = (props.assignedTechnicians ?? []).map((person) => String(person?.id ?? '')).filter(Boolean)
    const window = props.customerWindow?.start && props.customerWindow?.end
      ? `${formatTime(props.customerWindow.start)}–${formatTime(props.customerWindow.end)}`
      : ''
    const technician = props.technician || 'No technician'
    return {
      id: event.id,
      number: index + 1,
      requestId: props.requestId ?? null,
      folio: props.requestNumber ?? '',
      technicianIds,
      technician,
      // A visit with no technician has no color of its own.
      color: colorOf.get(technicianIds[0]) ?? null,
      coordinates: props.coordinates ?? null,
      // e.g. "2 · CS-2022 · 8:00 AM–10:00 AM · Jorge M."
      title: [`${index + 1} · ${props.requestNumber ?? ''}`, window, technician].filter(Boolean).join(' · '),
    }
  })
  // Visits at the same point (the same house, or a community's point) share it: place tells
  // each one its position among them, so the map sets their pins side by side.
  const withLocation = all.filter((visit) => visit.coordinates)
  const atPoint = new Map()
  for (const visit of withLocation) {
    const key = pointKey(visit.coordinates)
    atPoint.set(key, [...(atPoint.get(key) ?? []), visit.id])
  }
  const pins = withLocation.map((visit) => {
    const shared = atPoint.get(pointKey(visit.coordinates))
    return { ...visit, place: { index: shared.indexOf(visit.id), count: shared.length } }
  })
  return {
    date,
    pins,
    missing: all.filter((visit) => !visit.coordinates),
    technicians: technicians.map((person) => ({
      ...person, visits: all.filter((visit) => visit.technicianIds.includes(person.id)).length,
    })),
    routes: technicians
      .map((person) => ({ ...person, segments: routeSegments(pins.filter((visit) => visit.technicianIds.includes(person.id)), travelRoutes) }))
      .filter((route) => route.segments.length),
  }
}

// The visits of date someone drives to, in no order.
function visitsOn(events, date) {
  return (events ?? []).filter((event) => event.extendedProps?.calendarType === 'CUSTOMER_SERVICE'
    && !notOnTheRoad.includes(event.extendedProps.status)
    && String(event.start ?? '').slice(0, 10) === date)
}

// Who works those visits: [{ id, name }] by name.
function techniciansOf(visits) {
  const names = new Map()
  for (const event of visits) {
    for (const person of event.extendedProps.assignedTechnicians ?? []) {
      if (person?.id) names.set(String(person.id), person.name || 'Technician')
    }
  }
  return [...names]
    .map(([id, name]) => ({ id, name }))
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
}

// Between two visits in a row at different points: Google's road route when saved, starting and
// ending at the pins, else a straight line. Visits at the same point need no line.
function routeSegments(stops, travelRoutes) {
  const segments = []
  for (let index = 1; index < stops.length; index += 1) {
    const from = stops[index - 1]
    const to = stops[index]
    if (pointKey(from.coordinates) === pointKey(to.coordinates)) continue
    const road = decodePolyline(travelRoutes?.[travelLegKey(from.requestId, to.requestId)])
    segments.push(road.length
      ? { byRoad: true, path: [from.coordinates, ...road, to.coordinates] }
      : { byRoad: false, path: [from.coordinates, to.coordinates] })
  }
  return segments
}

// Google's encoded polyline (precision 5) as points; [] when missing or malformed.
export function decodePolyline(encoded) {
  if (typeof encoded !== 'string' || !encoded) return []
  const points = []
  let index = 0
  let latitude = 0
  let longitude = 0
  const next = () => {
    let result = 0
    let shift = 0
    let byte
    do {
      if (index >= encoded.length) return null
      byte = encoded.charCodeAt(index++) - 63
      if (byte < 0 || byte > 63) return null
      result |= (byte & 0x1f) << shift
      shift += 5
    } while (byte >= 0x20)
    return result & 1 ? ~(result >> 1) : result >> 1
  }
  while (index < encoded.length) {
    const deltaLatitude = next()
    const deltaLongitude = next()
    if (deltaLatitude === null || deltaLongitude === null) return []
    latitude += deltaLatitude
    longitude += deltaLongitude
    points.push({ latitude: latitude / 1e5, longitude: longitude / 1e5 })
  }
  return points
}

// About a meter: two visits closer than that are at the same point.
const pointKey = ({ latitude, longitude }) => `${latitude.toFixed(5)},${longitude.toFixed(5)}`
const point = (stop) => `${stop.coordinates.latitude},${stop.coordinates.longitude}`

// The places Google Maps gets: each point once, in the order of its first visit.
export function dayMapStops(pins) {
  const seen = new Set()
  return (pins ?? []).filter((pin) => {
    const key = pointKey(pin.coordinates)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// Google Maps with the day's places as stops in order (plan A, inside B1); a single place opens
// as a place. Only the first googleMapsStopLimit go.
export function googleMapsDayUrl(pins) {
  const places = dayMapStops(pins)
  if (!places.length) return ''
  if (places.length === 1) return `https://www.google.com/maps/search/?${new URLSearchParams({ api: '1', query: point(places[0]) })}`
  const stops = places.slice(0, googleMapsStopLimit)
  const params = { api: '1', origin: point(stops[0]), destination: point(stops[stops.length - 1]), travelmode: 'driving' }
  if (stops.length > 2) params.waypoints = stops.slice(1, -1).map(point).join('|')
  return `https://www.google.com/maps/dir/?${new URLSearchParams(params)}`
}

// "Open Jorge M.'s route in Google Maps" when one technician is shown, else the whole day.
export function googleMapsDayLabel(day) {
  return day.technicians.length === 1
    ? `Open ${day.technicians[0].name}'s route in Google Maps`
    : 'Open day in Google Maps'
}

// "CS-3572 has no location and is not on the map." / "CS-3572 and CS-4482 have no location…"
export function missingLocationText(missing) {
  if (!missing?.length) return ''
  const folios = missing.map((visit) => visit.folio || 'A visit')
  const list = folios.length === 1 ? folios[0] : `${folios.slice(0, -1).join(', ')} and ${folios[folios.length - 1]}`
  return folios.length === 1
    ? `${list} has no location and is not on the map.`
    : `${list} have no location and are not on the map.`
}
