import { requireSupabase } from '../../../services/api.js'

// Hyphen for the daily operation (migration 20270107122000). Each function checks its own roles.

async function call(name, params, fallback) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc(name, params)
  if (error) throw new Error(error.message || fallback)
  return data
}

/** The dates the builders ask for, and the ones a person already said to keep: { orders, kept }. */
export async function listCalendarOrders() {
  const data = await call('spconnect_calendar_orders', {}, 'The Hyphen dates could not be loaded.')
  return { orders: data?.orders ?? [], kept: data?.kept ?? [] }
}

/** The orders the builder changed or cancelled, with the events and Packages of their Lot. */
export async function listOrderChanges() {
  return (await call('spconnect_order_changes', {}, 'The Hyphen changes could not be loaded.')) ?? []
}

/** The communities with orders and no Valtrim Job. */
export async function listCommunitiesWithoutJob() {
  return (await call('spconnect_communities_without_job', {}, 'The Hyphen communities could not be loaded.')) ?? []
}

/** kind: DATE, CALENDAR_CHANGE, BILLING_CHANGE or COMMUNITY. */
export async function acknowledgeHyphen(kind, keys) {
  await call('spconnect_acknowledge', { p_kind: kind, p_keys: keys }, 'The change could not be saved.')
}

export async function linkHyphenCommunity({ accountNumber, subdivision }, jobId) {
  await call('spconnect_community_link', {
    p_account_number: accountNumber, p_subdivision: subdivision, p_job_id: Number(jobId),
  }, 'The community could not be tied to the Job.')
}
