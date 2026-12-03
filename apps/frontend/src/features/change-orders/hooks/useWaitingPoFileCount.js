import { useEffect, useState } from 'react'

import { useAuth } from '../../auth/context/useAuth.js'
import { countWaitingPoFiles } from '../services/changeOrderPoFileRepository.js'

/**
 * How many Purchase Order PDFs were uploaded and still wait for their Job. It is a reminder, so when it
 * cannot be read it is simply 0. `enabled` false does not ask.
 */
export function useWaitingPoFileCount(enabled = true) {
  const { profile } = useAuth()
  const [count, setCount] = useState(0)

  useEffect(() => {
    if (!enabled || !profile?.id) return undefined
    let current = true
    countWaitingPoFiles()
      .then((value) => { if (current) setCount(value) })
      .catch(() => { if (current) setCount(0) })
    return () => { current = false }
  }, [enabled, profile?.id])

  return enabled ? count : 0
}
