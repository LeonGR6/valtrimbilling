import { useCallback, useEffect, useState } from 'react'
import { loadChangeOrderPackagePos } from '../services/changeOrderPackagePos.js'

const NONE = []

/**
 * The builder POs of an Extra / CO for its Package PDF: `{ status: 'idle' | 'loading' | 'ready' | 'error', pos, error,
 * reload }`. Nothing is read without `changeOrderId`.
 */
export function useChangeOrderPackagePos(changeOrderId) {
  const [attempt, setAttempt] = useState(0)
  const key = changeOrderId ? `${changeOrderId}:${attempt}` : ''
  const [state, setState] = useState({ key: '', pos: NONE, error: '' })

  useEffect(() => {
    if (!key) return undefined
    let cancelled = false
    loadChangeOrderPackagePos(changeOrderId)
      .then((pos) => { if (!cancelled) setState({ key, pos, error: '' }) })
      .catch((loadError) => { if (!cancelled) setState({ key, pos: NONE, error: loadError.message }) })
    return () => { cancelled = true }
  }, [changeOrderId, key])

  const reload = useCallback(() => setAttempt((value) => value + 1), [])
  if (!key) return { status: 'idle', pos: NONE, error: '', reload }
  if (state.key !== key) return { status: 'loading', pos: NONE, error: '', reload }
  return { status: state.error ? 'error' : 'ready', pos: state.pos, error: state.error, reload }
}
