// Reads for the system status (monitoring M3, 30 Nov 2026): the last runs of the scheduled
// tasks and the emails that failed for good in the last days. The Outlook check reads them
// every minute next to its own status (CustomerServicePrototypeProvider). RLS shows them
// only to whoever works Customer Service.
// Every email keeps its own record (service_reminder_deliveries; plan v2 step 1.3 and, for the
// emails sent when someone acts, M1 on 7 Dec 2026), so a failed attempt that was retried and
// sent is not listed, and each one can be resent.
import { failedEmailDays, toFailedReminders } from '../utils/automationHealth.js'

export async function loadAutomationHealth(client, now = new Date()) {
  const since = new Date(now.getTime() - failedEmailDays * 86_400_000).toISOString()
  const [runs, reminders] = await Promise.all([
    // last_result: what the last good run did, shown for the file cleanup (finding 4).
    client.from('service_automation_runs').select('job, last_success_at, last_failure_at, last_error, last_result, created_at'),
    client.from('service_reminder_deliveries')
      .select('id, kind, request_id, failed_at, last_error')
      .eq('status', 'FAILED')
      .gte('failed_at', since)
      .order('failed_at', { ascending: false })
      .limit(50),
  ])
  if (runs.error) throw runs.error
  if (reminders.error) throw reminders.error
  return {
    // The chip judges the runs at the time they were read, not at render time: a tab hidden for a
    // while stops reading, and its old runs must not look late when it shows again (1 Dec 2026).
    checkedAt: now.toISOString(),
    runs: runs.data ?? [],
    failedEmails: toFailedReminders(reminders.data),
  }
}
