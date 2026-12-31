// The dates that changed on an activity, for the email to the Jobsite Superintendent. Pure: no I/O
// (tests/calendar-date-notice.test.mjs).

// Every event of the form: its date, its saved schedule, and whether it is confirmed.
const EVENTS = [
  ['ext', 'EXT'], ['shutter', 'SHUTTER'], ['dm', 'DM'], ['hw', 'HW'],
  ['extInstall', 'EXT'], ['dmInstall', 'DM'], ['dmBaseboardInstall', 'DM'], ['hwLockUp', 'HW'], ['hwWeatherstripping', 'HW'],
]
const DIVIDED = ['dm', 'hw']

/** A confirmation is for a date: an event whose date changed is not confirmed anymore. */
export function withoutStaleConfirmations(before, after) {
  const next = { ...after }
  for (const [prefix] of EVENTS) {
    if ((before[`${prefix}Date`] ?? '') !== (after[`${prefix}Date`] ?? '')) next[`${prefix}Confirmed`] = false
  }
  for (const prefix of DIVIDED) {
    const earlier = new Map((before[`${prefix}SplitParts`] ?? []).map((part) => [String(part.scheduleId), part.date]))
    if (!after[`${prefix}SplitParts`]) continue
    next[`${prefix}SplitParts`] = after[`${prefix}SplitParts`].map((part) => (
      earlier.has(String(part.scheduleId)) && earlier.get(String(part.scheduleId)) !== part.date ? { ...part, confirmed: false } : part
    ))
  }
  return next
}

/**
 * What the email names: [{ scheduleId, from, main }]. `mainIds` are the events the person changed; the others moved
 * with them. The new dates are read from the Calendar by the server.
 */
export function noticeItems(before, after, mainIds) {
  const main = new Set([...mainIds].map(String))
  const items = []
  const add = (scheduleId, from, to) => {
    if (scheduleId && from && to && from !== to) items.push({ scheduleId: String(scheduleId), from, main: main.has(String(scheduleId)) })
  }
  for (const [prefix] of EVENTS) {
    if (DIVIDED.includes(prefix) && before[`${prefix}SplitPhase`]) {
      const later = new Map((after[`${prefix}SplitParts`] ?? []).map((part) => [String(part.scheduleId), part.date]))
      for (const part of before[`${prefix}SplitParts`] ?? []) add(part.scheduleId, part.date, later.get(String(part.scheduleId)))
    } else {
      add(before[`${prefix}ScheduleId`], before[`${prefix}Date`], after[`${prefix}Date`])
    }
  }
  return items
}

const plainNames = { EXT: 'EXT', DM: 'DM', HW: 'HW', SHUTTER: 'Shutter' }

/** One sent email in one sentence: { tone, title, text }. */
export function describeNotice(notice, formatDate) {
  const events = notice.items ?? []
  const dates = (field) => events.map((item) => `${plainNames[item.stageType] ?? item.stageType} ${formatDate(item[field])}`).join(', ')
  if (notice.response === 'CONFIRMED') return { tone: 'success', text: `${notice.recipientName} confirmed ${dates('to')}.` }
  if (notice.response === 'NOT_READY') {
    return { tone: 'warning', text: `${notice.recipientName} asked for another date. Now it is ${dates('currentDate')}.` }
  }
  if (notice.expired) return { tone: 'default', text: `${notice.recipientName} did not answer about ${dates('to')}.` }
  return { tone: 'info', text: `Waiting for ${notice.recipientName} to confirm ${dates('to')}.` }
}
