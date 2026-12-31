import {
  resolveBillingCutoffDate,
  resolvePreviousBillingCutoffDate,
} from '../../draw-invoice/services/drawInvoicePackageRecord.js'
import {
  countBusinessDaysThroughCutoff,
  resolveJobBillingSchedule,
} from '../../draw-invoice/utils/packageSuggestions.js'

// Draw & Invoice › "Extra / Change Orders": which approved Extras / COs to make the Package of, by the Calendar and the
// Builder's billing rules, as Package Suggestions does for the Draws. An Extra / CO is invoiced whole, so it is ready
// once the work of every line is done: the date of a line is its own CO event, else the date of the EXT, DM or HW it
// goes with. It is suggested when that date (the latest of its lines) falls by the Builder's cutoff:
//   - the next cutoff, when it is at most `maxBusinessDays` business days away;
//   - otherwise the cutoff that already went by (a missed cutoff), as Package Suggestions does;
//   - a Builder that bills on any date: once the work is done (today or before).
// One with a line still without a date waits for its event and is counted apart (`waiting`).

const toSetup = (schedule) => ({
  frequency: schedule?.frequency,
  cutoff_any_date: Boolean(schedule?.anyDate),
  cutoff_day: schedule?.cutoffDay,
  cutoff_days: schedule?.cutoffDays ?? [],
  cutoff_weekday: schedule?.cutoffWeekday,
})

const OWN = 'OWN'

/**
 * The date of each line of each Extra / CO: `{ [changeOrderId]: [{ lineId, event, date }] }`, `event` being 'OWN'
 * (an event of its own), 'EXT', 'DM' or 'HW', and `date` '' while it has none. `lines` are rows of
 * change_order_lines (`id, change_order_id, billing_event, billing_event_date`), `events` rows of change_order_events
 * (`id, scheduled_date`) and `eventLots` rows of change_order_event_lots (`event_id, line_id`).
 */
export function changeOrderLineDates({ lines = [], events = [], eventLots = [] } = {}) {
  const eventDate = new Map(events.map((event) => [String(event.id), event.scheduled_date ?? '']))
  const ownDate = new Map()
  for (const link of eventLots) {
    const date = eventDate.get(String(link.event_id)) ?? ''
    const current = ownDate.get(String(link.line_id))
    if (current === undefined || date > current) ownDate.set(String(link.line_id), date)
  }

  const byOrder = {}
  for (const line of lines) {
    const own = ownDate.get(String(line.id))
    const entry = own !== undefined
      ? { lineId: line.id, event: OWN, date: own }
      : line.billing_event
        ? { lineId: line.id, event: line.billing_event, date: line.billing_event_date ?? '' }
        : { lineId: line.id, event: OWN, date: '' }
    const key = String(line.change_order_id)
    if (!byOrder[key]) byOrder[key] = []
    byOrder[key].push(entry)
  }
  return byOrder
}

/** "Own event Dec 4, 2026 · EXT Jan 11, 2027": the events of the lines, once each, by date. */
export function describeChangeOrderEvents(dates = [], formatDate = (value) => value) {
  const seen = new Map()
  for (const { event, date } of dates) {
    if (!date) continue
    const key = `${event}|${date}`
    if (!seen.has(key)) seen.set(key, { event, date })
  }
  return [...seen.values()]
    .sort((left, right) => left.date.localeCompare(right.date))
    .map(({ event, date }) => `${event === OWN ? 'Own event' : event} ${formatDate(date)}`)
    .join(' · ')
}

function compareSuggestions(left, right) {
  if (left.isMissedCutoff !== right.isMissedCutoff) return left.isMissedCutoff ? 1 : -1
  if (left.mode !== right.mode) return left.mode === 'CUTOFF' ? -1 : 1
  return String(left.cutoffDate ?? '').localeCompare(String(right.cutoffDate ?? ''))
    || String(left.job.code ?? '').localeCompare(String(right.job.code ?? ''), 'en', { numeric: true })
    || String(left.order.number).localeCompare(String(right.order.number), 'en', { numeric: true })
}

/**
 * The Extras / COs to make the Package of: `{ suggestions, waiting }`. Each suggestion: `{ order, job, mode
 * ('CUTOFF' | 'ANY_DATE'), cutoffDate, isMissedCutoff, businessDaysRemaining, isCutoffToday, readyDate, dates }`.
 * `waiting`: `{ order, job, undated }` for the approved ones with lines still without a date. `orders` as
 * `toChangeOrderSummary` reads them (only approved ones not invoiced, with a total above zero, count); `lineDates`
 * as `changeOrderLineDates` gives them.
 */
export function buildChangeOrderSuggestions({
  orders = [],
  lineDates = {},
  jobs = [],
  schedules = [],
  jobBillingSetupVersions = [],
  asOfDate,
  maxBusinessDays = 5,
} = {}) {
  const suggestions = []
  const waiting = []
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(String(asOfDate ?? ''))) return { suggestions, waiting }

  for (const order of orders) {
    if (order.status !== 'APPROVED' || order.invoicePackageId || !(order.totalAmount > 0)) continue
    const job = jobs.find((candidate) => String(candidate.id) === String(order.jobId))
    if (!job || job.isActive === false) continue
    const dates = lineDates[String(order.id)] ?? []
    if (dates.length === 0) continue
    const undated = dates.filter(({ date }) => !date).length
    if (undated > 0) {
      waiting.push({ order, job, undated })
      continue
    }

    const readyDate = dates.reduce((latest, { date }) => (date > latest ? date : latest), '')
    const schedule = resolveJobBillingSchedule(job, schedules, jobBillingSetupVersions)
    if (!schedule) continue
    const base = { order, job, readyDate, dates }

    if (schedule.anyDate) {
      if (readyDate <= asOfDate) {
        suggestions.push({ ...base, mode: 'ANY_DATE', cutoffDate: null, isMissedCutoff: false, businessDaysRemaining: null, isCutoffToday: false })
      }
      continue
    }

    const setup = toSetup(schedule)
    const cutoffDate = resolveBillingCutoffDate(asOfDate, setup)
    const businessDaysRemaining = cutoffDate ? countBusinessDaysThroughCutoff(asOfDate, cutoffDate) : null
    if (businessDaysRemaining != null && businessDaysRemaining <= maxBusinessDays) {
      if (readyDate <= cutoffDate) {
        suggestions.push({
          ...base,
          mode: 'CUTOFF',
          cutoffDate,
          isMissedCutoff: false,
          businessDaysRemaining,
          isCutoffToday: cutoffDate === asOfDate,
        })
      }
      continue
    }

    // The next cutoff is still far away: what was ready by the last one is a missed cutoff.
    const previous = resolvePreviousBillingCutoffDate(asOfDate, setup)
    if (previous && readyDate <= previous) {
      suggestions.push({ ...base, mode: 'CUTOFF', cutoffDate: previous, isMissedCutoff: true, businessDaysRemaining: null, isCutoffToday: false })
    }
  }

  return { suggestions: suggestions.sort(compareSuggestions), waiting }
}
