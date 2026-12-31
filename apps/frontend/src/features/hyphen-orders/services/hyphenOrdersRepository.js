import { requireSupabase } from '../../../services/api.js'
import { toInboxRow, toOrderRow } from './hyphenOrderRecord.js'
import { toSheetOrder } from './hyphenSheetProposal.js'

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

/** The Hyphen orders, one row each, rebuilt from their messages (migration 20270107120550). */
export async function listHyphenOrders({ environment = 'PROD' } = {}) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('spconnect_order_list', { p_environment: environment, p_limit: 2000 })
  if (error) throw new Error(error.message || 'The Hyphen orders could not be loaded.')
  return (data ?? []).map(toOrderRow)
}

/** One order with its lines and messages. */
export async function getHyphenOrder(orderId, { environment = 'PROD' } = {}) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('spconnect_order', { p_environment: environment, p_order_id: orderId })
  if (error) throw new Error(error.message || 'The Hyphen order could not be loaded.')
  return data
}

/** Admin: the Valtrim Job of a Hyphen subdivision (null = none). Returns how many orders were linked again. */
export async function assignHyphenSubdivisionJob(accountNumber, subdivision, jobId) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('spconnect_subdivision_job_set', {
    p_account_number: accountNumber,
    p_subdivision: subdivision,
    p_job_id: jobId ?? null,
  })
  if (error) throw new Error(error.message || 'The Job could not be saved.')
  return Number(data ?? 0)
}

/** Admin: link every order to its Job and Lot again (after new Lots or Jobs were added). */
export async function relinkHyphenOrders({ environment = 'PROD' } = {}) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('spconnect_orders_relink', { p_environment: environment })
  if (error) throw new Error(error.message || 'The orders could not be matched again.')
  return Number(data ?? 0)
}

/** Admin and Scheduling: the orders that name a Lot, with their lines (migration 20270108136200). */
export async function listSheetOrders({ environment = 'PROD' } = {}) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('spconnect_sheet_orders', { p_environment: environment })
  if (error) throw new Error(error.message || 'The Hyphen orders could not be loaded.')
  return (data ?? []).map(toSheetOrder)
}

/**
 * Admin and Scheduling: ties the orders of one Job to its Lots again, which also fills their addresses. Without a
 * Job, looks again for the orders that have none yet.
 */
export async function relinkSheetOrders(jobId = null) {
  const client = await requireSupabase()
  const { error } = await client.rpc('spconnect_sheet_relink', { p_job_id: jobId === null ? null : Number(jobId) })
  if (error) throw new Error(error.message || 'The Hyphen orders could not be matched to their Lots.')
}

/** Admin: marks these messages as approved, all at once. What they change was saved before. */
export async function approveHyphenMessages(ids) {
  if (ids.length === 0) return
  const client = await requireSupabase()
  const { error } = await client.rpc('spconnect_messages_approve', { p_ids: ids })
  if (error) throw new Error(error.message || 'It could not be marked as approved.')
}

/**
 * Admin and Scheduling: the orders of a Lot with what their messages said, for the page Options (migration
 * 20270108137620): { orders, sent }.
 */
export async function readOptionOrders({ environment = 'PROD' } = {}) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('spconnect_option_orders', { p_environment: environment })
  if (error) throw new Error(error.message || 'What the builders sent could not be loaded.')
  const { orders, ...sent } = data
  return { orders: orders.map(toOrderRow), sent }
}

/** Like approveHyphenMessages, for who only reads the orders of a Lot. */
export async function approveOptionMessages(ids) {
  if (ids.length === 0) return
  const client = await requireSupabase()
  const { error } = await client.rpc('spconnect_option_orders_approve', { p_ids: ids })
  if (error) throw new Error(error.message || 'It could not be marked as approved.')
}

/**
 * The price of the builder for these Options of one Job, as if it was changed by hand in Plan Pricing (migration
 * 20270108137640). Answers { packages, differences, kept: [{ lot_id, option_id }] }.
 */
export async function takeBuilderPrices(items) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('use_builder_option_price', {
    p_items: items.map(({ lotId, optionId, price, from }) => ({ lot_id: Number(lotId), option_id: Number(optionId), price, ...(from !== null && { from }) })),
    p_reason: 'Price of the builder, accepted when its Option was approved',
  })
  if (error) throw new Error(error.message || 'The price of the builder could not be saved.')
  return data
}

/** Admin: what every message said, line by line, and the Options already billed (migration 20270108137600). */
export async function readHyphenActivity({ environment = 'PROD' } = {}) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('spconnect_activity', { p_environment: environment })
  if (error) throw new Error(error.message || 'What the builders sent could not be loaded.')
  return data ?? { messages: [], billed: [] }
}
