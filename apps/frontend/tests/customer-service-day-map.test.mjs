import test from 'node:test'
import assert from 'node:assert/strict'
import {
  dayMapVisits,
  decodePolyline,
  googleMapsDayLabel,
  googleMapsDayUrl,
  googleMapsStopLimit,
  missingLocationText,
} from '../src/features/customer-service/utils/dayMap.js'
import { travelEstimateRoutes } from '../src/features/customer-service/utils/appointmentRecords.js'

const jorge = { id: '7', name: 'Jorge M.' }
const luis = { id: '9', name: 'Luis R.' }

function visit(id, folio, { date = '2026-12-11', start = '08:00', end = '10:00', slot, status = 'CONFIRMED', people = [jorge], coordinates = { latitude: 33.68, longitude: -117.33 } } = {}) {
  return {
    id: `service-${id}`,
    start: `${date}T${start}:00`,
    end: `${date}T${end}:00`,
    extendedProps: {
      calendarType: 'CUSTOMER_SERVICE',
      requestId: id,
      requestNumber: folio,
      status,
      assignedTechnicians: people,
      technician: people.map((person) => person.name).join(', '),
      coordinates,
      customerWindow: { start, end },
      internalSlot: slot ?? null,
    },
  }
}

test('the day map numbers the visits of the day in order of work and leaves out held days and other days', () => {
  const day = dayMapVisits([
    visit(2, 'CS-3403', { start: '10:00', end: '12:00', coordinates: { latitude: 33.7, longitude: -117.2 } }),
    visit(1, 'CS-2022', { start: '08:00', end: '10:00', slot: { start: '08:30', end: '09:00' } }),
    visit(3, 'CS-4482', { start: '08:00', end: '10:00', slot: { start: '09:15', end: '10:00' }, people: [luis] }),
    visit(4, 'CS-2496', { status: 'AWAITING_CUSTOMER' }),
    visit(5, 'CS-1000', { date: '2026-12-10' }),
    { id: 'holiday-2026-12-11', start: '2026-12-11', extendedProps: { calendarType: 'HOLIDAY' } },
  ], '2026-12-11')

  // CS-2022 works from 8:30, CS-4482 from 9:15 and CS-3403 has only its window, from 10:00.
  assert.deepEqual(day.pins.map((pin) => [pin.number, pin.folio]), [[1, 'CS-2022'], [2, 'CS-4482'], [3, 'CS-3403']])
  assert.equal(day.pins[0].title, '1 · CS-2022 · 8:00 AM–10:00 AM · Jorge M.')
  assert.deepEqual(day.technicians, [
    { id: '7', name: 'Jorge M.', color: 'primary', visits: 2 },
    { id: '9', name: 'Luis R.', color: 'answered', visits: 1 },
  ])
  assert.deepEqual(day.pins.map((pin) => pin.color), ['primary', 'answered', 'primary'])
  assert.deepEqual(day.routes.map((route) => [route.name, route.segments.map((segment) => segment.byRoad)]), [['Jorge M.', [false]]])
  assert.deepEqual(day.missing, [])
})

test('a technician keeps their color when the Calendar is filtered', () => {
  const all = [
    visit(1, 'CS-2022'),
    visit(2, 'CS-4482', { start: '10:00', end: '12:00', people: [luis] }),
    visit(3, 'CS-1000', { date: '2026-12-10', people: [{ id: '1', name: 'Ana A.' }] }),
  ]
  const onlyLuis = dayMapVisits([all[1]], '2026-12-11', {}, all)
  assert.deepEqual(onlyLuis.technicians, [{ id: '9', name: 'Luis R.', color: 'answered', visits: 1 }])
  assert.deepEqual(onlyLuis.pins.map((pin) => [pin.number, pin.color]), [[1, 'answered']])
  assert.equal(dayMapVisits(all, '2026-12-11').pins[1].color, 'answered')
})

test('a visit without a location keeps its number and is listed apart', () => {
  const day = dayMapVisits([
    visit(1, 'CS-2022'),
    visit(2, 'CS-3572', { start: '10:00', end: '12:00', coordinates: null }),
  ], '2026-12-11')

  assert.deepEqual(day.pins.map((pin) => pin.number), [1])
  assert.deepEqual(day.missing.map((entry) => [entry.number, entry.folio]), [[2, 'CS-3572']])
  assert.equal(day.technicians[0].visits, 2)
  assert.deepEqual(day.routes, [])
  assert.equal(missingLocationText(day.missing), 'CS-3572 has no location and is not on the map.')
  assert.equal(
    missingLocationText([{ folio: 'CS-1' }, { folio: 'CS-2' }, { folio: 'CS-3' }]),
    'CS-1, CS-2 and CS-3 have no location and are not on the map.',
  )
  assert.equal(missingLocationText([]), '')
})

test('a visit with no technician has no color', () => {
  const day = dayMapVisits([visit(1, 'CS-2022', { people: [] })], '2026-12-11')
  assert.equal(day.pins[0].color, null)
  assert.equal(day.pins[0].technician, 'No technician')
  assert.deepEqual(day.technicians, [])
})

test('visits at the same point keep their own pins, side by side, and are one stop in Google Maps', () => {
  const echo = { latitude: 33.66023, longitude: -117.38831 }
  const day = dayMapVisits([
    visit(1, 'CS-3403', { slot: { start: '08:00', end: '08:20' }, coordinates: echo }),
    visit(2, 'CS-2022', { slot: { start: '08:30', end: '09:00' }, coordinates: { ...echo } }),
    visit(3, 'CS-3049', { start: '10:00', end: '12:00', coordinates: { latitude: 33.6553011, longitude: -117.2438015 } }),
  ], '2026-12-11')

  assert.deepEqual(day.pins.map((pin) => [pin.folio, pin.place]), [
    ['CS-3403', { index: 0, count: 2 }],
    ['CS-2022', { index: 1, count: 2 }],
    ['CS-3049', { index: 0, count: 1 }],
  ])
  const url = new URL(googleMapsDayUrl(day.pins))
  assert.equal(url.searchParams.get('origin'), '33.66023,-117.38831')
  assert.equal(url.searchParams.get('destination'), '33.6553011,-117.2438015')
  assert.equal(url.searchParams.get('waypoints'), null)
  assert.match(googleMapsDayUrl(day.pins.slice(0, 2)), /\/maps\/search\/\?api=1&query=33\.66023%2C-117\.38831$/)
})

test('Google Maps opens one visit as a place and several as stops in order', () => {
  const at = (latitude, longitude) => ({ coordinates: { latitude, longitude } })
  assert.equal(googleMapsDayUrl([]), '')
  assert.equal(
    googleMapsDayUrl([at(33.68, -117.33)]),
    'https://www.google.com/maps/search/?api=1&query=33.68%2C-117.33',
  )
  const url = new URL(googleMapsDayUrl([at(1, 1), at(2, 2), at(3, 3), at(4, 4)]))
  assert.equal(url.pathname, '/maps/dir/')
  assert.equal(url.searchParams.get('origin'), '1,1')
  assert.equal(url.searchParams.get('waypoints'), '2,2|3,3')
  assert.equal(url.searchParams.get('destination'), '4,4')
  assert.equal(url.searchParams.get('travelmode'), 'driving')

  const many = Array.from({ length: googleMapsStopLimit + 3 }, (_, index) => at(index, index))
  const capped = new URL(googleMapsDayUrl(many))
  assert.equal(capped.searchParams.get('destination'), `${googleMapsStopLimit - 1},${googleMapsStopLimit - 1}`)
  assert.equal(capped.searchParams.get('waypoints').split('|').length, googleMapsStopLimit - 2)
})

test('the Google Maps button names the route when one technician is shown', () => {
  assert.equal(googleMapsDayLabel({ technicians: [jorge] }), "Open Jorge M.'s route in Google Maps")
  assert.equal(googleMapsDayLabel({ technicians: [jorge, luis] }), 'Open day in Google Maps')
  assert.equal(googleMapsDayLabel({ technicians: [] }), 'Open day in Google Maps')
})

test('a leg with the route Google gave is drawn by road from pin to pin; one without it, straight', () => {
  const day = dayMapVisits([
    visit(1, 'CS-2022', { coordinates: { latitude: 38.4, longitude: -120.1 } }),
    visit(2, 'CS-3049', { start: '10:00', end: '12:00', coordinates: { latitude: 40.8, longitude: -121 } }),
    visit(3, 'CS-3403', { start: '12:00', end: '14:00', coordinates: { latitude: 41, longitude: -121.5 } }),
  ], '2026-12-11', { '1>2': '_p~iF~ps|U_ulLnnqC', '3>2': '_p~iF~ps|U' })

  const [road, straight] = day.routes[0].segments
  assert.equal(road.byRoad, true)
  assert.deepEqual(road.path, [
    { latitude: 38.4, longitude: -120.1 },
    { latitude: 38.5, longitude: -120.2 },
    { latitude: 40.7, longitude: -120.95 },
    { latitude: 40.8, longitude: -121 },
  ])
  // 2 → 3 has no saved route (3 → 2 is the other way).
  assert.deepEqual(straight, { byRoad: false, path: [{ latitude: 40.8, longitude: -121 }, { latitude: 41, longitude: -121.5 }] })
})

test('visits at the same point need no line between them', () => {
  const echo = { latitude: 33.66023, longitude: -117.38831 }
  const day = dayMapVisits([visit(1, 'CS-3403', { coordinates: echo }), visit(2, 'CS-2022', { start: '10:00', end: '12:00', coordinates: { ...echo } })], '2026-12-11')
  assert.deepEqual(day.routes, [])
})

test("Google's encoded polyline is read as points, and a broken one as none", () => {
  assert.deepEqual(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@'), [
    { latitude: 38.5, longitude: -120.2 },
    { latitude: 40.7, longitude: -120.95 },
    { latitude: 43.252, longitude: -126.453 },
  ])
  assert.deepEqual(decodePolyline('_p~iF'), [])
  assert.deepEqual(decodePolyline(''), [])
  assert.deepEqual(decodePolyline(null), [])
})

test('the saved legs give the map their road routes by leg key', () => {
  assert.deepEqual(travelEstimateRoutes([
    { from_request_id: 1, to_request_id: 2, minutes: 15, source: 'ROUTES_API', route_polyline: '_p~iF~ps|U' },
    { from_request_id: 2, to_request_id: 3, minutes: 0, source: 'MANUAL', route_polyline: null },
    { from_request_id: 3, to_request_id: 4, minutes: 20, source: 'MANUAL', route_polyline: '_ulLnnqC' },
  ]), { '1>2': '_p~iF~ps|U', '3>4': '_ulLnnqC' })
})
