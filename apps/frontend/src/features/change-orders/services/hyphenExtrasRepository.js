import { requireSupabase } from '../../../services/api.js'
import { toHyphenExtra } from '../utils/hyphenExtras.js'
import { changeOrderErrorMessage } from './changeOrderRecord.js'

// The Hyphen orders are only reached through the functions of migration 20270108136300.

function fail(error, fallback) {
  throw new Error(changeOrderErrorMessage(error, fallback), { cause: error })
}

export async function listHyphenExtras() {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('spconnect_extra_orders')
  if (error) fail(error, 'The Hyphen orders could not be loaded.')
  return (data ?? []).map(toHyphenExtra)
}

/** Creates every confirmed one, or none. Returns [{ number, linked }]. */
export async function createHyphenExtras(payload) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('spconnect_create_change_orders', { p_orders: payload })
  if (error) fail(error)
  return data ?? []
}

export async function dismissHyphenExtra(orderId, dismissed) {
  const client = await requireSupabase()
  const { error } = await client.rpc('spconnect_extra_order_dismiss', { p_order_id: orderId, p_dismissed: dismissed })
  if (error) fail(error, 'The change could not be saved.')
}
