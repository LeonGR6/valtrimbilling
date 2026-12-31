// The payment reminder of a Builder's overdue invoices: reading the email to review, and sending it.

import { requireSupabase } from '../../../services/api.js'
import { functionErrorMessage, functionErrorPayload } from '../../../services/functionErrors.js'
import { ExternalRecipientsError } from './packageSubmissionRepository.js'

const FUNCTION_NAME = 'payment-reminder-email'

/** Nothing was sent: an invoice was paid or changed after the person opened the reminder. */
export class ReminderChangedError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ReminderChangedError'
  }
}

async function callReminder(body, fallback) {
  const client = await requireSupabase()
  const { data, error } = await client.functions.invoke(FUNCTION_NAME, { body })
  if (!error && !data?.error) return data

  const payload = await functionErrorPayload(error, data)
  if (payload?.code === 'EXTERNAL_RECIPIENTS') {
    throw new ExternalRecipientsError(payload.error, payload.externalRecipients ?? [])
  }
  if (payload?.code === 'CHANGED') throw new ReminderChangedError(payload.error)
  throw new Error(await functionErrorMessage(error, data, fallback), { cause: error })
}

/** The overdue invoices of the Builder and the email to start from. Sends nothing. */
export function previewPaymentReminder(builderId) {
  return callReminder({ action: 'preview', builderId }, 'The payment reminder could not be prepared.')
}

/**
 * Emails the reminder. `invoices` are reviewedInvoices'. Throws ReminderChangedError when one is no longer owed as
 * it was shown, and ExternalRecipientsError until `confirmedExternalRecipients` has the addresses it asks about.
 */
export function sendPaymentReminder({
  builderId,
  invoices,
  recipientEmails,
  subject,
  message,
  confirmedExternalRecipients = [],
  requestId,
}) {
  return callReminder({
    action: 'send',
    builderId,
    invoices,
    recipientEmails,
    subject,
    message,
    confirmedExternalRecipients,
    requestId,
  }, 'The payment reminder could not be sent.')
}
