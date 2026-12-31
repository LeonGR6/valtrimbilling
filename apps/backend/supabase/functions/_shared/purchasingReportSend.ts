// Purchasing Control (PO Check), stage 3: sends one purchasing report email and records it.
//
// The database decides whether it may go and to whom (begin_purchasing_report_email: Admins only, REPORT
// only while report emails are on and once a day, TEST to the caller alone). Then up to three attempts:
// one more only when Microsoft surely did not send it. When Microsoft does not confirm (it may have gone
// out) nothing is tried again and the email is recorded as UNCERTAIN, so a report is never sent twice by
// mistake. Every end is recorded (finish_purchasing_report_email).

import { MicrosoftMailError } from './microsoftMail.ts'
import { buildReportEmail, type ReportKey, reportSubject, reportRows } from './purchasingReportEmail.ts'
import type { PurchasingCheckResult } from './purchasingCheck.ts'

export const MAX_ATTEMPTS = 3
export const RETRY_DELAYS_MS = [2_000, 5_000]

export type EmailKind = 'REPORT' | 'TEST'

export interface RpcClient {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>
}

export interface SendReportInput {
  runId: string
  /** The run's day, "2026-12-16". */
  day: string
  result: Pick<PurchasingCheckResult, 'exceptions'>
  key: ReportKey
  kind: EmailKind
  /** Send a REPORT again although it already went out that day. */
  again?: boolean
  /** The real recipients, named in a test copy. */
  reportRecipients?: string[]
}

export interface SendReportDeps {
  client: RpcClient
  /** Sends the email; resolves to its provider id. */
  send: (email: { to: string[]; subject: string; html: string; reference: string }) => Promise<string>
  sleep?: (ms: number) => Promise<void>
}

export type SendReportStatus = 'SENT' | 'FAILED' | 'UNCERTAIN' | 'SKIPPED_EMPTY' | 'ALREADY_SENT'

export interface SendReportOutcome {
  status: SendReportStatus
  emailId: string | null
  recipients: string[]
  attempts: number
  error: string | null
}

export class ReportEmailRefused extends Error {
  readonly code: string
  constructor(message: string, code: string) {
    super(message)
    this.name = 'ReportEmailRefused'
    this.code = code
  }
}

interface BeginAnswer {
  emailId: string | null
  status: 'SENDING' | 'SKIPPED_EMPTY' | 'ALREADY_SENT'
  recipients: string[]
}

export async function sendReportEmail(input: SendReportInput, deps: SendReportDeps): Promise<SendReportOutcome> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const test = input.kind === 'TEST'
  const rowCount = reportRows(input.result, input.key).length

  const { data, error } = await deps.client.rpc('begin_purchasing_report_email', {
    p_run_id: input.runId,
    p_report_key: input.key,
    p_kind: input.kind,
    p_subject: reportSubject(input.key, input.day, test),
    p_row_count: rowCount,
    p_again: Boolean(input.again),
  })
  if (error) throw new ReportEmailRefused(error.message ?? 'The report could not be sent.', error.code ?? '')
  const begun = data as BeginAnswer
  const recipients = begun.recipients ?? []
  if (begun.status !== 'SENDING') {
    return { status: begun.status, emailId: begun.emailId, recipients, attempts: 0, error: null }
  }
  if (!begun.emailId) throw new ReportEmailRefused('The report could not be sent.', '')

  const email = buildReportEmail(input.result, input.key, {
    day: input.day,
    test,
    recipients: input.reportRecipients,
  })

  let attempts = 0
  let status: 'SENT' | 'FAILED' | 'UNCERTAIN' = 'FAILED'
  let lastError: string | null = null
  let providerId: string | null = null
  while (attempts < MAX_ATTEMPTS) {
    attempts += 1
    try {
      // The same recipients, subject and HTML on every attempt.
      providerId = await deps.send({ to: recipients, subject: email.subject, html: email.html, reference: begun.emailId })
      status = 'SENT'
      lastError = null
      break
    } catch (sendError) {
      lastError = sendError instanceof Error ? sendError.message : 'The email could not be sent.'
      if (sendError instanceof MicrosoftMailError && sendError.mayHaveBeenSent) {
        status = 'UNCERTAIN'
        break
      }
      status = 'FAILED'
      if (attempts < MAX_ATTEMPTS) await sleep(RETRY_DELAYS_MS[attempts - 1] ?? RETRY_DELAYS_MS.at(-1)!)
    }
  }

  const { error: finishError } = await deps.client.rpc('finish_purchasing_report_email', {
    p_email_id: begun.emailId,
    p_status: status,
    p_attempts: attempts,
    p_error: lastError,
    p_provider_id: providerId,
  })
  if (finishError) {
    // The email itself ended as said; only its record could not be closed (it shows as UNCERTAIN later).
    console.error('purchasing-report-email finish failed:', finishError.code ?? 'unknown')
  }
  return { status, emailId: begun.emailId, recipients, attempts, error: lastError }
}
