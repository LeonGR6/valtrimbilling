import { useCallback, useEffect, useRef, useState } from 'react'

import { downloadKbFiles } from '../services/kbOrdersRepository.js'

/** Downloads the PDFs that are missing, a few per call, one division after the other, until none is left or one stops. */
export function useKbFiles(onSaved) {
  const [state, setState] = useState({ downloading: false, saved: 0, message: null, error: null })
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const download = useCallback(async (divisions) => {
    setState({ downloading: true, saved: 0, message: null, error: null })
    const errors = []
    let saved = 0
    let failed = 0
    for (const division of divisions) {
      try {
        let more = true
        while (more && alive.current) {
          const part = await downloadKbFiles({ division })
          saved += part.saved
          failed += part.failed
          // Neither saved nor failed: the time was over before the first one.
          more = part.more && part.saved + part.failed > 0
          if (!alive.current) return
          setState((current) => ({ ...current, saved }))
          onSaved()
        }
      } catch (error) {
        errors.push(error.message)
      }
    }
    if (!alive.current) return
    onSaved()
    setState({
      downloading: false, saved,
      message: `${saved} ${saved === 1 ? 'PDF' : 'PDFs'} saved${failed ? `, ${failed} could not be downloaded` : ''}.`,
      error: [...new Set(errors)].join(' ') || null,
    })
  }, [onSaved])

  return { ...state, download }
}
