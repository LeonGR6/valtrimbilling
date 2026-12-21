import { requireSupabase } from '../../../services/api.js'
import { functionErrorMessage } from '../../../services/functionErrors.js'

// The email that tells the Jobsite Superintendent that dates changed (production-date-notice-email), its answer
// (builder-follow-up-response) and the list of the last ones (migration 20270107122100).

async function invoke(name, body, fallback) {
  const client = await requireSupabase()
  const { data, error } = await client.functions.invoke(name, { body })
  if (error || data?.error) throw new Error(await functionErrorMessage(error, data, fallback), { cause: error })
  return data
}

/** The email to review: { mode, recipient, sender, rendered }. Nothing is sent. */
export function previewDateNotice({ activityId, items }) {
  return invoke('production-date-notice-email', { action: 'preview', activityId, items }, 'The email could not be prepared.')
}

/** Sends it. The same `requestId` again never sends twice. */
export function sendDateNotice({ activityId, items, requestId }) {
  return invoke('production-date-notice-email', { action: 'send', activityId, items, requestId }, 'The email could not be sent.')
}

export async function listDateNotices() {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('list_production_date_notices')
  if (error) throw new Error(error.message || 'The answers could not be loaded.')
  return data ?? []
}

/** For the Superintendent, without an account: what the email said. */
export async function getDateNotice(token) {
  return (await invoke('builder-follow-up-response', { kind: 'DATE_CHANGE', action: 'view', token }, 'The schedule could not be loaded.')).response
}

export async function answerDateNotice({ token, response, dates = null, reason = null }) {
  return (await invoke('builder-follow-up-response', {
    kind: 'DATE_CHANGE', action: 'submit', token, response, dates, reason,
  }, 'The answer could not be sent.')).response
}
