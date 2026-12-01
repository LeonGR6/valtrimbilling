// Reads for the system status (monitoring M3, 30 Nov 2026): the last runs of the scheduled
// tasks and the automatic emails that failed in the last days. The Outlook check reads them
// every minute next to its own status (CustomerServicePrototypeProvider). RLS shows them
// only to ADMIN and SCHEDULING.
// The reminders and coordinator notices come from their own record (plan v2 step 1.3), so
// a failed attempt that was retried and sent is not listed, and each one can be resent.
import {
  failedEmailDays, isTrackedReminder, mergeFailedEmails, toFailedEmails, toFailedReminders,
} from '../utils/automationHealth.js'

export async function loadAutomationHealth(client, now = new Date()) {
  const since = new Date(now.getTime() - failedEmailDays * 86_400_000).toISOString()
  const [runs, emails, reminders] = await Promise.all([
    client.from('service_automation_runs').select('job, last_success_at, last_failure_at, last_error, created_at'),
    client.from('service_communications')
      // Only the kind from the metadata: the email's text is not needed every minute.
      .select('id, request_id, communication_type, occurred_at, error_message, kind:metadata->>kind')
      .eq('status', 'FAILED')
      // Sent by the server. A coordinator already saw the emails sent from the screen.
      .is('created_by', null)
      .gte('occurred_at', since)
      .order('occurred_at', { ascending: false })
      .limit(50),
    client.from('service_reminder_deliveries')
      .select('id, kind, request_id, failed_at, last_error')
      .eq('status', 'FAILED')
      .gte('failed_at', since)
      .order('failed_at', { ascending: false })
      .limit(50),
  ])
  if (runs.error) throw runs.error
  if (emails.error) throw emails.error
  if (reminders.error) throw reminders.error
  const otherEmails = (emails.data ?? []).filter((row) => !isTrackedReminder(row.communication_type, row.kind))
  return {
    // The chip judges the runs at the time they were read, not at render time: a tab hidden for a
    // while stops reading, and its old runs must not look late when it shows again (1 Dec 2026).
    checkedAt: now.toISOString(),
    runs: runs.data ?? [],
    failedEmails: mergeFailedEmails(toFailedReminders(reminders.data), toFailedEmails(otherEmails)),
  }
}
