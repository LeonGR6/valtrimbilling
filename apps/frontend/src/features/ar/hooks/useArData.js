import { useCallback, useEffect, useState } from 'react'

import { useAuth } from '../../auth/context/useAuth.js'
import { BILLING_ROLES, canWork } from '../../auth/authorization/roleAccess.js'
import { getFacts, listChecks } from '../services/arRepository.js'
import { buildLedger } from '../utils/arLedger.js'

const READING_POLL_MS = 5000

/** Whether the person may receive checks, or only look. */
export function useCanWorkAr() {
  const { profile } = useAuth()
  return canWork(profile, BILLING_ROLES)
}

/**
 * What every Lot owes (`ledger`) and, with `withChecks`, the checks. Both are null until they arrive. While the AI
 * reads a check the list is read again every few seconds.
 */
export function useArData({ withChecks = true } = {}) {
  const [ledger, setLedger] = useState(null)
  const [checks, setChecks] = useState(null)
  const [error, setError] = useState(null)
  const [version, setVersion] = useState(0)
  const reload = useCallback(() => setVersion((value) => value + 1), [])

  useEffect(() => {
    let active = true
    Promise.allSettled([getFacts(), withChecks ? listChecks() : null]).then(([facts, list]) => {
      if (!active) return
      if (facts.status === 'fulfilled') setLedger(buildLedger(facts.value))
      if (list.status === 'fulfilled') setChecks(list.value)
      setError([facts, list].find(({ status }) => status === 'rejected')?.reason.message ?? null)
    })
    return () => { active = false }
  }, [version, withChecks])

  const reading = checks?.some((check) => check.readStatus === 'READING') ?? false
  useEffect(() => {
    if (!reading) return undefined
    let active = true
    const timer = setInterval(() => {
      listChecks().then((list) => active && setChecks(list)).catch(() => {})
    }, READING_POLL_MS)
    return () => { active = false; clearInterval(timer) }
  }, [reading])

  return { ledger, checks, error, reload }
}
