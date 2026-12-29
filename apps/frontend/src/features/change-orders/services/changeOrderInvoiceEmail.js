// The email with the approved Extras / COs nobody invoiced yet, sent by hand or every week (migrations 20270108137470
// and 20270108137475). Admins only: the database checks it.

import { requireSupabase } from '../../../services/api.js'
import { functionErrorMessage } from '../../../services/functionErrors.js'

const FUNCTION_NAME = 'change-order-invoice-email'

export const EMAIL_WEEKDAYS = [
  { value: 1, label: 'Monday' },
  { value: 2, label: 'Tuesday' },
  { value: 3, label: 'Wednesday' },
  { value: 4, label: 'Thursday' },
  { value: 5, label: 'Friday' },
]

async function call(name, args, fallback) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc(name, args)
  if (error) throw new Error(error.message || fallback, { cause: error })
  return data
}

/** { enabled, recipients, weekday, emails: the last 10 }. */
export const getInvoiceEmailSettings = () => call(
  'change_order_invoice_email_settings', {}, 'The weekly email could not be loaded.',
)

export const saveInvoiceEmailSettings = ({ enabled, recipients, weekday }) => call(
  'set_change_order_invoice_email',
  { p_enabled: enabled, p_recipients: recipients, p_weekday: weekday },
  'The weekly email could not be saved.',
)

async function invoke(body, fallback) {
  const client = await requireSupabase()
  const { data, error } = await client.functions.invoke(FUNCTION_NAME, { body })
  if (error || data?.error) throw new Error(await functionErrorMessage(error, data, fallback))
  return data
}

/** { subject, html } as it would go now. Sends nothing. */
export const previewInvoiceEmail = () => invoke({ action: 'preview' }, 'The email could not be prepared. Try again.')

/** Sends it now to these addresses, and saves them as the recipients. Answers { recipients }. */
export const sendInvoiceEmailNow = (recipients) => invoke(
  { action: 'send', recipients },
  'The answer did not arrive. Look at Last emails before sending it again.',
)
