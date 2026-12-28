import { formatDay } from '../../../utils/format.js'

const STAGES = { EXT: 'EXT', SHUTTER: 'Shutter', DM: 'DM', HW: 'HW' }
const VARIANTS = {
  INSTALL_ONLY: 'install only',
  BASEBOARD_INSTALL: 'baseboard install',
  LOCK_UP: 'lock-up',
  WEATHERSTRIPPING: 'weatherstripping',
}

function toSide(side) {
  if (!side?.lots) return null
  return {
    lots: side.lots,
    events: (side.events ?? []).map(({ type, variant, date }) =>
      [`${STAGES[type] ?? type}${VARIANTS[variant] ? ` ${VARIANTS[variant]}` : ''}`, formatDay(date)].filter(Boolean).join(', ')),
  }
}

/**
 * How a save changes the Calendar events of its Phase:
 * { removed: { lots: "Lot 24", events: ["EXT, Jan 19, 2027"] } | null, added: the same | null,
 *   cancelsActivity }. Null when it does not.
 */
export function toCalendarChange(detail) {
  const removed = toSide(detail)
  const added = toSide(detail?.added)
  if (!removed && !added) return null
  return { removed, added, cancelsActivity: Boolean(detail.cancels_activity) }
}

/** The same, from the error that asks the person first; null for any other error. */
export function lotsOnCalendar(error) {
  if (error?.hint !== 'LOTS_ON_CALENDAR') return null
  try {
    return toCalendarChange(JSON.parse(error.details))
  } catch {
    return null
  }
}

/** " Lot 30 added to the Calendar." for the message after saving. */
export function calendarChangeMessage(change) {
  if (!change) return ''
  return [
    change.removed && ` ${change.removed.lots} removed from the Calendar.`,
    change.added && ` ${change.added.lots} added to the Calendar.`,
  ].filter(Boolean).join('')
}
