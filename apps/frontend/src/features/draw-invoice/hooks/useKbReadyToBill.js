import { useEffect, useState } from 'react'
import { requireSupabase } from '../../../services/api.js'

const NOTHING = { ready: [], waiting: { draws: 0, amount: 0 }, error: '' }

async function readReadyToBill() {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('kb_portal_ready_to_bill')
  if (error) throw new Error(error.message || 'What is ready to bill at KB Home could not be loaded.')
  return data
}

/**
 * The Lots and Draws KB Home already pays and no Package bills (migration 20270107122600). `refreshKey` changing reads
 * them again; what was there stays on screen meanwhile.
 */
export function useKbReadyToBill({ enabled = true, refreshKey = null } = {}) {
  const [state, setState] = useState(NOTHING)

  useEffect(() => {
    if (!enabled) return undefined
    let active = true
    readReadyToBill()
      .then((data) => { if (active) setState({ ...NOTHING, ...data }) })
      .catch((error) => { if (active) setState({ ...NOTHING, error: error.message }) })
    return () => { active = false }
  }, [enabled, refreshKey])

  return enabled ? state : NOTHING
}
