// Purchasing Control (PO Check), stage 3: the purchasing reports by email.
//
// POST { action, runId, report, again? }
//   preview  the report's subject and HTML as it would be emailed, and how many rows it has. Sends nothing.
//   test     a test copy to the caller alone ("[TEST]" in the subject), whatever the report switch says.
//   send     the report to the report recipients: only while purchasing_settings.report_emails_enabled is
//            on (the cut-over), once a day unless `again`.
// Answer: preview { subject, html, rowCount, recipients, emailsEnabled }; test/send { status, recipients,
// attempts, error }.
//
// The emails leave from the company Microsoft 365 mailbox (PURCHASING_REPORT_MAILBOX, or the Package
// emails' PACKAGE_SUBMISSION_MAILBOX) like the app's other emails. Trust boundary: everything runs with
// the caller's own JWT; the database decides who may read the run and who may send, and to whom.

import { handlePreflight, json } from '../_shared/cors.ts'
import { userClient } from '../_shared/supabase.ts'
import { companyMailbox, sendFromCompanyMailbox } from '../_shared/companyMailbox.ts'
import { buildReportEmail, REPORT_KEYS, type ReportKey } from '../_shared/purchasingReportEmail.ts'
import { ReportEmailRefused, sendReportEmail } from '../_shared/purchasingReportSend.ts'
import type { PurchasingCheckResult } from '../_shared/purchasingCheck.ts'

const ACTIONS = new Set(['preview', 'test', 'send'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

const REFUSED_STATUS: Record<string, number> = {
  '42501': 403,
  '55000': 409,
  '55P03': 409,
  P0002: 404,
  '22023': 400,
}

Deno.serve(async (req) => {
  const preflight = handlePreflight(req)
  if (preflight) return preflight
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)

  const caller = userClient(req)
  const { data: { user }, error: authError } = await caller.auth.getUser()
  if (authError || !user) return json({ error: 'Sign in again.' }, 401)

  const body = await req.json().catch(() => null) as Record<string, unknown> | null
  const action = String(body?.action ?? '')
  const runId = String(body?.runId ?? '')
  const report = String(body?.report ?? '') as ReportKey
  if (!ACTIONS.has(action) || !UUID.test(runId) || !REPORT_KEYS.includes(report)) {
    return json({ error: 'Choose a report of a PO Check run.' }, 400)
  }

  // Row-level security lets only Admins read the runs and the settings.
  const [{ data: run, error: runError }, { data: settings, error: settingsError }] = await Promise.all([
    caller.from('purchasing_runs').select('id, run_date, status, result').eq('id', runId).maybeSingle(),
    caller.from('purchasing_settings').select('report_emails_enabled, report_recipients').maybeSingle(),
  ])
  if (runError || settingsError) {
    console.error('purchasing-report-email read failed:', (runError ?? settingsError)?.code ?? 'unknown')
    return json({ error: 'The PO Check run could not be read. Try again.' }, 500)
  }
  if (!run || !settings) return json({ error: 'Only an administrator can see the purchasing reports.' }, 403)
  if (run.status !== 'SUCCESS' || !run.result) return json({ error: 'Only a PO Check run that finished can be emailed.' }, 409)

  const result = run.result as PurchasingCheckResult
  const day = String(run.run_date)
  const recipients = (settings.report_recipients ?? []) as string[]

  if (action === 'preview') {
    const email = buildReportEmail(result, report, { day })
    return json({
      subject: email.subject,
      html: email.html,
      rowCount: email.rowCount,
      recipients,
      emailsEnabled: Boolean(settings.report_emails_enabled),
    })
  }

  let mailbox: string
  try {
    mailbox = companyMailbox('PURCHASING_REPORT_MAILBOX')
  } catch {
    return json({ error: 'The company mailbox for the reports is not set up.' }, 500)
  }

  try {
    const outcome = await sendReportEmail(
      {
        runId,
        day,
        result,
        key: report,
        kind: action === 'test' ? 'TEST' : 'REPORT',
        again: body?.again === true,
        reportRecipients: recipients,
      },
      {
        client: caller,
        send: (email) => sendFromCompanyMailbox({ mailbox, ...email }),
      },
    )
    return json({
      status: outcome.status,
      recipients: outcome.recipients,
      attempts: outcome.attempts,
      error: outcome.error,
    }, outcome.status === 'FAILED' ? 502 : 200)
  } catch (error) {
    if (error instanceof ReportEmailRefused) {
      return json({ error: error.message }, REFUSED_STATUS[error.code] ?? 500)
    }
    console.error('purchasing-report-email failed:', error instanceof Error ? error.name : 'unknown')
    return json({ error: 'The report could not be sent. Try again.' }, 500)
  }
})
