// Monitoring of the scheduled Customer Service tasks, part M3 (30 Nov 2026; plan in
// docs/customer-service-monitoring-plan.md). The Edge Functions record their last good run
// and their last error in service_automation_runs (part M2). This decides which tasks are
// late and describes the automatic emails that failed, for the notice above the four tabs
// (P2) and the request view (P3).
import { formatLongDate, getCustomerServiceClock } from './dates.js'
import { formatCaliforniaDateTime } from './proposalAnswers.js'

// P1 (27 Nov 2026): a bit more than two missed runs, so one stray error does not warn.
// impact: what stops happening, in words the coordinator reads (30 Nov 2026).
export const automationTasks = {
  APPOINTMENT_TRANSITIONS: {
    label: 'Working / Completed updates', every: 'every minute', marginMinutes: 10,
    impact: 'visits are not moving to Working and Completed on their own',
  },
  EMAIL_PHOTOS: {
    label: 'Email photos', every: 'every minute', marginMinutes: 30,
    impact: 'photos from new Builder emails are not being added to their requests',
  },
  PROPOSAL_REMINDERS: {
    label: 'Proposal reminders', every: 'every 15 minutes', marginMinutes: 45,
    impact: 'customers are not getting the 24-hour reminder, and the 48-hour notices are not going out',
  },
  VISIT_REMINDERS: {
    label: 'Visit reminders', every: 'every 15 minutes', marginMinutes: 45,
    impact: 'customers are not getting the reminder of their visit',
  },
  TRAVEL_CHECK: {
    label: 'Traffic check', every: 'once a day', marginMinutes: 26 * 60,
    impact: 'travel times for the next business day are not being checked',
  },
}

// P3: the automatic emails that failed in the last 7 days.
export const failedEmailDays = 7

const timeOf = (value) => {
  const time = Date.parse(value ?? '')
  return Number.isFinite(time) ? time : null
}

// The tasks without a good run within their margin. A task that never recorded one counts
// from when its monitoring started (the row's created_at). Its last error shows only when
// it came after the last good run; an older one was already followed by a good run.
export function lateAutomationTasks(runs, now = new Date()) {
  return (runs ?? []).flatMap((run) => {
    const task = automationTasks[run.job]
    if (!task) return []
    const success = timeOf(run.last_success_at)
    const since = success ?? timeOf(run.created_at)
    if (since === null || now.getTime() - since <= task.marginMinutes * 60_000) return []
    const failure = timeOf(run.last_failure_at)
    const error = failure !== null && (success === null || failure > success) && run.last_error
      ? { at: run.last_failure_at, message: run.last_error }
      : null
    return [{ job: run.job, ...task, lastSuccessAt: success === null ? null : run.last_success_at, error }]
  })
}

// What the coordinator reads first, e.g. "Visit reminders: customers are not getting the
// reminder of their visit."
export function lateTaskImpact(task) {
  return `${task.label}: ${task.impact}.`
}

// The technical detail under "Details", e.g. "Visit reminders: last good run Mon, Nov 30,
// 3:00 PM; it runs every 15 minutes. Last error (Mon, Nov 30, 3:15 PM): Microsoft 365
// answered AUTH_FAILED."
export function lateTaskText(task) {
  const last = task.lastSuccessAt
    ? `last good run ${formatCaliforniaDateTime(task.lastSuccessAt)}`
    : 'no good run recorded yet'
  const cause = task.error
    ? `Last error (${formatCaliforniaDateTime(task.error.at)}): ${task.error.message}`
    : 'No error was recorded, so the task may not be starting.'
  return `${task.label}: ${last}; it runs ${task.every}. ${cause}`
}

// Plan v2 step 1.8 (2 Dec 2026): the holiday list (service_holidays) is entered a few years
// at a time. Due dates, proposals and reminders treat a day past its last holiday as a
// business day, so ADMIN is warned once less than a year of holidays is left. An empty list
// is not judged: it is also what a failed read gives.
export const holidayListWarningDays = 365

export function holidayListStatus(holidays, now = new Date()) {
  const last = (holidays ?? []).map((holiday) => holiday?.date).filter((date) => /^\d{4}-\d{2}-\d{2}$/u.test(date ?? ''))
    .sort().at(-1)
  if (!last) return null
  const limit = new Date(now.getTime() + holidayListWarningDays * 86_400_000).toISOString().slice(0, 10)
  return { lastDate: last, endsSoon: last < limit }
}

// Plan v2 step 1.7 (3 Dec 2026): the Microsoft 365 key (MS365_CLIENT_SECRET) expires on the
// date Azure shows, entered by hand in service_scheduling_settings. When it expires, emails
// stop importing and sending at once, so ADMIN is warned 30 days before. Days count in
// California; the expiry day itself still warns, the day after is an error.
export const microsoftKeyWarningDays = 30

export function microsoftKeyStatus(expiresOn, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(expiresOn ?? '')) return { state: 'NOT_RECORDED', expiresOn: null, daysLeft: null }
  const daysLeft = Math.round((Date.parse(expiresOn) - Date.parse(getCustomerServiceClock(now).date)) / 86_400_000)
  const state = daysLeft < 0 ? 'EXPIRED' : daysLeft <= microsoftKeyWarningDays ? 'ENDS_SOON' : 'OK'
  return { state, expiresOn, daysLeft }
}

// What ADMIN reads, e.g. "The Microsoft 365 key expires on Jan 21, 2027 (in 19 days)…".
export function microsoftKeyText(key) {
  const renew = 'create a new one in Azure, update MS365_CLIENT_SECRET in Supabase and record the new expiry date in service_scheduling_settings'
  if (!key || key.state === 'NOT_RECORDED') {
    return 'The Microsoft 365 key\'s expiry date is not recorded. Record it in service_scheduling_settings to be warned '
      + `${microsoftKeyWarningDays} days before.`
  }
  const date = formatLongDate(key.expiresOn)
  if (key.state === 'EXPIRED') return `The Microsoft 365 key expired on ${date}: emails are not being imported or sent. To fix it, ${renew}.`
  if (key.state === 'OK') return `The Microsoft 365 key expires on ${date}.`
  const when = key.daysLeft === 0 ? 'today' : key.daysLeft === 1 ? 'tomorrow' : `in ${key.daysLeft} days`
  return `The Microsoft 365 key expires on ${date} (${when}). Before then, ${renew}: when it expires, emails stop importing and sending.`
}

// The status chip in the header (decided 30 Nov 2026, replacing the notices above the
// tabs). ADMIN sees the automatic processes, the Outlook connection, the holiday list, the
// Microsoft 365 key and the automatic emails that failed; SCHEDULING only those emails, the
// part a coordinator acts on by calling the customer. SCHEDULING sees no chip while nothing
// failed.
export function systemStatus({
  role, runs, outlookIssue = false, failedEmails = [], holidays = [], microsoftKeyExpiresOn = null,
}, now = new Date()) {
  const admin = role === 'ADMIN'
  const late = admin ? lateAutomationTasks(runs, now) : []
  const outlook = admin && Boolean(outlookIssue)
  const emails = failedEmails ?? []
  const holidayList = admin ? holidayListStatus(holidays, now) : null
  const holidaysEnding = Boolean(holidayList?.endsSoon)
  const microsoftKey = admin ? microsoftKeyStatus(microsoftKeyExpiresOn, now) : null
  const keyExpired = microsoftKey?.state === 'EXPIRED'
  const keyEnding = microsoftKey?.state === 'ENDS_SOON'
  const issues = late.length + (outlook ? 1 : 0) + emails.length + (holidaysEnding ? 1 : 0)
    + (keyExpired || keyEnding ? 1 : 0)
  const emailLabel = `${emails.length} automatic ${emails.length === 1 ? 'email' : 'emails'} failed`
  return {
    admin,
    late,
    outlook,
    emails,
    holidayList,
    microsoftKey,
    issues,
    severity: late.length || outlook || keyExpired ? 'error'
      : emails.length || holidaysEnding || keyEnding ? 'warning' : 'success',
    label: !admin ? emailLabel : issues ? `${issues} ${issues === 1 ? 'issue' : 'issues'}` : 'All systems OK',
    visible: admin || emails.length > 0,
  }
}

const emailLabels = {
  CUSTOMER_CONFIRMATION: 'Confirmation to the customer',
  APPOINTMENT_PROPOSAL: 'Proposal to the customer',
  VISIT_MOVED: 'Visit moved email',
  VISIT_CANCELLED: 'Visit cancelled email',
}
const noticeLabels = {
  BUILDER_CALL: 'Call-the-Builder notice to the coordinator',
  DAYS_PASSED: 'Days passed notice to the coordinator',
}

// What the email was, from its communication type and the kind in its metadata.
export function failedEmailLabel(type, kind) {
  if (type === 'REMINDER') return kind === 'VISIT' ? 'Visit reminder' : 'Proposal reminder'
  if (type === 'COORDINATOR_NOTICE') return noticeLabels[kind] ?? 'Notice to the coordinator'
  return emailLabels[type] ?? 'Email'
}

// The reminders and coordinator notices sent on their own keep a record of their own,
// with retries and Resend (plan v2 step 1.3, service_reminder_deliveries).
const reminderLabels = {
  PROPOSAL_INVITATION: 'Proposal invitation',
  PROPOSAL_REMINDER: 'Proposal reminder',
  VISIT_REMINDER: 'Visit reminder',
  ...noticeLabels,
}

// True for an email that service_reminder_deliveries tracks: its failed attempts in
// service_communications are not listed, only the reminder's final result.
// A proposal invitation the server sent again is tracked too (step 1.4).
export function isTrackedReminder(type, kind) {
  return type === 'REMINDER' || type === 'APPOINTMENT_PROPOSAL' || (type === 'COORDINATOR_NOTICE' && kind in noticeLabels)
}

// Rows of service_communications that failed and were sent by the server (no created_by).
export function toFailedEmails(rows) {
  return (rows ?? []).map((row) => ({
    id: `email-${row.id}`,
    requestId: row.request_id,
    label: failedEmailLabel(row.communication_type, row.kind),
    at: row.occurred_at,
    message: row.error_message ?? '',
  }))
}

// Reminders that failed for good: each one can be resent (deliveryId). A failed invitation
// already closed its proposal and released the days (step 1.4): a new proposal is sent
// instead, so it has no Resend.
export function toFailedReminders(rows) {
  return (rows ?? []).map((row) => {
    const invitation = row.kind === 'PROPOSAL_INVITATION'
    return {
      id: `reminder-${row.id}`,
      deliveryId: invitation ? null : row.id,
      requestId: row.request_id,
      label: reminderLabels[row.kind] ?? 'Reminder',
      at: row.failed_at,
      message: invitation
        ? `${row.last_error ?? 'It was not sent.'} The proposal was cancelled and its days released: send a new one.`
        : row.last_error ?? '',
    }
  })
}

// The emails of one request, for its read-only history (plan v2 step 1.3): what each one
// was, whether it went out, when, and why it failed. Retried attempts show one by one.
export function toEmailHistory(rows) {
  return (rows ?? []).map((row) => ({
    id: row.id,
    label: failedEmailLabel(row.communication_type, row.kind),
    sent: row.status === 'SENT',
    at: row.occurred_at,
    message: row.status === 'SENT' ? '' : row.error_message ?? '',
    byCoordinator: Boolean(row.created_by),
  }))
}

// e.g. "Visit reminder · sent Mon, Nov 30, 3:15 PM" or "Visit reminder · failed Mon, Nov 30,
// 3:00 PM. Microsoft 365 is busy…"
export function emailHistoryText(email) {
  const what = `${email.label} · ${email.sent ? 'sent' : 'failed'} ${formatCaliforniaDateTime(email.at)}`
  return email.message ? `${what}. ${email.message}` : what
}

// Every failed automatic email, newest first.
export function mergeFailedEmails(reminders, emails) {
  return [...reminders, ...emails].sort((left, right) => String(right.at).localeCompare(String(left.at)))
}

// The emails of one request, newest first as they were read.
export function failedEmailsOfRequest(failedEmails, requestId) {
  return (failedEmails ?? []).filter((email) => String(email.requestId) === String(requestId))
}

// e.g. "CS-3404: Visit reminder failed Mon, Nov 30, 3:00 PM. Microsoft 365 rejected the email."
export function failedEmailText(email, folio = '') {
  const what = `${folio ? `${folio}: ` : ''}${email.label} failed ${formatCaliforniaDateTime(email.at)}.`
  return email.message ? `${what} ${email.message}` : what
}
