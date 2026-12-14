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
  // M6 (7 Dec 2026): the Outlook sync and the email import record their runs too. The
  // import runs only when an email is waiting, so a quiet inbox is not late: it shows only
  // when its last run failed (marginMinutes null).
  EMAIL_SYNC: {
    label: 'Outlook sync', every: 'every minute', marginMinutes: 15,
    impact: 'new Builder emails are not being read from Outlook', email: true,
  },
  EMAIL_IMPORTS: {
    label: 'Email import', every: 'when an email is waiting', marginMinutes: null,
    impact: 'new Builder emails are not being turned into requests', email: true,
  },
  // Finding 4 (8 Dec 2026): the nightly cleanup of files without an owner. Its last good run
  // also says what it removed (resultText).
  FILE_CLEANUP: {
    label: 'File cleanup', every: 'every night', marginMinutes: 26 * 60,
    impact: 'files of requests and emails deleted by hand are not being removed from storage',
    resultText: fileCleanupResultText,
  },
}

// What the last file cleanup did, e.g. "It removed 80 files without an owner."
function fileCleanupResultText(result) {
  const count = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0)
  const removed = count(result?.removed)
  const notRemoved = count(result?.notRemoved)
  const files = (total) => `${total} ${total === 1 ? 'file' : 'files'}`
  const parts = [removed ? `It removed ${files(removed)} without an owner.` : 'There were no files without an owner.']
  if (notRemoved) parts.push(`${files(notRemoved)} could not be removed and will be tried again.`)
  if (result?.more === true) parts.push('More remain for the next night.')
  return parts.join(' ')
}

// P3: the automatic emails that failed in the last 7 days.
export const failedEmailDays = 7
// How many failed emails and emails sent today the status check lists. One more is read, to say
// when there are more than it lists (finding H-18, 14 Dec 2026).
export const failedEmailsShown = 50
export const sentTodayShown = 100

const timeOf = (value) => {
  const time = Date.parse(value ?? '')
  return Number.isFinite(time) ? time : null
}

// The tasks without a good run within their margin. A task that never recorded one counts
// from when its monitoring started (the row's created_at). Its last error shows only when
// it came after the last good run; an older one was already followed by a good run.
// A task without a margin (the email import) shows only while its last run failed. While
// the automatic Outlook import is paused (emailPaused), its tasks are not judged.
export function lateAutomationTasks(runs, now = new Date(), { emailPaused = false } = {}) {
  return (runs ?? []).flatMap((run) => {
    const task = automationTasks[run.job]
    if (!task || (emailPaused && task.email)) return []
    const success = timeOf(run.last_success_at)
    const failure = timeOf(run.last_failure_at)
    const failedLast = failure !== null && (success === null || failure > success) && Boolean(run.last_error)
    if (task.marginMinutes === null) {
      if (!failedLast) return []
    } else {
      const since = success ?? timeOf(run.created_at)
      if (since === null || now.getTime() - since <= task.marginMinutes * 60_000) return []
    }
    const error = failedLast ? { at: run.last_failure_at, message: run.last_error } : null
    return [{ job: run.job, ...task, lastSuccessAt: success === null ? null : run.last_success_at, error }]
  })
}

// Every task's last good run, for the details of the System status (M6, 7 Dec 2026), e.g.
// "Outlook sync: last good run Mon, Dec 7, 9:15 AM." A task with resultText adds what that
// run did.
export function automationRunLines(runs) {
  const byJob = new Map((runs ?? []).map((run) => [run.job, run]))
  return Object.entries(automationTasks).flatMap(([job, task]) => {
    const run = byJob.get(job)
    if (!run) return []
    return [{
      job,
      text: run.last_success_at
        ? [
          `${task.label}: last good run ${formatCaliforniaDateTime(run.last_success_at)}.`,
          task.resultText?.(run.last_result),
        ].filter(Boolean).join(' ')
        : `${task.label}: no good run recorded yet.`,
    }]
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
// Microsoft 365 key and the automatic emails that failed; the rest of the Customer Service team
// only those emails, the part a coordinator acts on by calling the customer, and no chip while
// nothing failed.
// failedEmailsMore: more emails failed than the ones listed (H-18).
export function systemStatus({
  role, runs, outlookIssue = false, failedEmails = [], failedEmailsMore = false, holidays = [], microsoftKeyExpiresOn = null,
  emailPaused = false,
}, now = new Date()) {
  const admin = role === 'ADMIN'
  const late = admin ? lateAutomationTasks(runs, now, { emailPaused }) : []
  const outlook = admin && Boolean(outlookIssue)
  const emails = failedEmails ?? []
  const holidayList = admin ? holidayListStatus(holidays, now) : null
  const holidaysEnding = Boolean(holidayList?.endsSoon)
  const microsoftKey = admin ? microsoftKeyStatus(microsoftKeyExpiresOn, now) : null
  const keyExpired = microsoftKey?.state === 'EXPIRED'
  const keyEnding = microsoftKey?.state === 'ENDS_SOON'
  const issues = late.length + (outlook ? 1 : 0) + emails.length + (holidaysEnding ? 1 : 0)
    + (keyExpired || keyEnding ? 1 : 0)
  const emailLabel = failedEmailsMore ? `More than ${emails.length} automatic emails failed`
    : `${emails.length} automatic ${emails.length === 1 ? 'email' : 'emails'} failed`
  return {
    admin,
    late,
    outlook,
    emails,
    emailsMore: Boolean(failedEmailsMore) && emails.length > 0,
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
  APPOINTMENT_PROPOSAL: 'Proposal invitation',
  VISIT_MOVED: 'Visit moved email',
  VISIT_CANCELLED: 'Visit cancelled email',
}
const noticeLabels = {
  BUILDER_CALL: 'Call-the-Builder notice to the coordinator',
  DAYS_PASSED: 'Days passed notice to the coordinator',
  CUSTOMER_PICKED_DAY: 'Customer-picked day notice to the coordinator',
  CALL_CUSTOMER: 'Call-the-customer notice to the coordinator',
  PICKED_DAY_SOON: 'Picked day not approved notice to the coordinator',
  PICKED_DAY_STARTED: 'Picked day started notice to the coordinator',
}

// The Emails window (10 Dec 2026): each email's short name for its list, where the group already
// says which visit or proposal it is about, and what it is, shown once it is chosen.
const emailGuide = {
  PROPOSAL_INVITATION: ['Invitation',
    'The proposal to the customer: the days offered, with buttons to accept one or say none of them works.'],
  PROPOSAL_REMINDER: ['Proposal reminder', 'Goes to the customer 24 hours after the invitation when they have not answered yet.'],
  VISIT_REMINDER: ['Visit reminder',
    'Goes to the customer the business day before the visit, from 3:00 PM, with its day and arrival window.'],
  CUSTOMER_CONFIRMATION: ['Confirmation', 'Confirms the visit to the customer, with its day and arrival window.'],
  VISIT_MOVED: ['Visit moved', 'Tells the customer the new day and arrival window of their visit.'],
  VISIT_CANCELLED: ['Visit cancelled', 'Tells the customer their visit was cancelled.'],
  BUILDER_CALL: ['Call the Builder',
    "To the coordinator who sent the proposal: 48 hours passed without an answer, so call the Builder's superintendent."],
  DAYS_PASSED: ['Days passed', 'To the coordinator who sent the proposal: every offered day started without an answer from the customer.'],
  CUSTOMER_PICKED_DAY: ['Customer picked a day',
    'To the coordinator who sent the proposal: the customer picked another day on the proposal page. It stays held until it is approved or replaced.'],
  CALL_CUSTOMER: ['Call the customer', 'To the coordinator who sent the proposal: the customer asked for a call on the proposal page.'],
  PICKED_DAY_SOON: ['Picked day not approved',
    'To the coordinator who sent the proposal: the day the customer picked is the next business day and is still not approved.'],
  PICKED_DAY_STARTED: ['Picked day started',
    'To the coordinator who sent the proposal: the arrival window of the day the customer picked started and it is still not approved.'],
}
const emailKeyOf = (type, kind) => (type === 'REMINDER' ? kind === 'VISIT' ? 'VISIT_REMINDER' : 'PROPOSAL_REMINDER'
  : type === 'APPOINTMENT_PROPOSAL' ? 'PROPOSAL_INVITATION'
    : type === 'COORDINATOR_NOTICE' ? kind : type)
const guideOf = (key, label) => ({ shortLabel: emailGuide[key]?.[0] ?? label, about: emailGuide[key]?.[1] ?? '' })

// What the email was, from its communication type and the kind in its metadata.
export function failedEmailLabel(type, kind) {
  if (type === 'REMINDER') return kind === 'VISIT' ? 'Visit reminder' : 'Proposal reminder'
  if (type === 'COORDINATOR_NOTICE') return noticeLabels[kind] ?? 'Notice to the coordinator'
  return emailLabels[type] ?? 'Email'
}

// Every email Customer Service sends keeps a record of its own, with retries and Resend
// (service_reminder_deliveries): the reminders and coordinator notices sent on their own
// (plan v2 step 1.3), the invitations (step 1.4), and since M1 (7 Dec 2026) the emails sent
// when someone acts and the picked-day notices (M2). Only its final result is listed, never
// an attempt that was tried again.
const reminderLabels = {
  PROPOSAL_INVITATION: 'Proposal invitation',
  PROPOSAL_REMINDER: 'Proposal reminder',
  VISIT_REMINDER: 'Visit reminder',
  ...emailLabels,
  ...noticeLabels,
}

// Emails that failed for good: each one can be resent (deliveryId). A failed invitation
// already closed its proposal and released the days (step 1.4): a new proposal is sent
// instead, so it has no Resend.
export function toFailedReminders(rows) {
  return (rows ?? []).map((row) => {
    const invitation = row.kind === 'PROPOSAL_INVITATION'
    const label = reminderLabels[row.kind] ?? 'Reminder'
    return {
      id: `reminder-${row.id}`,
      deliveryId: invitation ? null : row.id,
      // Which email it is: the visit of a visit reminder, so its Calendar card finds it (H-17).
      kind: row.kind,
      targetId: row.target_id ?? null,
      requestId: row.request_id,
      label,
      ...guideOf(row.kind, label),
      at: row.failed_at,
      message: invitation
        ? `${row.last_error ?? 'It was not sent.'} The proposal was cancelled and its days released: send a new one.`
        : row.last_error ?? '',
    }
  })
}

// The emails of one request, for its history (plan v2 step 1.3): what each one was, whether
// it went out, when, to whom and why it failed. Retried attempts show one by one. Since 10 Dec
// 2026 each one also says which email it is (type, proposal or visit), for Resend, and who
// sent it again when a coordinator did.
export function toEmailHistory(rows) {
  return (rows ?? []).map((row) => ({
    id: row.id,
    label: failedEmailLabel(row.communication_type, row.kind),
    ...guideOf(emailKeyOf(row.communication_type, row.kind), failedEmailLabel(row.communication_type, row.kind)),
    sent: row.status === 'SENT',
    at: row.occurred_at,
    message: row.status === 'SENT' ? '' : row.error_message ?? '',
    byCoordinator: Boolean(row.created_by),
    type: row.communication_type,
    visit: row.kind === 'VISIT',
    appointmentId: row.appointment_id ?? null,
    proposalId: row.proposal_id ?? null,
    recipient: row.recipient ?? '',
    resentBy: row.resent_by ?? '',
    subject: row.subject ?? '',
    text: row.body ?? '',
    sender: row.sender ?? '',
  }))
}

// e.g. "Visit reminder · sent Mon, Nov 30, 3:15 PM to name@example.com", "Visit reminder ·
// sent again by Anelda Thu, Dec 10, 4:02 PM to …" or "Visit reminder · failed Mon, Nov 30,
// 3:00 PM. Microsoft 365 is busy…"
export function emailHistoryText(email) {
  const how = email.sent ? 'sent' : 'failed'
  const what = `${email.label} · ${email.resentBy ? `${how === 'sent' ? 'sent again' : 'sending again failed'} by ${email.resentBy}` : how}`
    + ` ${formatCaliforniaDateTime(email.at)}${email.recipient ? ` to ${email.recipient}` : ''}`
  return email.message ? `${what}. ${email.message}` : what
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

// Every email that went out to a customer today (email review, 10 Dec 2026, decisions D3 and
// D4; since the same day it lists what someone sent too, so the count matches what went out),
// for the "Emails today" chip, newest first. by says who sent it: "Automatic" for the reminders,
// the confirmation after a customer accepted a day on the proposal page and a retry; otherwise
// the person. rows: service_communications sent today, with request.folio,
// appointment.accepted_via and author.name (null when RLS hides another user: then the name of a
// resend or the mailbox it left from). Each one is { id, requestId, folio, at, label, note,
// recipient, by }.
export function toSentToday(rows) {
  return (rows ?? []).map((row) => {
    const key = emailKeyOf(row.communication_type, row.kind)
    const automatic = !row.created_by
    const accepted = automatic && key === 'CUSTOMER_CONFIRMATION' && row.appointment?.accepted_via === 'CUSTOMER_LINK'
    const label = accepted ? 'Customer accepted a day' : emailGuide[key]?.[0] ?? failedEmailLabel(row.communication_type, row.kind)
    const note = !automatic ? ''
      : accepted ? 'They chose it on the proposal page; the confirmation went out.'
        : key === 'PROPOSAL_REMINDER' ? 'The customer has not answered the proposal yet.'
          : key === 'VISIT_REMINDER' ? 'The visit details, the business day before the visit.'
            : 'It went out on its own after the first try failed.'
    const name = row.author?.name || row.resent_by || row.sender || 'a coordinator'
    // Another reminder is a first send of its own; any other email sent from the Emails window
    // or the visit card is a resend.
    const by = automatic ? 'Automatic'
      : row.resent_by && key !== 'PROPOSAL_REMINDER' ? `Sent again by ${name}` : `Sent by ${name}`
    return {
      id: row.id,
      requestId: row.request_id,
      folio: row.request?.folio ?? '',
      at: row.occurred_at,
      label,
      note,
      recipient: row.recipient ?? '',
      by,
    }
  })
}
