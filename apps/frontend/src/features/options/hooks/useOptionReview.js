import { useCallback, useEffect, useMemo, useState } from 'react'

import { useHyphenToDo } from '../../hyphen-orders/hooks/useHyphenToDo.js'
import { getKbOptionReview } from '../../kb-orders/services/kbOrdersRepository.js'
import { buildOptionReview } from '../services/optionReview.js'

/** The Options of Hyphen and of KB Home, together. When one of them cannot be loaded, the other is shown all the same. */
export function useOptionReview({ isAdmin }) {
  const hyphen = useHyphenToDo({ onlyLots: !isAdmin })
  const [kb, setKb] = useState({ entries: null, error: null })
  const [version, setVersion] = useState(0)
  const { approvals, activity, jobs, reload: reloadHyphen } = hyphen

  useEffect(() => {
    let active = true
    getKbOptionReview()
      .then((entries) => { if (active) setKb({ entries, error: null }) })
      .catch((error) => { if (active) setKb((current) => ({ entries: current.entries ?? [], error: error.message })) })
    return () => { active = false }
  }, [version])

  const review = useMemo(() => buildOptionReview({ approvals, activity, kb: kb.entries, jobs }), [approvals, activity, kb.entries, jobs])
  const reload = useCallback(() => { setVersion((value) => value + 1); reloadHyphen() }, [reloadHyphen])

  return {
    review, approvals, activity, jobs, today: hyphen.today, reload,
    loading: hyphen.loading || kb.entries === null,
    errors: [...new Set([...hyphen.errors, kb.error].filter(Boolean))],
  }
}
