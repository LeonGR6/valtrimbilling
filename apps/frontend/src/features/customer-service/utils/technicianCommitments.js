import { formatCaliforniaDateTime } from './proposalAnswers.js'

// Findings 10 and 29 (22 Dec 2026, decision D1): what a technician still has when someone
// deactivates them. Upcoming visits stop it, as the database does; days offered to a customer
// do not, since a proposal that was sent is not cancelled.
export function toTechnicianCommitments({ visits = [], offeredDays = [] } = {}) {
  const line = (key, folio, startsAt) => ({ key, text: [folio, formatCaliforniaDateTime(startsAt)].filter(Boolean).join(' · ') })
  return {
    visits: visits.map((row) => line(`visit-${row.id}`, row.request?.folio, row.window_starts_at)),
    offeredDays: offeredDays.map((row) => line(`day-${row.option_id}`, row.folio, row.window_starts_at)),
  }
}

// The general message about what stops it; empty when nothing does.
export function deactivationBlockText(name, count) {
  if (!count) return ''
  return count === 1
    ? `${name} can't be deactivated yet: 1 upcoming visit is assigned to them. Move it to another technician in the Calendar first.`
    : `${name} can't be deactivated yet: ${count} upcoming visits are assigned to them. Move them to another technician in the Calendar first.`
}
