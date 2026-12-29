import { useEffect, useState } from 'react'
import { findPackagesByPo } from '../services/packagePoSearch.js'
import { canBePoNumber } from '../utils/packagePoMatches.js'

const NONE = new Map()
const WAIT_MS = 350

/**
 * The Packages that bill a Purchase Order with this number: `{ matches, loading, error }`, `matches` being a Map of the
 * Package id to what matched ("PO 1274-C-000123"). It asks once the person stops typing, and only for a text that can
 * be a number. While a new search is on its way nothing of the previous one is given.
 */
export function usePackagesByPo(search) {
  const term = String(search ?? '').trim()
  const active = canBePoNumber(term)
  const [found, setFound] = useState({ term: '', matches: NONE, error: null })

  useEffect(() => {
    if (!active) return undefined

    let cancelled = false
    const timer = setTimeout(() => {
      findPackagesByPo(term)
        .then((matches) => {
          if (!cancelled) setFound({ term, matches, error: null })
        })
        .catch((error) => {
          if (!cancelled) setFound({ term, matches: NONE, error: error.message })
        })
    }, WAIT_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [active, term])

  const current = active && found.term === term
  return {
    matches: current ? found.matches : NONE,
    loading: active && !current,
    error: current ? found.error : null,
  }
}
