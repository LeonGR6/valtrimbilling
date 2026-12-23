import { useEffect, useState } from 'react'
import { requireSupabase } from '../../../services/api.js'
import { toDrawOrder } from '../utils/hyphenPackageCheck.js'

async function listDrawOrders(jobId) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('spconnect_draw_orders', { p_job_id: Number(jobId) })
  if (error) throw new Error(error.message || 'The Hyphen orders could not be loaded.')
  return (data ?? []).map(toDrawOrder)
}

/**
 * The builder's POs of a Job that came through Hyphen (migration 20270108136400). With `enabled` false, or for a
 * Job without a Hyphen order, there are none.
 */
export function useHyphenDrawOrders(jobId, { enabled = true } = {}) {
  const [state, setState] = useState({ jobId: null, orders: [], error: '' })
  const wanted = enabled && jobId != null ? Number(jobId) : null

  useEffect(() => {
    if (wanted === null) return undefined
    let active = true
    listDrawOrders(wanted)
      .then((orders) => { if (active) setState({ jobId: wanted, orders, error: '' }) })
      .catch((error) => { if (active) setState({ jobId: wanted, orders: [], error: error.message }) })
    return () => { active = false }
  }, [wanted])

  const current = wanted !== null && state.jobId === wanted
  return {
    orders: current ? state.orders : [],
    loading: wanted !== null && !current,
    error: current ? state.error : '',
  }
}
