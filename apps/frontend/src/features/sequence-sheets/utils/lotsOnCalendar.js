import { formatDay } from '../../../utils/format.js'

const STAGES = { EXT: 'EXT', SHUTTER: 'Shutter', DM: 'DM', HW: 'HW' }
const VARIANTS = {
  INSTALL_ONLY: 'install only',
  BASEBOARD_INSTALL: 'baseboard install',
  LOCK_UP: 'lock-up',
  WEATHERSTRIPPING: 'weatherstripping',
}

/**
 * The removed Lots that are on the Calendar, from the error of save_sequence_sheet_phase:
 * { lots: "Lot 24", events: ["EXT, Jan 19, 2027"], cancelsActivity }. Null for any other error.
 */
export function lotsOnCalendar(error) {
  if (error?.hint !== 'LOTS_ON_CALENDAR') return null
  let detail
  try {
    detail = JSON.parse(error.details)
  } catch {
    return null
  }
  if (!detail?.lots) return null
  return {
    lots: detail.lots,
    events: (detail.events ?? []).map(({ type, variant, date }) =>
      [`${STAGES[type] ?? type}${VARIANTS[variant] ? ` ${VARIANTS[variant]}` : ''}`, formatDay(date)].filter(Boolean).join(', ')),
    cancelsActivity: Boolean(detail.cancels_activity),
  }
}
