// The dates the builders ask for in Hyphen, next to the Calendar. Pure: no I/O (tests/calendar-hyphen-dates.test.mjs).
//
// A proposal moves the event the way dragging it does: the events after it follow the builder's rules. A person
// confirms every one. What Hyphen should not decide alone comes unticked, with the reason.

import { extraKind } from '../../change-orders/utils/hyphenExtras.js'
import { eventOfTask } from '../../hyphen-orders/services/hyphenTask.js'
import { toProductionActivityDraft } from '../services/productionActivityRecord.js'
import { describeDateChanges, moveEventInDraft } from './calendarEventMove.js'
import { withoutStaleConfirmations } from './dateNotice.js'

const NOTE_MAX = 100
// An event that passed longer ago is done: Hyphen's date for it is only old data.
const RECENT_DAYS = 14
const EVENTS = ['EXT', 'DM', 'HW']

/** "2027-01-11" → "1/11", the way the team writes dates in the notes. */
export function shortDate(value) {
  const [, month, day] = String(value ?? '').match(/^\d{4}-(\d{2})-(\d{2})/u) ?? []
  return month ? `${Number(month)}/${Number(day)}` : ''
}

export function toCalendarOrder(row) {
  return {
    orderId: Number(row.order_id),
    poNumber: row.po_number ?? '',
    eventType: eventOfTask(row.task_name),
    lotId: Number(row.lot_id),
    start: row.start_date,
    end: row.end_date ?? row.start_date,
    isExtra: extraKind({
      type: row.order_type ?? null, hasOriginal: true, total: row.order_total, lines: Array.isArray(row.lines) ? row.lines : [],
    }) !== null,
  }
}

/** What "Keep our date" remembers: the same event is asked again only when Hyphen has another date. */
export const dateKey = (scheduleId, date) => `${scheduleId}|${date}`

/**
 * The events Hyphen has on another date, one entry per Phase:
 * [{ activityId, job, phase, draft, items: [{ key, scheduleId, eventType, variant, from, to, until, lots, reason }] }].
 * `reason` is why it comes unticked: 'past', 'confirmed', 'partial', or null.
 */
export function proposeHyphenDates({ orders, activities, jobs, today, kept = [] }) {
  const keptKeys = new Set(kept)
  const byLotEvent = new Map()
  for (const order of orders) {
    if (!order.eventType || order.isExtra || !order.start) continue
    const key = `${order.lotId}|${order.eventType}`
    byLotEvent.set(key, [...(byLotEvent.get(key) ?? []), order])
  }

  const groups = []
  for (const activity of activities) {
    const items = []
    for (const stage of activity.stages ?? []) {
      if (!EVENTS.includes(stage.type)) continue
      for (const schedule of stage.schedules ?? []) {
        if (!['BASE', 'DIVISION'].includes(schedule.variant) || !schedule.id) continue
        const found = schedule.lotIds.map((lotId) => byLotEvent.get(`${lotId}|${stage.type}`) ?? [])
        const wanted = found.flat()
        if (wanted.length === 0) continue
        // One event is one date for its Lots: the first day the builder wants anybody there.
        const to = wanted.map((order) => order.start).sort()[0]
        const until = wanted.map((order) => order.end).sort().at(-1)
        const key = dateKey(schedule.id, to)
        if (to < today || (schedule.date >= to && schedule.date <= until) || keptKeys.has(key)) continue
        if (daysBetween(schedule.date, today) > RECENT_DAYS) continue
        const covered = found.filter((lotOrders) => lotOrders.length > 0).length
        items.push({
          key,
          scheduleId: schedule.id,
          eventType: stage.type,
          variant: schedule.variant,
          from: schedule.date,
          to,
          until,
          lotCount: schedule.lotIds.length,
          coveredCount: covered,
          reason: schedule.date < today ? 'past'
            : schedule.confirmed ? 'confirmed'
              : covered < schedule.lotIds.length ? 'partial' : null,
        })
      }
    }
    if (items.length === 0) continue
    const draft = toProductionActivityDraft(activity, jobs)
    if (!draft) continue // Its Job, Phase or Lots are not on screen anymore.
    items.sort((left, right) => EVENTS.indexOf(left.eventType) - EVENTS.indexOf(right.eventType) || left.to.localeCompare(right.to))
    groups.push({ activityId: activity.id, jobId: activity.jobId, draft, items })
  }
  return groups.sort((left, right) => left.items[0].to.localeCompare(right.items[0].to))
}

function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

function withNote(note, line) {
  const next = [String(note ?? '').trim(), line].filter(Boolean).join('\n')
  // A note that is already full is kept as it is: what the team wrote matters more.
  return next.length <= NOTE_MAX ? next : note
}

/**
 * The draft with the chosen events on Hyphen's dates and a line in their notes ("Hyphen on 12/21 to 1/11"). Every
 * event that moves is left unconfirmed: the Superintendent confirmed the other date.
 */
export function applyHyphenDates(draft, items, { configuration, today }) {
  let next = draft
  for (const item of items) {
    const isDivision = item.variant === 'DIVISION'
    next = moveEventInDraft({
      draft: next,
      props: {
        activityType: item.eventType,
        ...(isDivision ? { variant: 'division', scheduleId: item.scheduleId } : {}),
      },
      newDate: item.to,
      configuration,
    })
    const line = `Hyphen on ${shortDate(today)} to ${shortDate(item.to)}`
    const prefix = item.eventType.toLowerCase()
    next = isDivision
      ? {
          ...next,
          [`${prefix}SplitParts`]: next[`${prefix}SplitParts`].map((part) => (
            String(part.scheduleId) === String(item.scheduleId) ? { ...part, note: withNote(part.note, line) } : part
          )),
        }
      : { ...next, [`${prefix}DateNote`]: withNote(next[`${prefix}DateNote`], line) }
  }
  return items.length > 0 ? withoutStaleConfirmations(draft, next) : next
}

/** The dates that move with the chosen ones, without the chosen ones themselves: [{ label, from, to }]. */
export function followingChanges(draft, moved, items) {
  const chosen = new Set(items.filter((item) => item.variant === 'BASE').map((item) => item.eventType))
  return describeDateChanges(draft, moved).filter((change) => !chosen.has(change.label)
    && !(change.label.includes(' division ') && items.some((item) => item.variant === 'DIVISION' && item.to === change.to)))
}
