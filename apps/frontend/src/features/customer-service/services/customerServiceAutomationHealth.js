// Reads for the monitoring notice (part M3, 30 Nov 2026): the last runs of the scheduled
// tasks and the automatic emails that failed in the last days. The Outlook check reads them
// every minute next to its own status (CustomerServicePrototypeProvider). RLS shows both
// only to whoever works Customer Service.
import { failedEmailDays, toFailedEmails } from '../utils/automationHealth.js'

export async function loadAutomationHealth(client, now = new Date()) {
  const since = new Date(now.getTime() - failedEmailDays * 86_400_000).toISOString()
  const [runs, emails] = await Promise.all([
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
  ])
  if (runs.error) throw runs.error
  if (emails.error) throw emails.error
  return { runs: runs.data ?? [], failedEmails: toFailedEmails(emails.data) }
}
