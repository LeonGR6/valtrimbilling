// Reads for the system status (monitoring M3, 30 Nov 2026): the last runs of the scheduled
// tasks and the emails that failed for good in the last days. The Outlook check reads them
// every minute next to its own status (CustomerServicePrototypeProvider). RLS shows them
// only to whoever works Customer Service.
// Every email keeps its own record (service_reminder_deliveries; plan v2 step 1.3 and, for the
// emails sent when someone acts, M1 on 7 Dec 2026), so a failed attempt that was retried and
// sent is not listed, and each one can be resent.
import {
  failedEmailDays, failedEmailsShown, sentTodayShown, toFailedReminders, toSentToday,
} from '../utils/automationHealth.js'
import { getCustomerServiceClock } from '../utils/dates.js'
import { californiaInstant } from '../utils/customerServiceScheduling.js'

export async function loadAutomationHealth(client, now = new Date()) {
  const since = new Date(now.getTime() - failedEmailDays * 86_400_000).toISOString()
  // Today in California, for the "Emails today" chip (email review, 10 Dec 2026).
  const today = californiaInstant(getCustomerServiceClock(now).date, '00:00')?.toISOString() ?? now.toISOString()
  const [runs, reminders, sentToday] = await Promise.all([
    // last_result: what the last good run did, shown for the file cleanup (finding 4).
    client.from('service_automation_runs').select('job, last_success_at, last_failure_at, last_error, last_result, created_at'),
    client.from('service_reminder_deliveries')
      .select('id, kind, target_id, request_id, failed_at, last_error')
      .eq('status', 'FAILED')
      .gte('failed_at', since)
      .order('failed_at', { ascending: false })
      .limit(failedEmailsShown + 1),
    // Every email that went out to a customer today, automatic or sent by someone, and who sent
    // it; a notice to the coordinator is not one. A failed one is in the failed list instead.
    client.from('service_communications')
      .select('id, request_id, communication_type, occurred_at, recipient, created_by, kind:metadata->>kind, '
        + 'resent_by:metadata->>resentBy, sender:metadata->>sender, author:app_users!created_by(name), '
        + 'request:service_requests(folio), appointment:service_appointments(accepted_via)')
      .eq('status', 'SENT')
      .neq('communication_type', 'COORDINATOR_NOTICE')
      .gte('occurred_at', today)
      .order('occurred_at', { ascending: false })
      .limit(sentTodayShown + 1),
  ])
  if (runs.error) throw runs.error
  if (reminders.error) throw reminders.error
  return {
    // The chip judges the runs at the time they were read, not at render time: a tab hidden for a
    // while stops reading, and its old runs must not look late when it shows again (1 Dec 2026).
    checkedAt: now.toISOString(),
    runs: runs.data ?? [],
    failedEmails: toFailedReminders(reminders.data).slice(0, failedEmailsShown),
    // More failed than the ones listed (finding H-18, 14 Dec 2026).
    failedEmailsMore: (reminders.data?.length ?? 0) > failedEmailsShown,
    // Null when it could not be read: the chip stays out rather than say "0".
    sentToday: sentToday.error ? null : toSentToday(sentToday.data).slice(0, sentTodayShown),
    sentTodayMore: !sentToday.error && (sentToday.data?.length ?? 0) > sentTodayShown,
  }
}
