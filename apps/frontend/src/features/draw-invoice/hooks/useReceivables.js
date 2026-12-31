import { useCallback, useEffect, useState } from 'react'
import { useAuth } from '../../auth/context/useAuth.js'
import { refreshAllQuickbooksPayments } from '../services/quickbooksRepository.js'
import { listOpenReceivables } from '../services/receivablesRepository.js'
import { BILLING_ROLES, canWork } from '../../auth/authorization/roleAccess.js'

const NO_RECORDS = []

/**
 * The open invoices for the A/R screen and for what Home says is still to collect.
 * While a new reading loads, the last one stays on screen. `refreshFromQuickbooks`
 * asks QuickBooks for the current balances first (the scheduler does the same every
 * 30 minutes) and then reads again. `hasLoaded` is false until a reading succeeds: an
 * empty list means nothing is owed only when it is true. With `enabled` false (a role
 * that does not see A/R) nothing is read and the list is empty.
 */
export function useReceivables({ enabled = true } = {}) {
  const { profile } = useAuth()
  const [reloads, setReloads] = useState(0)
  const [loaded, setLoaded] = useState({
    key: null, records: NO_RECORDS, hasLoaded: false, error: null,
  })
  const [checking, setChecking] = useState(false)
  const [checkError, setCheckError] = useState(null)
  const canCheckPayments = canWork(profile?.roles, BILLING_ROLES)
  const key = `${profile?.id}:${reloads}`
  const active = enabled && Boolean(profile?.id)

  useEffect(() => {
    if (!active) return undefined

    let cancelled = false
    listOpenReceivables()
      .then((records) => {
        if (!cancelled) setLoaded({ key, records, hasLoaded: true, error: null })
      })
      .catch((error) => {
        if (!cancelled) setLoaded((current) => ({ ...current, key, error: error.message }))
      })
    return () => {
      cancelled = true
    }
  }, [active, key])

  const reload = useCallback(() => setReloads((count) => count + 1), [])

  const refreshFromQuickbooks = useCallback(async () => {
    setChecking(true)
    setCheckError(null)
    try {
      await refreshAllQuickbooksPayments()
      setReloads((count) => count + 1)
    } catch (error) {
      setCheckError(error.message || 'QuickBooks could not be checked.')
    } finally {
      setChecking(false)
    }
  }, [])

  return {
    records: enabled ? loaded.records : NO_RECORDS,
    hasLoaded: enabled && loaded.hasLoaded,
    loading: active && loaded.key !== key,
    error: enabled ? loaded.error : null,
    reload,
    canCheckPayments,
    checking,
    checkError,
    refreshFromQuickbooks,
  }
}
