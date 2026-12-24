// What the Purchasing (PO Check) page shows from a run saved in valtrim.purchasing_runs. Pure: no I/O, so
// every rule is tested on its own (tests/purchasing-record.test.mjs). The result itself is calculated by the
// purchasing-check Edge Function (_shared/purchasingCheck.ts); this file only arranges it for the screen.

export const EVENT_STATUS = {
  MATCHED: { label: 'Matched', color: 'success' },
  REVIEW: { label: 'Review', color: 'warning' },
  MISSING: { label: 'No records', color: 'error' },
}

export const PO_STATUS = {
  COMPLETE: { label: 'Complete', color: 'success' },
  BACK_ORDER: { label: 'Back order', color: 'error' },
  RECEIVED: { label: 'Received', color: 'info' },
  PENDING: { label: 'Pending', color: 'default' },
  CANCELLED: { label: 'Cancelled', color: 'default' },
}

export const MATCH_BASIS = {
  PHASE: 'Job # and phase',
  BUILDING: 'Job # and building',
  JOB: 'Job # and lots',
  ALIAS: 'Approved correction',
}

export const LOT_RELATION = {
  EXACT: 'Same lots',
  SPLIT: 'Part of the event lots',
  LARGER: 'Larger PO group',
  OVERLAP: 'Some lots in common',
  WHOLE_GROUP: 'No lots on the row',
}

export const LATE_ISSUE = {
  LATE_FOR_INSTALLATION: 'Late for installation',
  OVERDUE_DELIVERY: 'Overdue vendor delivery',
  POSSIBLE_LATE: 'Possible late',
}

export const REVIEW_KIND = {
  PHASE_NOT_FOUND: 'Phase written differently',
  PHASE_DIFFERS: 'Lots under another phase',
  LOTS_ELSEWHERE: 'Lots mostly in another event',
  JOB_NOT_FOUND: 'Job # written differently',
  COMMUNITY_DIFFERS: 'Community written differently',
  UNREAD_JOB_NUMBER: 'Job # not readable',
  PO_NOT_CONFIRMED: 'PO number not confirmed',
}

// How the lines of an event compare with what it shows in Google today (stage 2). Before the cut-over the
// lines in Google are written by the outside PO Check automation.
export const GOOGLE_COMPARISON = {
  SAME: {
    label: 'Same as Google',
    color: 'success',
    help: 'The event already shows in Google exactly the purchasing lines the app would write (the order does not count).',
  },
  DIFFERENT: {
    label: 'Differs from Google',
    color: 'warning',
    help: 'Both have purchasing lines, but not the same ones: a PO, a date, a note or the material name differs. Open the event to see each line.',
  },
  APP_ONLY: {
    label: 'No lines in Google',
    color: 'info',
    help: 'The app finds purchasing lines for this event, but the event shows none in Google yet.',
  },
  GOOGLE_ONLY: {
    label: 'Only in Google',
    color: 'warning',
    help: 'Google shows purchasing lines the app does not write for this event, usually because its match waits for review.',
  },
  NONE: {
    label: 'No lines',
    color: 'default',
    help: 'Neither the app nor Google has purchasing lines for this event.',
  },
  NOT_IN_GOOGLE: {
    label: 'Event not in Google',
    color: 'default',
    help: 'The event is not in the Google calendar (it has not been synced yet).',
  },
}

/** What the "Google today" column compares, for its header. */
export const GOOGLE_TODAY_HELP =
  'The purchasing lines each event shows in Google Calendar right now (written by the outside PO Check automation until the cut-over), compared with the lines the app would write. Read only: the PO Check never writes to Google.'

/** Under the chip, when the Google sync leaves the event as Google has it. */
export const GOOGLE_KEPT_HELP =
  'The event waits for review, so the Google sync keeps the purchasing lines Google shows, even once the app writes them.'

/**
 * Whether the event waits for review before its lines may be written: nothing matched yet, or a row that may
 * belong to it is still open. A PO number not confirmed yet does not hold the lines back. The same rule as
 * finish_purchasing_run (migration 20270107120700).
 */
export function waitsForReview(event) {
  return event.status === 'REVIEW' || (event.review ?? []).some((item) => item.kind !== 'PO_NOT_CONFIRMED')
}

/**
 * What the Google sync does with the event's purchasing section once the app writes it: WRITE its lines
 * (an empty list removes the section), or KEEP what Google has (beyond the 21 days, or waiting for review).
 */
export function calendarAction(event) {
  if (!event.inWindow) return 'KEEP'
  return waitsForReview(event) ? 'KEEP' : 'WRITE'
}

/** The notice above the results about Google: who writes the lines and whether Google could be read. */
export function googleNotice(google) {
  if (!google) return null
  const writer = google.writesEnabled
    ? 'The app writes the purchasing lines in Google Calendar.'
    : 'Calendar writes are off: the outside PO Check automation still writes the purchasing lines. This page only compares them with Google.'
  if (google.status === 'NOT_CONNECTED') {
    return { severity: 'info', text: `${writer} Google Calendar is not connected, so nothing was compared.` }
  }
  if (google.status === 'UNAVAILABLE') {
    return { severity: 'warning', text: `${writer} ${google.error ?? 'Google Calendar could not be read.'} The lines were not compared.` }
  }
  const counts = google.counts ?? {}
  const differ = (counts.DIFFERENT ?? 0) + (counts.APP_ONLY ?? 0) + (counts.GOOGLE_ONLY ?? 0)
  return {
    severity: google.writesEnabled ? 'success' : 'info',
    text: `${writer} Compared with Google: ${counts.SAME ?? 0} the same, ${differ} different, ` +
      `${counts.NONE ?? 0} with no lines on either side.`,
  }
}

// How each report email ended (valtrim.purchasing_report_emails.status).
export const EMAIL_STATUS = {
  SENDING: { label: 'Sending', color: 'info' },
  SENT: { label: 'Sent', color: 'success' },
  FAILED: { label: 'Failed', color: 'error' },
  UNCERTAIN: { label: 'Not confirmed', color: 'warning' },
  SKIPPED_EMPTY: { label: 'Nothing to send', color: 'default' },
  ALREADY_SENT: { label: 'Already sent today', color: 'default' },
}

/** The recipients written in a box, one email per line (commas and semicolons too), without repeats. */
export function parseRecipients(text) {
  const seen = new Set()
  const recipients = []
  for (const part of String(text ?? '').split(/[\n,;]+/)) {
    const address = part.trim().toLowerCase()
    if (!address || seen.has(address)) continue
    seen.add(address)
    recipients.push(address)
  }
  return recipients
}

/** The addresses that are not one plain email address. */
export function invalidRecipients(recipients) {
  return recipients.filter((address) => !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(address))
}

/** The last real report email of each report for a day (test copies left out). */
export function lastReportEmails(emails, day) {
  const byReport = {}
  for (const email of emails ?? []) {
    if (email.kind !== 'REPORT' || email.report_date !== day || byReport[email.report_key]) continue
    byReport[email.report_key] = email
  }
  return byReport
}

// The three switches of the PO Check automation, in the order of the cut-over, with what each one does.
export const AUTOMATION_SWITCHES = [
  {
    key: 'scheduled_runs_enabled',
    label: 'Scheduled runs',
    on: 'The PO Check runs by itself Monday to Friday at the time below (California), not on US federal holidays.',
    off: 'The PO Check only runs when someone presses Run PO check.',
    confirmOn: 'The PO Check will run by itself every business morning. On its own it only reads the Purchasing Log and Google: it writes or sends something only if the switches below are on.',
    confirmOff: 'The PO Check will stop running by itself. Calendar lines and report emails stop with it.',
  },
  {
    key: 'calendar_writes_enabled',
    label: 'Calendar writes',
    on: 'The Google sync writes the app’s purchasing lines in the DM, HW and WS events.',
    off: 'The outside PO Check automation writes the purchasing lines; the app keeps them as they are.',
    confirmOn: 'Turn the outside PO Check automation off first. From now on the app writes the purchasing lines of every event it has checked, replacing what is there; events waiting for review keep what Google has.',
    confirmOff: 'The app stops writing purchasing lines. What Google shows stays as it is; turn the outside automation back on if it should write them again.',
  },
  {
    key: 'report_emails_enabled',
    label: 'Report emails',
    on: 'Each scheduled run emails the purchasing reports to the recipients, once a day.',
    off: 'The outside PO Check automation sends the reports; the app only sends test copies.',
    confirmOn: 'Turn the outside PO Check automation off first, or the recipients get every report twice. From the next scheduled run on, the app emails the reports.',
    confirmOff: 'The app stops emailing the reports. Turn the outside automation back on if they should keep going out.',
  },
]

/** "08:00:00" -> "8:00 AM". */
export function formatRunTime(value) {
  const [hours, minutes] = String(value ?? '').split(':').map(Number)
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return '—'
  const suffix = hours >= 12 ? 'PM' : 'AM'
  return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${suffix}`
}

/** A change of the log in words: "Calendar writes on", "Run time 8:15 AM". */
export function describeSettingChange(change) {
  const known = AUTOMATION_SWITCHES.find((item) => item.key === change.setting)
  if (known) return `${known.label} ${change.new_value === 'true' ? 'on' : 'off'}`
  if (change.setting === 'scheduled_run_time') return `Run time ${formatRunTime(change.old_value)} → ${formatRunTime(change.new_value)}`
  return `${change.setting}: ${change.new_value}`
}

// The six purchasing reports, with the subject they will have once stage 3 sends them.
export const REPORTS = [
  { key: 'dmVendorDateGaps', label: 'DM Vendor-Date Gaps', subject: 'ValTrim DM Vendor-Date Gaps' },
  { key: 'missingVendorDates', label: 'Missing Vendor Dates', subject: 'ValTrim Missing Vendor Dates' },
  { key: 'activeBackOrders', label: 'Active Back Orders', subject: 'ValTrim Active Back Orders' },
  { key: 'possibleLatePos', label: 'Possible Late POs', subject: 'ValTrim Possible Late POs' },
  { key: 'lateMaterial', label: 'Late Material', subject: 'ValTrim Late Material' },
  { key: 'missingRecords', label: 'Missing Records', subject: 'ValTrim Purchasing Log Missing Records' },
]

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** "2026-12-18" -> "Fri 12/18/2026" (a calendar day: no timezone shift). */
export function formatDay(day) {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return day || '—'
  const [year, month, date] = day.split('-').map(Number)
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, date)).getUTCDay()]
  return `${weekday} ${month}/${date}/${year}`
}

export function isSunday(day) {
  if (!day) return false
  const [year, month, date] = day.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, date)).getUTCDay() === 0
}

export const dash = (value) => (value === null || value === undefined || String(value).trim() === '' ? '—' : value)

/** The newest successful run's result, and the newest run when it failed after that. */
export function pickRuns(runs) {
  const sorted = [...(runs ?? [])].sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)))
  const latestSuccess = sorted.find((run) => run.status === 'SUCCESS') ?? null
  const newest = sorted[0] ?? null
  const failedAfter = newest && newest.status === 'FAILED' && newest !== latestSuccess ? newest : null
  const running = newest?.status === 'RUNNING' ? newest : null
  return { latestSuccess, failedAfter, running }
}

function searchable(event) {
  return [
    event.title, event.community, event.jobCode, event.phaseCode, event.building, event.builderName,
    ...(event.lots ?? []),
    ...(event.pos ?? []).flatMap((po) => [po.poNumber, po.material, po.vendor]),
  ].join(' ').toLowerCase()
}

/** Events of the run for the Events tab: the 21-day window, optionally the later DM events too. */
const DIFFERS_FROM_GOOGLE = new Set(['DIFFERENT', 'APP_ONLY', 'GOOGLE_ONLY'])

/** Whether the event's lines are not the ones Google shows today. */
export function differsFromGoogle(event) {
  return DIFFERS_FROM_GOOGLE.has(event.google?.comparison)
}

export function visibleEvents(result, { includeLaterDm = false, status = 'all', search = '', onlyDiffering = false, day = null } = {}) {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return (result?.events ?? []).filter((event) => {
    if (day && event.date !== day) return false
    if (!event.inWindow && !includeLaterDm && !day) return false
    if (status !== 'all' && event.status !== status) return false
    if (onlyDiffering && !differsFromGoogle(event)) return false
    if (!words.length) return true
    const text = searchable(event)
    return words.every((word) => text.includes(word))
  })
}

export function eventCounts(result, { includeLaterDm = false } = {}) {
  const events = visibleEvents(result, { includeLaterDm })
  return {
    all: events.length,
    MATCHED: events.filter((event) => event.status === 'MATCHED').length,
    REVIEW: events.filter((event) => event.status === 'REVIEW').length,
    MISSING: events.filter((event) => event.status === 'MISSING').length,
  }
}

function suggestionKey(suggestion) {
  return [suggestion.aliasType, suggestion.jobId, suggestion.phaseId ?? '', suggestion.sheetValue.toUpperCase()].join('|')
}

/**
 * Everything waiting for a person, one entry per correction to approve (the same correction found on a DM and
 * its HW event is approved once) plus the notices that need no correction (a PO number not confirmed yet).
 */
export function reviewEntries(result) {
  const entries = []
  const bySuggestion = new Map()
  for (const event of result?.events ?? []) {
    for (const item of event.review ?? []) {
      if (item.suggestion) {
        const key = suggestionKey(item.suggestion)
        const existing = bySuggestion.get(key)
        if (existing) {
          existing.events.push(event)
          continue
        }
        const entry = { key, kind: item.kind, message: item.message, rows: item.rows, suggestion: item.suggestion, events: [event] }
        bySuggestion.set(key, entry)
        entries.push(entry)
      } else {
        entries.push({ key: `${event.scheduleId}|${item.kind}`, kind: item.kind, message: item.message, rows: item.rows, suggestion: null, events: [event] })
      }
    }
  }
  return entries
}

function unique(values) {
  return [...new Set(values.map((value) => String(value ?? '').trim()).filter(Boolean))]
}

/** Several rows compared on one field: same on all of them, different on some, or nothing to compare. */
function fieldState(values) {
  const known = values.filter((value) => value !== null && value !== undefined)
  if (!known.length) return 'none'
  return known.every(Boolean) ? 'same' : 'differs'
}

/**
 * A review side by side: the event and the Purchasing Log rows behind it, field by field, so the field that
 * holds the match back stands out. null for a run saved before the rows were kept with the review.
 */
export function reviewComparison(event, item) {
  const records = item?.records ?? []
  if (!records.length) return null
  const eventLots = event.lots ?? []
  const shared = new Set(records.flatMap((record) => record.compare?.sharedLots ?? []))
  const phase = [event.phaseCode ? `P${event.phaseCode}` : '', event.building ? `B${event.building}` : ''].filter(Boolean).join(' ')
  const jobState = fieldState(records.map((record) => record.compare?.job))
  const phaseState = fieldState(records.flatMap((record) => [record.compare?.phase, record.compare?.building]))
  const fields = [
    {
      key: 'community',
      label: 'Community',
      event: event.community,
      sheet: unique(records.map((record) => record.jobName)).join(' / ') || '—',
      state: fieldState(records.map((record) => record.compare?.community)),
    },
    {
      key: 'job',
      label: 'Job # and phase',
      event: `${event.jobCode}${phase ? ` · ${phase}` : ''}`,
      sheet: unique(records.map((record) => record.jobNumber)).join(' / ') || '—',
      state: jobState === 'differs' || phaseState === 'differs' ? 'differs' : jobState === 'none' && phaseState === 'none' ? 'none' : 'same',
    },
    {
      key: 'lots',
      label: 'Lots',
      event: eventLots.join(', '),
      sheet: unique(records.map((record) => record.lots)).join(' / ') || '—',
      state: shared.size ? 'same' : 'differs',
    },
  ]
  const googleLines = event.google?.googleLines ?? null
  const inGoogle = googleLines
    ? unique(records.map((record) => record.poNumber)).filter((po) => googleLines.some((line) => line.includes(`PO# ${po} `)))
    : null
  return {
    fields,
    sharedLots: eventLots.filter((lot) => shared.has(lot)),
    eventLots,
    records,
    /** PO numbers of these rows that Google already shows on the event; null when Google was not read. */
    inGoogle,
    poNumbers: unique(records.map((record) => record.poNumber)),
  }
}

/** What approving a suggestion means, in words, for the confirmation dialog. */
export function describeSuggestion(suggestion, event) {
  const where = event ? `${event.community} · job ${event.jobCode}` : 'this Job'
  if (suggestion.aliasType === 'COMMUNITY') {
    return `From now on, Purchasing Log rows named "${suggestion.sheetValue}" count as ${where}, still matched by job number, phase and lots.`
  }
  const phase = event ? `phase ${event.phaseCode}${event.building ? ` building ${event.building}` : ''}` : 'this Phase'
  return `From now on, Purchasing Log rows with Job # "${suggestion.sheetValue}" count as ${where} ${phase}, still matched by lots.`
}

/** A saved correction for the Corrections tab. */
export function describeAlias(alias) {
  const job = alias.job ? `${alias.job.community} · job ${alias.job.code}` : `Job ${alias.job_id}`
  if (alias.alias_type === 'COMMUNITY') return { what: 'Community name', app: job, sheet: alias.sheet_value }
  const phase = alias.phase ? ` · P${alias.phase.code}${alias.phase.building ? ` B${alias.phase.building}` : ''}` : ''
  return { what: 'Job # for a Phase', app: `${job}${phase}`, sheet: alias.sheet_value }
}

/** DM Vendor-Date Gaps are listed in one table per vendor. */
export function gapsByVendor(gaps) {
  const groups = new Map()
  for (const gap of gaps ?? []) {
    const vendor = gap.vendor || 'No vendor'
    const list = groups.get(vendor) ?? []
    list.push(gap)
    groups.set(vendor, list)
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([vendor, rows]) => ({ vendor, rows }))
}

export function reportCount(result, key) {
  return result?.exceptions?.[key]?.length ?? 0
}

// ---------------------------------------------------------------------------------------------------------
// The page's sections and its overview (Today).

/** The sections of the page, in the order of the side navigation. */
export const SECTIONS = [
  { key: 'today', label: 'Today' },
  { key: 'review', label: 'Review' },
  { key: 'events', label: 'Events' },
  { key: 'reports', label: 'Reports' },
  { key: 'setup', label: 'Setup' },
  { key: 'history', label: 'History' },
]

export function sectionKey(value) {
  return SECTIONS.some((section) => section.key === value) ? value : 'today'
}

/** How an event stands for the overview: on track, waiting for review, or with no Purchasing Log record. */
export function eventState(event) {
  if (event.status === 'MISSING') return 'missing'
  if (waitsForReview(event)) return 'review'
  return 'ok'
}

function addDay(day, days) {
  const [year, month, date] = day.split('-').map(Number)
  const next = new Date(Date.UTC(year, month - 1, date + days))
  return next.toISOString().slice(0, 10)
}

/**
 * The installation runway: every day from the run's day to the end of its 21-day window, with the events of
 * the window on it and how many are on track, wait for review or have no record.
 */
export function runwayDays(result) {
  if (!result?.today || !result?.windowEnd) return []
  const byDay = new Map()
  for (const event of result.events ?? []) {
    if (!event.inWindow) continue
    byDay.set(event.date, [...(byDay.get(event.date) ?? []), event])
  }
  const days = []
  for (let day = result.today; day <= result.windowEnd; day = addDay(day, 1)) {
    const events = byDay.get(day) ?? []
    const [year, month, date] = day.split('-').map(Number)
    const weekday = new Date(Date.UTC(year, month - 1, date)).getUTCDay()
    days.push({
      day,
      weekday: WEEKDAYS[weekday],
      date,
      month,
      weekend: weekday === 0 || weekday === 6,
      events,
      ok: events.filter((event) => eventState(event) === 'ok').length,
      review: events.filter((event) => eventState(event) === 'review').length,
      missing: events.filter((event) => eventState(event) === 'missing').length,
    })
    if (days.length > 60) break
  }
  return days
}

/** Events grouped by their day, in date order. */
export function eventsByDay(events) {
  const groups = new Map()
  for (const event of events ?? []) groups.set(event.date, [...(groups.get(event.date) ?? []), event])
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, list]) => ({ day, events: list }))
}

/** The lines of an event in short: category, PO and whether it is complete. */
export function lineChips(event) {
  return (event.lines ?? []).map((line) => ({
    key: `${line.poNumber}-${line.display}`,
    label: `${line.display} ${line.poNumber}`,
    complete: line.status === 'COMPLETE',
  }))
}

/**
 * What needs someone today, most urgent first, leaving out what is at zero. Each item says where to go:
 * a section, and for a report which one.
 */
export function attentionItems(result) {
  if (!result) return []
  const exceptions = result.exceptions ?? {}
  const count = (key) => (exceptions[key] ?? []).length
  const reviews = reviewEntries(result).filter((entry) => entry.kind !== 'PO_NOT_CONFIRMED').length
  const differing = (result.events ?? []).filter((event) => event.inWindow && differsFromGoogle(event)).length
  const items = [
    { key: 'lateMaterial', count: count('lateMaterial'), tone: 'error', section: 'reports', report: 'lateMaterial',
      label: (n) => `${n} late material ${n === 1 ? 'line' : 'lines'}`, hint: 'Delivered after the event, or overdue from the vendor.' },
    { key: 'possibleLatePos', count: count('possibleLatePos'), tone: 'error', section: 'reports', report: 'possibleLatePos',
      label: (n) => `${n} possible late ${n === 1 ? 'PO' : 'POs'}`, hint: 'Delivered 1 or 2 days before an installation this week.' },
    { key: 'activeBackOrders', count: count('activeBackOrders'), tone: 'warning', section: 'reports', report: 'activeBackOrders',
      label: (n) => `${n} active back ${n === 1 ? 'order' : 'orders'}`, hint: 'Missing items still open on POs of the next 21 days.' },
    { key: 'review', count: reviews, tone: 'warning', section: 'review',
      label: (n) => `${n} ${n === 1 ? 'match' : 'matches'} to review`, hint: 'Rows the PO Check would not match on its own.' },
    { key: 'missingRecords', count: count('missingRecords'), tone: 'warning', section: 'reports', report: 'missingRecords',
      label: (n) => `${n} ${n === 1 ? 'event' : 'events'} without a Purchasing Log record`, hint: 'No row in any material for the job, phase and lots.' },
    { key: 'missingVendorDates', count: count('missingVendorDates'), tone: 'warning', section: 'reports', report: 'missingVendorDates',
      label: (n) => `${n} ${n === 1 ? 'PO' : 'POs'} without a vendor date`, hint: 'Open POs whose Vendor Date is blank or not a date.' },
    { key: 'dmVendorDateGaps', count: count('dmVendorDateGaps'), tone: 'info', section: 'reports', report: 'dmVendorDateGaps',
      label: (n) => `${n} DM ${n === 1 ? 'delivery' : 'deliveries'} 14 or more days early`, hint: 'With the recommended delivery date.' },
    { key: 'differing', count: differing, tone: 'info', section: 'events', filter: 'differing',
      label: (n) => `${n} ${n === 1 ? 'event' : 'events'} whose lines differ from Google`, hint: 'Compared with what Google Calendar shows now.' },
  ]
  return items.filter((item) => item.count > 0).map((item) => ({ ...item, label: item.label(item.count) }))
}
