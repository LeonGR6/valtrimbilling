import { requireSupabase } from '../../../services/api.js'
import { listAllRows } from '../../../services/pagedQuery.js'
import { functionErrorMessage } from '../../../services/functionErrors.js'
import { toApprovalEmailRecord, toEmailRecord } from './changeOrderEmailRecord.js'

const FUNCTION = 'change-order-event-email'
const APPROVED_FUNCTION = 'change-order-approved-email'

async function invokeEmail(body, { name = FUNCTION, fallback = 'The email to Scheduling could not be prepared.' } = {}) {
  const client = await requireSupabase()
  const { data, error } = await client.functions.invoke(name, { body })
  if (error || data?.error) {
    throw new Error(await functionErrorMessage(error, data, fallback), { cause: error })
  }
  return data
}

const APPROVED = { name: APPROVED_FUNCTION, fallback: 'The approval email could not be prepared.' }

/**
 * The email that tells the Job Coordinator and Scheduling that an Extra / CO was approved (its Lots and
 * Scope of Work, no amounts), to review before it is sent. It also says the mailbox it will leave from.
 */
export function previewApprovedEmail(changeOrderId) {
  return invokeEmail({ action: 'preview', changeOrderId }, APPROVED)
}

/** Sends it to `recipientEmails` with `subject`; `requestId` makes a retry after a failure safe. */
export function sendApprovedEmail({ changeOrderId, recipientEmails, subject, requestId }) {
  return invokeEmail({ action: 'send', changeOrderId, recipientEmails, subject, requestId }, APPROVED)
}

/** The approval emails already sent about an Extra / CO, newest first. */
export async function listApprovalEmails(changeOrderId) {
  const client = await requireSupabase()
  const rows = await listAllRows(
    () => client
      .from('change_order_approval_emails')
      .select('id, line_count, recipients, subject, sent_from, sent_at')
      .eq('change_order_id', Number(changeOrderId))
      .order('sent_at', { ascending: false })
      .order('id', { ascending: false }),
    (error) => {
      throw new Error('The approval emails could not be read.', { cause: error })
    },
  )

  return rows.map(toApprovalEmailRecord)
}

/** The email for the lots of an Extra / CO charged with a Calendar event, to review before it is sent. */
export function previewSchedulingEmail(changeOrderId) {
  return invokeEmail({ action: 'preview', changeOrderId })
}

/** Sends it to `recipientEmails` with `subject`; `requestId` makes a retry after a failure safe. */
export function sendSchedulingEmail({ changeOrderId, recipientEmails, subject, requestId }) {
  return invokeEmail({ action: 'send', changeOrderId, recipientEmails, subject, requestId })
}

/** The emails already sent to Scheduling about an Extra / CO, newest first. */
export async function listSchedulingEmails(changeOrderId) {
  const client = await requireSupabase()
  const rows = await listAllRows(
    () => client
      .from('change_order_event_emails')
      .select('id, events, lot_count, recipients, subject, sent_at')
      .eq('change_order_id', Number(changeOrderId))
      .order('sent_at', { ascending: false })
      .order('id', { ascending: false }),
    (error) => {
      throw new Error('The emails sent to Scheduling could not be read.', { cause: error })
    },
  )

  return rows.map(toEmailRecord)
}
