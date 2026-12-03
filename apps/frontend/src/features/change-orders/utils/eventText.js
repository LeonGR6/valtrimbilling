import { getDateOwnerLabel } from '../../calendar/data/calendarEvents.js'
import {
  EVENT_STATUS,
  businessDaysLeftText,
  eventChoiceLabel,
  formatEventDate,
  formatShortEventDate,
  recordEvent,
} from './calendarEvents.js'

// What each status says, in words (the color only helps).
export const STATUS_CHIPS = {
  [EVENT_STATUS.AVAILABLE]: { label: 'Charged with it', color: 'success' },
  [EVENT_STATUS.TOO_CLOSE]: { label: 'Too close', color: 'warning' },
  [EVENT_STATUS.PASSED]: { label: 'Already passed', color: 'error' },
  [EVENT_STATUS.NOT_SCHEDULED]: { label: 'Not scheduled', color: 'default' },
  [EVENT_STATUS.OWN]: { label: 'Own CO event', color: 'info' },
  [EVENT_STATUS.NO_PHASE]: { label: 'No Phase chosen', color: 'warning' },
}

/** What the Calendar says about the event chosen for one Lot. */
export function eventLine(item) {
  const type = eventChoiceLabel(item.event)
  const date = formatEventDate(item.date)
  const owner = item.owner ? `${getDateOwnerLabel(item.owner, true)} date` : ''

  switch (item.status) {
    case EVENT_STATUS.OWN:
      return 'Will need an event of its own, scheduled once the Extra / CO is approved.'
    case EVENT_STATUS.AVAILABLE:
      return [`${type} on ${date}`, owner].filter(Boolean).join(' · ')
    case EVENT_STATUS.TOO_CLOSE:
      return `${type} on ${date} · ${businessDaysLeftText(item.businessDays)} · needs an event of its own`
    case EVENT_STATUS.PASSED:
      return `${type} was on ${date} · needs an event of its own`
    default:
      return item.date
        ? `${type} on ${date}`
        : `${type} is not on the Calendar · needs an event of its own`
  }
}


/**
 * What the Calendar says about the event chosen for a line without a Lot (`item` as `evaluatePlaces` gives
 * it): the same words as for a Lot, about the event of its Phase / Building.
 */
export function placeEventLine(item) {
  if (item.status === EVENT_STATUS.OWN) return 'Its own event, scheduled once approved'
  if (item.status === EVENT_STATUS.NO_PHASE) {
    return `Choose the Phase / Building whose ${eventChoiceLabel(item.event)} it goes with`
  }
  return item.kept ? `${eventLine(item)} · kept, it was saved with it` : eventLine(item)
}

/**
 * The Phases / Buildings a line without a Lot can be charged with, for the event `type`, as the picker lists
 * them: `[{ id, label, note }]`, where `note` says when that Phase has the event and whether it can still be
 * charged along with ("DM on Sep 22", "DM on Sep 22 · too close", "DM was on Sep 2 · passed", "DM not
 * scheduled"). `records` as `listEventRecords`, `events` as the database read them.
 */
export function phaseOptions(records, type, events, today = new Date()) {
  return records.map((record) => {
    const event = recordEvent(record.lotIds, type, events)
    const date = event ? formatShortEventDate(event.date, today) : ''
    const note = !event ? `${type} not scheduled`
      : event.status === EVENT_STATUS.PASSED ? `${type} was on ${date} · passed`
        : event.status === EVENT_STATUS.TOO_CLOSE ? `${type} on ${date} · too close`
          : `${type} on ${date}`
    return { id: record.id, label: record.label, note }
  })
}
