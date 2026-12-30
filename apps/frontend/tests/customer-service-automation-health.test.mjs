import test from 'node:test'
import assert from 'node:assert/strict'
import {
  automationTasks,
  emailHistoryText,
  failedEmailLabel,
  failedEmailsOfRequest,
  failedEmailText,
  lateAutomationTasks,
  lateTaskImpact,
  lateTaskText,
  holidayListStatus,
  microsoftKeyStatus,
  microsoftKeyText,
  systemStatus,
  toEmailHistory,
  toFailedReminders,
  withoutResolvedInvitations,
} from '../src/features/customer-service/utils/automationHealth.js'
import { loadAutomationHealth } from '../src/features/customer-service/services/customerServiceAutomationHealth.js'

// Mon, Nov 30 2026, 4:00 PM in California.
const now = new Date('2026-12-01T00:00:00Z')
const minutesAgo = (minutes) => new Date(now.getTime() - minutes * 60_000).toISOString()
const run = (job, values = {}) => ({
  job, last_success_at: null, last_failure_at: null, last_error: null, created_at: '2026-11-27T20:00:00Z', ...values,
})

test('each task is late only after its margin without a good run (P1)', () => {
  const lateJobs = (runs) => lateAutomationTasks(runs, now).map((task) => task.job)
  assert.deepEqual(lateJobs([
    run('APPOINTMENT_TRANSITIONS', { last_success_at: minutesAgo(10) }),
    run('EMAIL_PHOTOS', { last_success_at: minutesAgo(30) }),
    run('PROPOSAL_REMINDERS', { last_success_at: minutesAgo(45) }),
    run('VISIT_REMINDERS', { last_success_at: minutesAgo(44) }),
    run('TRAVEL_CHECK', { last_success_at: minutesAgo(26 * 60) }),
  ]), [])
  assert.deepEqual(lateJobs([
    run('APPOINTMENT_TRANSITIONS', { last_success_at: minutesAgo(11) }),
    run('EMAIL_PHOTOS', { last_success_at: minutesAgo(31) }),
    run('PROPOSAL_REMINDERS', { last_success_at: minutesAgo(46) }),
    run('VISIT_REMINDERS', { last_success_at: minutesAgo(46) }),
    run('TRAVEL_CHECK', { last_success_at: minutesAgo(26 * 60 + 1) }),
  ]), ['APPOINTMENT_TRANSITIONS', 'EMAIL_PHOTOS', 'PROPOSAL_REMINDERS', 'VISIT_REMINDERS', 'TRAVEL_CHECK'])
  assert.deepEqual(Object.keys(automationTasks).sort(),
    ['APPOINTMENT_TRANSITIONS', 'EMAIL_IMPORTS', 'EMAIL_PHOTOS', 'EMAIL_SYNC', 'FILE_CLEANUP', 'PROPOSAL_REMINDERS',
      'TRAVEL_CHECK', 'VISIT_REMINDERS'])
})

test('a task that never ran counts from when its monitoring started', () => {
  assert.deepEqual(lateAutomationTasks([run('TRAVEL_CHECK', { created_at: minutesAgo(60) })], now), [])
  const [late] = lateAutomationTasks([run('VISIT_REMINDERS', { created_at: minutesAgo(60) })], now)
  assert.equal(late.lastSuccessAt, null)
  // The coordinator reads first what stops happening; the detail stays under Details.
  assert.equal(lateTaskImpact(late), 'Visit reminders: customers are not getting the reminder of their visit.')
  assert.ok(Object.values(automationTasks).every((task) => task.impact && !task.impact.endsWith('.')))
  assert.equal(lateTaskText(late),
    'Visit reminders: no good run recorded yet; it runs every 15 minutes. No error was recorded, so the task may not be starting.')
  // Unknown tasks and rows without times are left out.
  assert.deepEqual(lateAutomationTasks([run('OLD_TASK'), run('EMAIL_PHOTOS', { created_at: null })], now), [])
})

test('the last error shows only when it came after the last good run', () => {
  const [late] = lateAutomationTasks([run('VISIT_REMINDERS', {
    last_success_at: '2026-11-30T23:00:00Z', last_failure_at: '2026-11-30T23:15:00Z',
    last_error: 'Microsoft 365 answered AUTH_FAILED.',
  })], new Date('2026-11-30T23:46:00Z'))
  assert.equal(lateTaskText(late), 'Visit reminders: last good run Mon, Nov 30, 3:00 PM; it runs every 15 minutes. '
    + 'Last error (Mon, Nov 30, 3:15 PM): Microsoft 365 answered AUTH_FAILED.')

  const [stale] = lateAutomationTasks([run('APPOINTMENT_TRANSITIONS', {
    last_success_at: minutesAgo(20), last_failure_at: minutesAgo(90), last_error: 'An old error that was followed by good runs.',
  })], now)
  assert.equal(stale.error, null)
})

test('the header status: ADMIN sees everything, SCHEDULING only the failed emails (30 Nov 2026)', () => {
  const lateRun = run('VISIT_REMINDERS', { last_success_at: minutesAgo(60) })
  const goodRun = run('EMAIL_PHOTOS', { last_success_at: minutesAgo(1) })
  const emails = toFailedReminders([{ id: 9, request_id: 3404, kind: 'VISIT_REMINDER', failed_at: minutesAgo(5) }])

  const ok = systemStatus({ role: 'ADMIN', runs: [goodRun] }, now)
  assert.deepEqual([ok.visible, ok.severity, ok.label, ok.issues], [true, 'success', 'Connect Outlook', 0])

  const admin = systemStatus({ role: 'ADMIN', runs: [lateRun, goodRun], outlookIssue: true, failedEmails: emails }, now)
  assert.deepEqual([admin.severity, admin.label, admin.late.length, admin.outlook], ['error', '3 issues', 1, true])
  assert.equal(systemStatus({ role: 'ADMIN', runs: [goodRun], failedEmails: emails }, now).severity, 'warning')

  // Anelda: no chip while nothing failed; the late process and Outlook are not hers.
  const quiet = systemStatus({ role: 'SCHEDULING', runs: [lateRun], outlookIssue: true }, now)
  assert.deepEqual([quiet.visible, quiet.issues, quiet.late.length, quiet.outlook], [false, 0, 0, false])
  const scheduling = systemStatus({ role: 'SCHEDULING', runs: [lateRun], failedEmails: emails }, now)
  assert.deepEqual([scheduling.visible, scheduling.severity, scheduling.label], [true, 'warning', '1 automatic email failed'])
  // The CUSTOMER_SERVICE role sees the same as Anelda (SCHEDULING with the personal access).
  assert.equal(systemStatus({ role: 'CUSTOMER_SERVICE', runs: [lateRun], outlookIssue: true }, now).visible, false)
  const service = systemStatus({ role: 'CUSTOMER_SERVICE', runs: [lateRun], outlookIssue: true, failedEmails: emails }, now)
  assert.deepEqual([service.visible, service.admin, service.late.length, service.outlook, service.label],
    [true, false, 0, false, '1 automatic email failed'])
})

test('failed emails say what they were', () => {
  assert.equal(failedEmailLabel('REMINDER', 'VISIT'), 'Visit reminder')
  assert.equal(failedEmailLabel('REMINDER', null), 'Proposal reminder')
  assert.equal(failedEmailLabel('COORDINATOR_NOTICE', 'BUILDER_CALL'), 'Call-the-Builder notice to the coordinator')
  assert.equal(failedEmailLabel('COORDINATOR_NOTICE', 'DAYS_PASSED'), 'Days passed notice to the coordinator')
  assert.equal(failedEmailLabel('CUSTOMER_CONFIRMATION', null), 'Confirmation to the customer')
  assert.equal(failedEmailLabel('SOMETHING_NEW', null), 'Email')

  const emails = toFailedReminders([
    { id: 9, request_id: 3404, kind: 'VISIT_REMINDER', failed_at: '2026-11-30T23:00:00Z',
      last_error: 'Microsoft 365 rejected the email. Check the customer\'s email address.' },
    { id: 8, request_id: 2022, kind: 'CUSTOMER_CONFIRMATION', failed_at: '2026-11-29T18:30:00Z', last_error: null },
  ])
  assert.equal(failedEmailText(emails[0], 'CS-3404'), 'CS-3404: Visit reminder failed Mon, Nov 30, 3:00 PM. '
    + 'Microsoft 365 rejected the email. Check the customer\'s email address.')
  assert.equal(failedEmailText(emails[1]), 'Confirmation to the customer failed Sun, Nov 29, 10:30 AM.')
  assert.deepEqual(failedEmailsOfRequest(emails, '3404').map((email) => email.id), ['reminder-9'])
  assert.deepEqual(failedEmailsOfRequest(emails, 1), [])
})

test('reminders that failed for good can be resent; their earlier attempts are not listed (plan v2 step 1.3)', () => {
  const [reminder] = toFailedReminders([{
    id: 41, kind: 'VISIT_REMINDER', target_id: 864, request_id: 3404, failed_at: '2026-11-30T23:30:00Z',
    last_error: 'Microsoft 365 is busy and did not take the email. It was tried 3 times.',
  }])
  assert.deepEqual(reminder, {
    id: 'reminder-41', deliveryId: 41, kind: 'VISIT_REMINDER', targetId: 864, requestId: 3404, label: 'Visit reminder',
    at: '2026-11-30T23:30:00Z',
    shortLabel: 'Visit reminder',
    about: 'Goes to the customer the business day before the visit, from 3:00 PM, with its day and arrival window.',
    message: 'Microsoft 365 is busy and did not take the email. It was tried 3 times.',
  })
  assert.equal(toFailedReminders([{ id: 42, kind: 'BUILDER_CALL', request_id: 1 }])[0].label,
    'Call-the-Builder notice to the coordinator')
  // M1 and M2 (7 Dec 2026): the emails sent when someone acts and the picked-day notices too.
  assert.deepEqual(toFailedReminders([
    { id: 50, kind: 'CUSTOMER_CONFIRMATION' }, { id: 51, kind: 'VISIT_MOVED' }, { id: 52, kind: 'VISIT_CANCELLED' },
    { id: 53, kind: 'CUSTOMER_PICKED_DAY' }, { id: 54, kind: 'CALL_CUSTOMER' }, { id: 55, kind: 'PICKED_DAY_SOON' },
    { id: 56, kind: 'PICKED_DAY_STARTED' }, { id: 57, kind: 'OFFERED_DAY_UNAVAILABLE' },
  ]).map((email) => [email.label, email.deliveryId]), [
    ['Confirmation to the customer', 50],
    ['Visit moved email', 51],
    ['Visit cancelled email', 52],
    ['Customer-picked day notice to the coordinator', 53],
    ['Call-the-customer notice to the coordinator', 54],
    ['Picked day not approved notice to the coordinator', 55],
    ['Picked day started notice to the coordinator', 56],
    ['Offered day not available notice to the coordinator', 57],
  ])
  assert.equal(failedEmailLabel('COORDINATOR_NOTICE', 'PICKED_DAY_SOON'), 'Picked day not approved notice to the coordinator')
  // A failed invitation closed its proposal (plan v2 step 1.4): no Resend, send a new one.
  const [invitation] = toFailedReminders([{
    id: 43, kind: 'PROPOSAL_INVITATION', request_id: 3390, failed_at: '2026-12-01T18:00:00Z', last_error: 'Rejected.',
  }])
  assert.equal(invitation.deliveryId, null)
  assert.equal(invitation.label, 'Proposal invitation')
  assert.equal(invitation.message, 'Rejected. The proposal was cancelled and its days released: send a new one.')
})

test('the request shows its emails, read-only, newest first as read', () => {
  const history = toEmailHistory([
    { id: 3, communication_type: 'REMINDER', kind: 'VISIT', status: 'SENT', occurred_at: '2026-11-30T23:15:00Z',
      error_message: null, created_by: null },
    { id: 2, communication_type: 'REMINDER', kind: 'VISIT', status: 'FAILED', occurred_at: '2026-11-30T23:00:00Z',
      error_message: 'Microsoft 365 is busy and did not take the email.', created_by: null },
    { id: 1, communication_type: 'CUSTOMER_CONFIRMATION', kind: null, status: 'SENT', occurred_at: '2026-11-27T18:02:00Z',
      error_message: null, created_by: 'coordinator' },
  ])
  assert.deepEqual(history.map(emailHistoryText), [
    'Visit reminder · sent Mon, Nov 30, 3:15 PM',
    'Visit reminder · failed Mon, Nov 30, 3:00 PM. Microsoft 365 is busy and did not take the email.',
    'Confirmation to the customer · sent Fri, Nov 27, 10:02 AM',
  ])
  assert.deepEqual(history.map((email) => email.byCoordinator), [false, false, true])
})

test('the monitor reads the runs, the emails that failed for good in the last 7 days and what went out on its own today', async () => {
  const calls = []
  const query = (table, data, error = null) => {
    const chain = {
      select: (columns) => { calls.push([table, 'select', columns]); return chain },
      eq: (...args) => { calls.push([table, 'eq', ...args]); return chain },
      neq: (...args) => { calls.push([table, 'neq', ...args]); return chain },
      is: (...args) => { calls.push([table, 'is', ...args]); return chain },
      gte: (...args) => { calls.push([table, 'gte', ...args]); return chain },
      order: (...args) => { calls.push([table, 'order', ...args]); return chain },
      limit: (...args) => { calls.push([table, 'limit', ...args]); return chain },
      then: (resolve) => resolve({ data, error }),
    }
    return chain
  }
  const tables = {
    service_automation_runs: [run('EMAIL_PHOTOS', { last_success_at: minutesAgo(1) })],
    service_reminder_deliveries: [
      { id: 41, kind: 'VISIT_REMINDER', request_id: 3404, failed_at: minutesAgo(10), last_error: 'z' },
      { id: 40, kind: 'CUSTOMER_CONFIRMATION', request_id: 3404, failed_at: minutesAgo(30), last_error: 'y' },
    ],
    // Email review (10 Dec 2026): every email that went out to a customer today.
    service_communications: [
      { id: 94, request_id: 2022, communication_type: 'CUSTOMER_CONFIRMATION', occurred_at: minutesAgo(2), created_by: 'victor',
        recipient: 'owner@example.com', kind: null, resent_by: 'Victor', sender: 'victor@valtriminc.com', author: null,
        request: { folio: 'CS-2022' }, appointment: { accepted_via: 'CUSTOMER_LINK' } },
      { id: 93, request_id: 2496, communication_type: 'REMINDER', occurred_at: minutesAgo(3), created_by: 'anelda',
        recipient: 'owner@example.com', kind: null, resent_by: 'Anelda', sender: 'acalvillo@valtriminc.com',
        author: { name: 'Anelda Calvillo' }, request: { folio: 'CS-2496' }, appointment: null },
      { id: 92, request_id: 4390, communication_type: 'CUSTOMER_CONFIRMATION', occurred_at: minutesAgo(5),
        recipient: 'owner@example.com', kind: null, request: { folio: 'CS-4390' }, appointment: { accepted_via: 'CUSTOMER_LINK' } },
      { id: 91, request_id: 3049, communication_type: 'REMINDER', occurred_at: minutesAgo(60),
        recipient: 'owner@example.com', kind: 'VISIT', request: { folio: 'CS-3049' }, appointment: { accepted_via: 'COORDINATOR' } },
      { id: 90, request_id: 2496, communication_type: 'REMINDER', occurred_at: minutesAgo(400),
        recipient: 'owner@example.com', kind: null, request: { folio: 'CS-2496' }, appointment: null },
      { id: 89, request_id: 2022, communication_type: 'VISIT_MOVED', occurred_at: minutesAgo(420),
        recipient: 'owner@example.com', kind: null, request: { folio: 'CS-2022' }, appointment: { accepted_via: 'COORDINATOR' } },
      { id: 88, request_id: 3404, communication_type: 'APPOINTMENT_PROPOSAL', occurred_at: minutesAgo(430), created_by: 'victor',
        recipient: 'owner@example.com', kind: null, sender: 'victor@valtriminc.com', author: null,
        request: { folio: 'CS-3404' }, appointment: null },
    ],
  }
  const client = { from: (table) => query(table, tables[table]) }
  const health = await loadAutomationHealth(client, now)
  // The chip judges the runs at this time, so a tab hidden for a while shows no false alarm.
  assert.equal(health.checkedAt, now.toISOString())
  assert.equal(health.runs.length, 1)
  assert.deepEqual(health.failedEmails.map((email) => [email.id, email.label, email.deliveryId ?? null]), [
    ['reminder-41', 'Visit reminder', 41],
    ['reminder-40', 'Confirmation to the customer', 40],
  ])
  const emailCalls = calls.filter(([table]) => table === 'service_reminder_deliveries').map(([, ...rest]) => rest)
  assert.deepEqual(emailCalls.slice(1), [
    ['eq', 'status', 'FAILED'],
    ['gte', 'failed_at', '2026-11-24T00:00:00.000Z'],
    ['order', 'failed_at', { ascending: false }],
    // One more than it lists, to say when there are more (H-18).
    ['limit', 51],
  ])
  assert.equal(health.failedEmailsMore, false)
  // The failed list comes from each email's own record; the email history is read for what
  // went out to customers since midnight in California (12:00 AM = 8:00 AM UTC), by anyone.
  const sentCalls = calls.filter(([table]) => table === 'service_communications').map(([, ...rest]) => rest)
  assert.deepEqual(sentCalls.slice(1), [
    ['eq', 'status', 'SENT'],
    ['neq', 'communication_type', 'COORDINATOR_NOTICE'],
    ['gte', 'occurred_at', '2026-11-30T08:00:00.000Z'],
    ['order', 'occurred_at', { ascending: false }],
    ['limit', 101],
  ])
  assert.equal(health.sentTodayMore, false)
  // A confirmation someone resent is not a customer acceptance, even when the visit came from the
  // proposal page. RLS hides another user's name from SCHEDULING: then the resend's name or the
  // mailbox it left from.
  assert.deepEqual(health.sentToday.map(({ folio, label, note, by }) => [folio, label, note, by]), [
    ['CS-2022', 'Confirmation', '', 'Sent again by Victor'],
    ['CS-2496', 'Proposal reminder', '', 'Sent by Anelda Calvillo'],
    ['CS-4390', 'Customer accepted a day', 'They chose it on the proposal page; the confirmation went out.', 'Automatic'],
    ['CS-3049', 'Visit reminder', 'The visit details, the business day before the visit.', 'Automatic'],
    ['CS-2496', 'Proposal reminder', 'The customer has not answered the proposal yet.', 'Automatic'],
    ['CS-2022', 'Visit moved', 'It went out on its own after the first try failed.', 'Automatic'],
    ['CS-3404', 'Invitation', '', 'Sent by victor@valtriminc.com'],
  ])
  assert.deepEqual(health.sentToday[2], {
    id: 92, requestId: 4390, folio: 'CS-4390', at: minutesAgo(5), label: 'Customer accepted a day',
    note: 'They chose it on the proposal page; the confirmation went out.', recipient: 'owner@example.com',
    by: 'Automatic',
  })
  // Unreadable: the chip stays out instead of saying "0".
  const partial = { from: (table) => (table === 'service_communications'
    ? query(table, null, new Error('denied')) : query(table, tables[table])) }
  assert.equal((await loadAutomationHealth(partial, now)).sentToday, null)

  const failing = { from: (table) => query(table, null, new Error('denied')) }
  await assert.rejects(loadAutomationHealth(failing, now), /denied/)
})

test('ADMIN is warned when less than a year of holidays is left (plan v2 step 1.8)', () => {
  const holidays = [{ date: '2028-12-25', name: 'Christmas Day' }, { date: '2027-01-01', name: "New Year's Day" }]
  assert.deepEqual(holidayListStatus(holidays, now), { lastDate: '2028-12-25', endsSoon: false })
  const ok = systemStatus({ role: 'ADMIN', runs: [], holidays }, now)
  assert.deepEqual([ok.severity, ok.issues, ok.holidayList.lastDate], ['success', 0, '2028-12-25'])

  const late = new Date('2028-01-10T00:00:00Z')
  assert.equal(holidayListStatus(holidays, late).endsSoon, true)
  const admin = systemStatus({ role: 'ADMIN', runs: [], holidays }, late)
  assert.deepEqual([admin.severity, admin.label], ['warning', '1 issue'])

  // Not for SCHEDULING (only ADMIN edits the list), and an empty list (also a failed read) is not judged.
  const scheduling = systemStatus({ role: 'SCHEDULING', runs: [], holidays }, late)
  assert.deepEqual([scheduling.visible, scheduling.issues, scheduling.holidayList], [false, 0, null])
  assert.equal(holidayListStatus([], late), null)
  assert.equal(systemStatus({ role: 'ADMIN', runs: [], holidays: [] }, late).severity, 'success')
})

test('ADMIN is warned 30 days before the Microsoft 365 key expires (plan v2 step 1.7)', () => {
  // Today in California: Thu, Dec 3 2026 (late evening, already Dec 4 in UTC).
  const today = new Date('2026-12-04T06:00:00Z')
  const key = '2027-01-21'
  assert.deepEqual(microsoftKeyStatus(key, today), { state: 'OK', expiresOn: key, daysLeft: 49 })
  const ok = systemStatus({ role: 'ADMIN', runs: [], microsoftKeyExpiresOn: key }, today)
  assert.deepEqual([ok.severity, ok.issues], ['success', 0])
  assert.equal(microsoftKeyText(ok.microsoftKey), 'The Microsoft 365 key expires on Thu, Jan 21, 2027.')

  // From Dec 22 (30 days before) it is a warning, and the expiry day itself still is.
  const warned = new Date('2026-12-22T18:00:00Z')
  assert.deepEqual(microsoftKeyStatus(key, warned), { state: 'ENDS_SOON', expiresOn: key, daysLeft: 30 })
  assert.equal(microsoftKeyStatus(key, new Date('2026-12-21T18:00:00Z')).state, 'OK')
  const admin = systemStatus({ role: 'ADMIN', runs: [], microsoftKeyExpiresOn: key }, warned)
  assert.deepEqual([admin.severity, admin.label], ['warning', '1 issue'])
  assert.equal(microsoftKeyText(admin.microsoftKey), 'The Microsoft 365 key expires on Thu, Jan 21, 2027 (in 30 days). Before then, '
    + 'create a new one in Azure, update MS365_CLIENT_SECRET in Supabase and record the new expiry date in '
    + 'service_scheduling_settings: when it expires, emails stop importing and sending.')
  const lastDay = microsoftKeyStatus(key, new Date('2027-01-21T18:00:00Z'))
  assert.deepEqual([lastDay.state, lastDay.daysLeft], ['ENDS_SOON', 0])
  assert.match(microsoftKeyText(lastDay), /\(today\)/)
  assert.match(microsoftKeyText(microsoftKeyStatus(key, new Date('2027-01-20T18:00:00Z'))), /\(tomorrow\)/)

  // The day after, it is an error: emails already stopped.
  const expired = systemStatus({ role: 'ADMIN', runs: [], microsoftKeyExpiresOn: key }, new Date('2027-01-22T18:00:00Z'))
  assert.deepEqual([expired.severity, expired.issues, expired.microsoftKey.state], ['error', 1, 'EXPIRED'])
  assert.match(microsoftKeyText(expired.microsoftKey), /^The Microsoft 365 key expired on Thu, Jan 21, 2027: emails are not being imported or sent\./)

  // Not recorded (or not readable): shown to ADMIN, not counted as an issue. SCHEDULING never sees it.
  const missing = systemStatus({ role: 'ADMIN', runs: [] }, warned)
  assert.deepEqual([missing.severity, missing.issues, missing.microsoftKey.state], ['success', 0, 'NOT_RECORDED'])
  assert.match(microsoftKeyText(missing.microsoftKey), /expiry date is not recorded/)
  const scheduling = systemStatus({ role: 'SCHEDULING', runs: [], microsoftKeyExpiresOn: key }, new Date('2027-01-22T18:00:00Z'))
  assert.deepEqual([scheduling.visible, scheduling.issues, scheduling.microsoftKey], [false, 0, null])
})

test('the Outlook sync is late after 15 minutes; the email import only when its last run failed (M6)', () => {
  const lateJobs = (runs, options) => lateAutomationTasks(runs, now, options).map((task) => task.job)
  assert.deepEqual(lateJobs([run('EMAIL_SYNC', { last_success_at: minutesAgo(15) })]), [])
  assert.deepEqual(lateJobs([run('EMAIL_SYNC', { last_success_at: minutesAgo(16) })]), ['EMAIL_SYNC'])
  // A quiet inbox: the import has not run for days, and that is fine.
  assert.deepEqual(lateJobs([run('EMAIL_IMPORTS', { last_success_at: minutesAgo(3 * 24 * 60) })]), [])
  assert.deepEqual(lateJobs([run('EMAIL_IMPORTS')]), [])
  const failed = run('EMAIL_IMPORTS', {
    last_success_at: minutesAgo(30), last_failure_at: minutesAgo(5),
    last_error: 'An email import failed (WORKER_ERROR): 23514: new row violates check constraint',
  })
  const [late] = lateAutomationTasks([failed], now)
  assert.equal(lateTaskImpact(late), 'Email import: new Builder emails are not being turned into requests.')
  assert.equal(lateTaskText(late), 'Email import: last good run Mon, Nov 30, 3:30 PM; it runs when an email is waiting. '
    + 'Last error (Mon, Nov 30, 3:55 PM): An email import failed (WORKER_ERROR): 23514: new row violates check constraint')
  // A later good import clears it.
  assert.deepEqual(lateJobs([{ ...failed, last_success_at: minutesAgo(1) }]), [])
  // While the automatic Outlook import is paused, its tasks are not judged; the others are.
  assert.deepEqual(lateJobs([
    run('EMAIL_SYNC', { last_success_at: minutesAgo(60) }), failed,
    run('VISIT_REMINDERS', { last_success_at: minutesAgo(60) }),
  ], { emailPaused: true }), ['VISIT_REMINDERS'])
  assert.deepEqual(systemStatus({ role: 'ADMIN', runs: [failed], emailPaused: true }, now).late, [])
  assert.equal(systemStatus({ role: 'ADMIN', runs: [failed] }, now).late.length, 1)
})

test('a file cleanup without a good run for more than a day shows as late (finding 4)', () => {
  // 25 hours after the night's run: still within the 26-hour margin.
  const now = new Date('2026-12-09T12:00:00Z')
  const late = (lastGoodRun) => lateAutomationTasks([
    run('FILE_CLEANUP', { last_success_at: lastGoodRun }),
  ], now).map((task) => task.job)
  assert.deepEqual(late('2026-12-08T11:00:30Z'), [])
  assert.deepEqual(late('2026-12-07T11:00:30Z'), ['FILE_CLEANUP'])
})

test('the status check says when more emails failed or went out today than it lists (H-18)', async () => {
  const chain = (data) => {
    const self = { select: () => self, eq: () => self, neq: () => self, gte: () => self, order: () => self, limit: () => self,
      then: (resolve) => resolve({ data, error: null }) }
    return self
  }
  const failed = Array.from({ length: 51 }, (_, index) => ({
    id: 100 + index, kind: 'VISIT_REMINDER', target_id: index, request_id: 1, failed_at: minutesAgo(index), last_error: 'x',
  }))
  const sent = Array.from({ length: 101 }, (_, index) => ({
    id: 500 + index, request_id: 1, communication_type: 'CUSTOMER_CONFIRMATION', occurred_at: minutesAgo(index),
    recipient: 'owner@example.com', kind: null, request: { folio: 'CS-1' }, appointment: null,
  }))
  const tables = { service_automation_runs: [], service_reminder_deliveries: failed, service_communications: sent }
  const health = await loadAutomationHealth({ from: (table) => chain(tables[table]) }, now)
  assert.equal(health.failedEmails.length, 50)
  assert.equal(health.failedEmailsMore, true)
  assert.equal(health.sentToday.length, 100)
  assert.equal(health.sentTodayMore, true)
  const status = systemStatus({ role: 'SCHEDULING', runs: [], failedEmails: health.failedEmails, failedEmailsMore: true }, now)
  assert.equal(status.label, 'More than 50 automatic emails failed')
  assert.equal(status.emailsMore, true)
  assert.equal(systemStatus({ role: 'SCHEDULING', runs: [], failedEmails: health.failedEmails.slice(0, 2) }, now).label,
    '2 automatic emails failed')
})

test('a failed invitation stops counting once another one went out or the visit was registered', () => {
  // CS-1001 on 30 Dec 2026: failed 8:15 AM, sent again 8:17 AM, visit registered 8:20 AM.
  const failed = { id: 109, kind: 'PROPOSAL_INVITATION', request_id: 1, failed_at: '2026-12-30T16:15:53Z' }
  const left = (rows, settled) => withoutResolvedInvitations(rows, settled).map((row) => row.id)
  assert.deepEqual(left([failed]), [109])
  assert.deepEqual(left([failed], { invitations: [{ request_id: 1, sent_at: '2026-12-30T16:17:23Z' }] }), [])
  // Registered by phone, without another invitation.
  assert.deepEqual(left([failed], { visits: [{ request_id: '1', created_at: '2026-12-30T16:20:04Z' }] }), [])
  // Another request, or something from before the failure, settles nothing.
  assert.deepEqual(left([failed], {
    invitations: [{ request_id: 2, sent_at: '2026-12-30T16:17:23Z' }, { request_id: 1, sent_at: '2026-12-28T16:00:00Z' }],
    visits: [{ request_id: 1, created_at: '2026-12-20T16:00:00Z' }],
  }), [109])
  // The customer still does not know about the visit, so a failed confirmation keeps counting.
  const confirmation = { ...failed, id: 110, kind: 'CUSTOMER_CONFIRMATION' }
  assert.deepEqual(left([confirmation], {
    invitations: [{ request_id: 1, sent_at: '2026-12-30T16:17:23Z' }], visits: [{ request_id: 1, created_at: '2026-12-30T16:20:04Z' }],
  }), [110])
})

test('the status check reads what settled a failed invitation, and keeps it when that cannot be read', async () => {
  const invitation = { id: 109, kind: 'PROPOSAL_INVITATION', target_id: 71, request_id: 1, failed_at: minutesAgo(20), last_error: 'x' }
  const reminder = { id: 41, kind: 'VISIT_REMINDER', target_id: 864, request_id: 1, failed_at: minutesAgo(30), last_error: 'y' }
  const load = async ({ failed, sent = [], visits = [], error = null }) => {
    const calls = []
    const client = { from: (table) => {
      const filters = {}
      const chain = {
        select: () => chain, neq: () => chain, order: () => chain, limit: () => chain,
        eq: (column, value) => { filters[column] = value; return chain },
        in: (column, values) => { filters[column] = values; return chain },
        gte: (column, value) => { filters[column] = value; return chain },
        then: (resolve) => {
          calls.push([table, filters])
          if (table === 'service_appointments') return resolve({ data: error ? null : visits, error })
          if (table !== 'service_reminder_deliveries') return resolve({ data: [], error: null })
          return resolve(filters.status === 'FAILED' ? { data: failed, error: null } : { data: error ? null : sent, error })
        },
      }
      return chain
    } }
    const health = await loadAutomationHealth(client, now)
    return { calls, ids: health.failedEmails.map((email) => email.id), label: systemStatus({ role: 'ADMIN', ...health }, now).label }
  }
  const settled = await load({ failed: [invitation], sent: [{ request_id: 1, sent_at: minutesAgo(18) }] })
  assert.deepEqual([settled.ids, settled.label], [[], 'Connect Outlook'])
  assert.deepEqual(settled.calls.slice(-2), [
    ['service_reminder_deliveries', { kind: 'PROPOSAL_INVITATION', status: 'SENT', request_id: [1], sent_at: minutesAgo(20) }],
    ['service_appointments', { request_id: [1], created_at: minutesAgo(20) }],
  ])
  const open = await load({ failed: [invitation, reminder], visits: [{ request_id: 1, created_at: minutesAgo(15) }] })
  assert.deepEqual([open.ids, open.label], [['reminder-41'], '1 issue'])
  const unread = await load({ failed: [invitation], error: new Error('denied') })
  assert.deepEqual([unread.ids, unread.label], [['reminder-109'], '1 issue'])
  // Without a failed invitation there is nothing else to read.
  assert.equal((await load({ failed: [reminder] })).calls.some(([table]) => table === 'service_appointments'), false)
})
