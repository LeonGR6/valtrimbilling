import { getDateOwnerLabel } from '../../calendar/data/calendarEvents.js'
import {
  EVENT_STATUS,
  businessDaysLeftText,
  eventChoiceLabel,
  formatEventDate,
} from './calendarEvents.js'

// What each status says, in words (the color only helps).
export const STATUS_CHIPS = {
  [EVENT_STATUS.AVAILABLE]: { label: 'Charged with it', color: 'success' },
  [EVENT_STATUS.TOO_CLOSE]: { label: 'Too close', color: 'warning' },
  [EVENT_STATUS.PASSED]: { label: 'Already passed', color: 'error' },
  [EVENT_STATUS.NOT_SCHEDULED]: { label: 'Not scheduled', color: 'default' },
  [EVENT_STATUS.OWN]: { label: 'Own CO event', color: 'info' },
  [EVENT_STATUS.SAVED]: { label: 'Saved with it', color: 'info' },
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
 * What the event chosen for a line without a Lot means (`item` as `evaluatePlaces` gives it). EXT, DM or HW is
 * only kept with the line: the Lot it names is not on the Calendar yet.
 */
export function placeEventLine(item) {
  if (item.status === EVENT_STATUS.PAST_LOT) return 'Past Lot: no event. Draw & Invoice suggests invoicing it once approved.'
  if (item.status === EVENT_STATUS.OWN) return 'Its own event, scheduled once approved'
  const event = eventChoiceLabel(item.event)
  return item.lotNumber
    ? `Goes with the ${event} of Lot ${item.lotNumber}. Create Package will say so when it bills Lot ${item.lotNumber}.`
    : `Saved with ${event}. It is not put on the Calendar.`
}
