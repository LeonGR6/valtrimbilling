// Pure helpers for the events of their own of an Extra / CO: the Lots of an approved one that are not
// charged with an EXT, DM or HW event get a date (and a note) on the Production Calendar, and so do its
// lines without a Lot (the Sales Office, a Lot the Sequence Sheet does not have yet). What is read, what
// still needs one, what the screen says and how an event shows on the Calendar.
// Nothing here touches the network or React.

import { canWork } from '../../auth/authorization/roleAccess.js'
import { formatLotRanges } from './changeOrderRecord.js'

/** Who schedules them: the planning roles that own the Extra / CO, and Scheduling, who owns the Calendar. */
export const CHANGE_ORDER_EVENT_ROLES = ['ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING', 'CHANGE_ORDERS']

export const canScheduleChangeOrderEvents = (role) => canWork(role, CHANGE_ORDER_EVENT_ROLES)

/** Only an approved Extra / CO is scheduled (the database says the same). */
export const isSchedulable = (status) => status === 'APPROVED'

// How long the note can be (the database takes the same).
export const maxEventNoteLength = 500

/** A line of an event, as the overview gives it: a Lot, or a line without a Lot (`isPlace`, with its `location`). */
function toEventLot(lot) {
  return {
    lineId: lot.line_id,
    lotId: lot.lot_id ?? null,
    isPlace: lot.lot_id === null || lot.lot_id === undefined,
    phase: lot.phase_code ?? '',
    building: lot.building ?? '',
    lot: lot.lot_number ?? '',
    plan: lot.plan_code ?? '',
    location: lot.location ?? '',
    scope: lot.scope_of_work ?? '',
  }
}

/** How the lines without a Lot are called where they are listed next to the Lots. */
export const OTHER_LINES_LABEL = 'Other lines'

/** True for a line without a Lot, of an Extra / CO or of an event (it says where in `location`). */
export const isOtherLine = (line) => Boolean(line.isPlace) || (!line.lot && Boolean(line.location))

/** What a line is called: "Lot 12", or the place of a line without a Lot ("Sales Office"). */
export const lineLabel = (line) => (isOtherLine(line) ? line.location : `Lot ${line.lot}`)

/** A row of `change_order_event_overview`. */
export function toChangeOrderEvent(row) {
  return {
    id: row.id,
    changeOrderId: row.change_order_id,
    changeOrderNumber: row.change_order_number,
    poCoNumber: row.po_co_number ?? '',
    changeOrderStatus: row.change_order_status,
    jobId: row.job_id,
    jobCode: row.job_code ?? '',
    community: row.community ?? '',
    builderId: row.builder_id,
    builderName: row.builder_name ?? '',
    date: row.scheduled_date,
    note: row.note ?? '',
    confirmed: Boolean(row.is_confirmed),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lots: (row.lots ?? []).map(toEventLot),
  }
}

const placeOf = (lot) => [
  lot.phase && `Phase ${lot.phase}`,
  lot.building && `Building ${lot.building}`,
].filter(Boolean).join(', ')

/**
 * Lots by Phase / Building, in the order given: `[{ place: 'Phase 2, Building 1', lots: '1–3, 5', count }]`.
 * Works for the lines of an Extra / CO and for the Lots of an event alike (both have phase, building, lot).
 * The lines without a Lot come last as one group, `{ place: 'Other lines', lots: 'Sales Office, Lot 45',
 * count, other: true }`: its `lots` are the places as written, not Lot numbers.
 */
export function lotsByPlace(lots) {
  const places = new Map()
  const others = []
  for (const lot of lots) {
    if (isOtherLine(lot)) {
      others.push(lot.location)
      continue
    }
    const place = placeOf(lot)
    if (!places.has(place)) places.set(place, [])
    places.get(place).push(lot.lot)
  }
  const groups = [...places.entries()].map(([place, numbers]) => ({
    place,
    lots: formatLotRanges(numbers),
    count: numbers.length,
  }))
  if (others.length > 0) {
    groups.push({ place: OTHER_LINES_LABEL, lots: others.join(', '), count: others.length, other: true })
  }
  return groups
}

const lotWord = (text) => (/[,–]/.test(text) ? `Lots ${text}` : `Lot ${text}`)

/** What a group of `lotsByPlace` holds, in words: "Lots 1–3", or the places of the lines without a Lot. */
export const groupText = (group) => (group.other ? group.lots : lotWord(group.lots))

/**
 * "Phase 2, Building 1: Lots 1–3 · Phase 3: Lot 7", or just "Lots 1–3" when one place has them all. The
 * lines without a Lot are named by their place, last: "Lots 1–3 · Sales Office".
 */
export function describeEventLots(lots) {
  const places = lotsByPlace(lots)
  const lotPlaces = places.filter((item) => !item.other)
  const parts = lotPlaces.length === 1 && !lotPlaces[0].place
    ? [lotWord(lotPlaces[0].lots)]
    : lotPlaces.map((item) => [item.place, lotWord(item.lots)].filter(Boolean).join(': '))
  return [...parts, ...places.filter((item) => item.other).map((item) => item.lots)].join(' · ')
}

/**
 * The lines of an Extra / CO that still need an event of their own: not charged with an EXT, DM or HW
 * event and in no event yet, Lots and lines without a Lot alike (a Past Lot never needs one). `lines` as `toChangeOrderLine` reads them;
 * `events` as `toChangeOrderEvent`.
 */
export function linesNeedingEvent(lines, events) {
  const scheduled = new Set(events.flatMap((event) => event.lots.map((lot) => String(lot.lineId))))
  return lines.filter((line) => !line.billingEvent && !line.pastLot && !scheduled.has(String(line.id)))
}

/** Today as "2026-11-12" in the person's own day (the date input works in it). */
export function todayKey(now = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/**
 * What stops an event from being saved, as `{ field, message }`; empty when it can be saved. `values` are
 * `{ date, note, lineIds }`; `lineIds` is only checked when creating. A date that was already saved may stay
 * in the past (moving it is what cannot go before today).
 */
export function eventProblems(values, { creating = true, today = todayKey(), savedDate = '' } = {}) {
  const problems = []
  if (creating && (values.lineIds?.length ?? 0) === 0) {
    problems.push({ field: 'lines', message: 'Choose at least one Lot or line for the event.' })
  }
  if (!values.date) {
    problems.push({ field: 'date', message: 'Choose the date of the event.' })
  } else if (!/^\d{4}-\d{2}-\d{2}$/.test(values.date)) {
    problems.push({ field: 'date', message: 'Write the date as mm/dd/yyyy.' })
  } else if (values.date < today && values.date !== savedDate) {
    problems.push({ field: 'date', message: 'The date cannot be before today.' })
  }
  if ((values.note ?? '').trim().length > maxEventNoteLength) {
    problems.push({ field: 'note', message: `The note can have up to ${maxEventNoteLength} characters.` })
  }
  return problems
}

/** The arguments of `create_change_order_event`. */
export function toCreateEventRpc(changeOrderId, values) {
  return {
    p_change_order_id: Number(changeOrderId),
    p_scheduled_date: values.date,
    p_line_ids: values.lineIds.map(Number),
    p_note: values.note.trim() || null,
  }
}

/** How the lines still waiting are scheduled at once: one event with all of them, or one event for each. */
export const EVENT_MODES = { ONE: 'ONE', EACH: 'EACH' }

/**
 * What stops "one event for each line" from being saved, as `{ field, message }`; empty when it can be.
 * `values` are `{ lineIds, dates, note }`, `dates` being `{ [lineId]: 'YYYY-MM-DD' }`. A line left without a
 * date is not scheduled now (it keeps waiting), so only one date is needed. Fields: 'dates' (no line has a
 * date), `date:<lineId>` (that date cannot be used) and 'note'.
 */
export function eachLineProblems(values, { today = todayKey() } = {}) {
  const problems = []
  const dated = (values.lineIds ?? []).filter((id) => values.dates?.[id])
  if (dated.length === 0) {
    problems.push({ field: 'dates', message: 'Choose the date of at least one event.' })
  }
  for (const id of dated) {
    const date = values.dates[id]
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      problems.push({ field: `date:${id}`, message: 'Write the date as mm/dd/yyyy.' })
    } else if (date < today) {
      problems.push({ field: `date:${id}`, message: 'The date cannot be before today.' })
    }
  }
  if ((values.note ?? '').trim().length > maxEventNoteLength) {
    problems.push({ field: 'note', message: `The note can have up to ${maxEventNoteLength} characters.` })
  }
  return problems
}

/**
 * The arguments of `create_change_order_events` for "one event for each line": an event per line that has
 * a date, in the order of `lineIds`, all with the same note.
 */
export function toCreateEventsRpc(changeOrderId, values) {
  const note = (values.note ?? '').trim() || null
  return {
    p_change_order_id: Number(changeOrderId),
    p_events: values.lineIds
      .filter((id) => values.dates?.[id])
      .map((id) => ({ scheduled_date: values.dates[id], line_ids: [Number(id)], note })),
  }
}

/** Whether saving the dialog has to change the event's Confirmed too (a new event starts unconfirmed). */
export function confirmedChanged(event, confirmed) {
  return Boolean(confirmed) !== Boolean(event?.confirmed)
}

/** The arguments of `update_change_order_event`. */
export function toUpdateEventRpc(eventId, values) {
  return {
    p_event_id: Number(eventId),
    p_scheduled_date: values.date,
    p_note: values.note.trim() || null,
  }
}

/** A date as "Thu, Nov 26, 2026". */
export function formatEventDay(dateKey) {
  const date = new Date(`${dateKey}T00:00:00`)
  if (!dateKey || Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
}

// A "YYYY-MM-DD" as a count of days, so two of them subtract without time zones or summer time in the way.
const dayNumber = (dateKey) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey ?? ''))
  return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86400000 : null
}

/** How far the day of an event is from today: "Today", "Tomorrow", "In 13 days", "Yesterday", "3 days ago". */
export function eventDayDistance(dateKey, today = todayKey()) {
  const day = dayNumber(dateKey)
  const now = dayNumber(today)
  if (day === null || now === null) return ''
  const days = day - now
  if (days === 0) return 'Today'
  if (days === 1) return 'Tomorrow'
  if (days === -1) return 'Yesterday'
  return days > 1 ? `In ${days} days` : `${-days} days ago`
}

/** The date of an event as its leaf shows it: `{ month: 'DEC', day: '16', long: 'Wednesday, December 16, 2026' }`. */
export function eventDateParts(dateKey) {
  if (dayNumber(dateKey) === null) return null
  const date = new Date(`${dateKey}T00:00:00`)
  if (Number.isNaN(date.getTime())) return null
  return {
    month: date.toLocaleDateString('en-US', { month: 'short' }).toUpperCase(),
    day: String(date.getDate()),
    long: date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
  }
}

/** "3 Lots", "1 Lot · 2 other lines", "1 other line": what an event holds. */
export function describeEventCount(lots) {
  const others = lots.filter(isOtherLine).length
  const real = lots.length - others
  return [
    real > 0 && (real === 1 ? '1 Lot' : `${real} Lots`),
    others > 0 && (others === 1 ? '1 other line' : `${others} other lines`),
  ].filter(Boolean).join(' · ')
}

/**
 * What is done on an event, by Scope of Work, in the order its Lots come: `[{ scope, places, plans, count }]`.
 * `places` are the Lots of that Scope of Work by Phase / Building (`lotsByPlace`), `plans` their Plan types.
 * The Lots without a Scope of Work come last, as one group with `scope` ''.
 */
export function eventWorkByScope(lots) {
  const byScope = new Map()
  for (const lot of lots) {
    const scope = (lot.scope ?? '').trim()
    if (!byScope.has(scope)) byScope.set(scope, [])
    byScope.get(scope).push(lot)
  }
  const groups = [...byScope.entries()].map(([scope, items]) => ({
    scope,
    places: lotsByPlace(items),
    plans: [...new Set(items.filter((item) => !isOtherLine(item)).map((item) => item.plan).filter(Boolean))],
    count: items.length,
  }))
  return [...groups.filter((group) => group.scope), ...groups.filter((group) => !group.scope)]
}

/** What the screen says once an event is created. */
export function eventCreatedNotice(event) {
  return `CO event created for ${describeEventLots(event.lots)} on ${formatEventDay(event.date)}. It is on the Production Calendar.`
}

/** What the screen says once several events were created at once. */
export function eventsCreatedNotice(count) {
  return count === 1
    ? 'The CO event was created. It is on the Production Calendar.'
    : `${count} CO events were created. They are on the Production Calendar.`
}

// The approved Extras / COs still waiting for an event ---------------------------------------------------

/** A line of `change_order_unscheduled`, in the shape the lines of an Extra / CO and of an event have. */
function toWaitingLine(line) {
  return {
    id: line.line_id,
    lotId: line.lot_id ?? null,
    isPlace: line.lot_id === null || line.lot_id === undefined,
    phase: line.phase_code ?? '',
    building: line.building ?? '',
    lot: line.lot_number ?? '',
    plan: line.plan_code ?? '',
    location: line.location ?? '',
    scope: line.scope_of_work ?? '',
  }
}

/** A row of `change_order_unscheduled`: an approved Extra / CO with the lines that still wait for an event. */
export function toUnscheduledChangeOrder(row) {
  return {
    id: row.change_order_id,
    number: row.change_order_number,
    poCoNumber: row.po_co_number ?? '',
    approvedAt: row.approved_at ?? null,
    jobId: row.job_id,
    jobCode: row.job_code ?? '',
    community: row.community ?? '',
    builderId: row.builder_id,
    builderName: row.builder_name ?? '',
    lines: (row.lines ?? []).map(toWaitingLine),
  }
}

/**
 * The waiting Extras / COs by Job, Jobs by their code and each Job's Extras / COs oldest approval first:
 * `[{ jobId, jobCode, community, builderName, orders, lineCount }]`.
 */
export function groupUnscheduledByJob(orders) {
  const jobs = new Map()
  for (const order of orders) {
    const key = String(order.jobId)
    if (!jobs.has(key)) {
      jobs.set(key, {
        jobId: order.jobId,
        jobCode: order.jobCode,
        community: order.community,
        builderName: order.builderName,
        orders: [],
        lineCount: 0,
      })
    }
    const job = jobs.get(key)
    job.orders.push(order)
    job.lineCount += order.lines.length
  }
  return [...jobs.values()]
    .map((job) => ({
      ...job,
      orders: [...job.orders].sort((left, right) => (
        String(left.approvedAt ?? '').localeCompare(String(right.approvedAt ?? ''))
        || String(left.number).localeCompare(String(right.number), 'en', { numeric: true })
      )),
    }))
    .sort((left, right) => String(left.jobCode).localeCompare(String(right.jobCode), 'en', { numeric: true }))
}

/** The different Scopes of Work of some lines, in the order they come, each once. */
export function distinctScopes(lines) {
  const seen = new Set()
  const scopes = []
  for (const line of lines) {
    const scope = String(line.scope ?? '').replace(/\s+/g, ' ').trim()
    const key = scope.toLowerCase()
    if (!scope || seen.has(key)) continue
    seen.add(key)
    scopes.push(scope)
  }
  return scopes
}

/** "3 lots and 1 other line", "1 lot", "2 lines without a lot": what waits for an event. */
export function describeWaiting(lines) {
  const others = lines.filter(isOtherLine).length
  const lots = lines.length - others
  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`
  if (others === 0) return plural(lots, 'lot', 'lots')
  if (lots === 0) return plural(others, 'line without a lot', 'lines without a lot')
  return `${plural(lots, 'lot', 'lots')} and ${plural(others, 'other line', 'other lines')}`
}

/** The Calendar, opened at the event. */
export const calendarEventPath = (eventId) => `/calendar?coEvent=${encodeURIComponent(eventId)}`

/** Reads `coEvent=<id>` back, or null. */
export function parseCalendarEventParam(value) {
  return /^\d+$/.test(String(value ?? '')) ? Number(value) : null
}

/** The id an event has on the Calendar (the Production events have their own ids). */
export const calendarEventId = (eventId) => `change-order-event-${eventId}`

/**
 * An event as the Production Calendar draws it: an all-day event with `activityType` CHANGE_ORDER and the
 * same `extendedProps` the Calendar's filters and search read (Builder, Community, Job, Phase, Building,
 * Lots), plus what the Extra / CO event card shows. It cannot be dragged: its date changes from its card.
 * The lines without a Lot are in `lotsText` by their place, never among the Lot numbers.
 */
export function toCalendarEvent(event) {
  const realLots = event.lots.filter((lot) => !isOtherLine(lot))
  const places = lotsByPlace(realLots)
  const onePlace = places.length === 1 ? realLots[0] : null

  return {
    id: calendarEventId(event.id),
    title: `${event.changeOrderNumber} · Job #${event.jobCode}`,
    start: event.date,
    allDay: true,
    startEditable: false,
    extendedProps: {
      activityType: 'CHANGE_ORDER',
      changeOrderEventId: event.id,
      changeOrderId: event.changeOrderId,
      changeOrderNumber: event.changeOrderNumber,
      poCoNumber: event.poCoNumber,
      jobId: event.jobId,
      jobCode: event.jobCode,
      community: event.community,
      builder: event.builderName,
      phase: onePlace?.phase ? `Phase ${onePlace.phase}` : '',
      building: onePlace?.building ? `Building ${onePlace.building}` : '',
      lotNumbers: realLots.map((lot) => lot.lot),
      lotsText: describeEventLots(event.lots),
      note: event.note,
      confirmed: Boolean(event.confirmed),
    },
  }
}
