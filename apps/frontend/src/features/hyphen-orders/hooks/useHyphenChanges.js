import { useCallback, useEffect, useMemo, useState } from 'react'
import { acknowledgeHyphen, listOrderChanges } from '../services/hyphenOperationRepository.js'
import { CHANGE_KINDS, changesFor, toOrderChange } from '../services/hyphenChanges.js'

/** The orders the builder changed or cancelled that one area ('calendar' or 'billing') still has to look at. */
export function useHyphenChanges(area, { enabled = true, today }) {
  const [rows, setRows] = useState([])
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const reload = useCallback(() => setVersion((value) => value + 1), [])

  useEffect(() => {
    if (!enabled) return undefined
    let active = true
    listOrderChanges()
      .then((loaded) => { if (active) { setRows(loaded.map(toOrderChange)); setError('') } })
      .catch((loadError) => { if (active) setError(loadError.message) })
    return () => { active = false }
  }, [enabled, version])

  const changes = useMemo(() => changesFor(area, rows, today), [area, rows, today])
  const markSeen = useCallback(async (change) => {
    await acknowledgeHyphen(CHANGE_KINDS[area], [change.key])
    reload()
  }, [area, reload])

  return { changes, error, markSeen }
}
