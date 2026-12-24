import { useCallback, useEffect, useState } from 'react'
import { listHyphenExtras } from '../services/hyphenExtrasRepository.js'
import { groupHyphenExtras } from '../utils/hyphenExtras.js'

/** The extra work of the Hyphen orders, grouped by what to do with it. `groups` is null while it loads. */
export function useHyphenExtras({ enabled = true } = {}) {
  const [groups, setGroups] = useState(null)
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const reload = useCallback(() => setVersion((value) => value + 1), [])

  useEffect(() => {
    if (!enabled) return undefined
    let active = true
    listHyphenExtras()
      .then((orders) => { if (active) { setGroups(groupHyphenExtras(orders)); setError('') } })
      .catch((loadError) => { if (active) setError(loadError.message) })
    return () => { active = false }
  }, [enabled, version])

  return { groups, error, reload }
}
