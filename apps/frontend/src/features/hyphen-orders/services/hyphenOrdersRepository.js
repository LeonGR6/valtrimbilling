import { requireSupabase } from '../../../services/api.js'
import { toInboxRow } from './hyphenOrderRecord.js'

// The Hyphen messages are read only through the Admin functions of migration
// 20270107120300 and 20270107120400 (the tables themselves are closed); they leave out the homeowner.

export async function listHyphenMessages({ environment = 'PROD' } = {}) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('spconnect_inbox', { p_environment: environment, p_limit: 1000 })
  if (error) throw new Error(error.message || 'The Hyphen messages could not be loaded.')
  return (data ?? []).map(toInboxRow)
}

export async function getHyphenMessage(id) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('spconnect_message', { p_id: id })
  if (error) throw new Error(error.message || 'The Hyphen message could not be loaded.')
  return data
}

export async function reviewHyphenMessage(id, { reviewed, note }) {
  const client = await requireSupabase()
  const { error } = await client.rpc('spconnect_message_review', {
    p_id: id,
    p_reviewed: reviewed,
    p_note: note ?? null,
  })
  if (error) throw new Error(error.message || 'The review could not be saved.')
}

/** Ties a Hyphen builder account to a Valtrim Builder (null takes it off). */
export async function assignHyphenAccount(accountNumber, builderId) {
  const client = await requireSupabase()
  const { error } = await client.rpc('spconnect_builder_account_set', {
    p_account_number: accountNumber,
    p_builder_id: builderId ?? null,
  })
  if (error) throw new Error(error.message || 'The Builder could not be saved.')
}
