import { useEffect, useState } from 'react'
import { requireSupabase } from '../../../services/api.js'

async function readPackageOrders(jobId) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('kb_portal_package_orders', { p_job_id: jobId })
  if (error) throw new Error(error.message || 'The KB Home orders could not be loaded.')
  return data
}

/**
 * The KB Home orders of a Job (migration 20270108137000), for `compareWithKb`: null for a Job of another Builder, and
 * while they load.
 */
export function useKbPackageOrders(jobId, { enabled = true } = {}) {
  const [state, setState] = useState({ jobId: null, orders: null, error: '' })
  const wanted = enabled && jobId != null ? Number(jobId) : null

  useEffect(() => {
    if (wanted === null) return undefined
    let active = true
    readPackageOrders(wanted)
      .then((orders) => { if (active) setState({ jobId: wanted, orders, error: '' }) })
      .catch((error) => { if (active) setState({ jobId: wanted, orders: null, error: error.message }) })
    return () => { active = false }
  }, [wanted])

  const current = wanted !== null && state.jobId === wanted
  return {
    orders: current ? state.orders : null,
    loading: wanted !== null && !current,
    error: current ? state.error : '',
  }
}
