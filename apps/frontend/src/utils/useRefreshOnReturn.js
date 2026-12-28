import { useEffect } from 'react'

const MAX_AGE_MS = 5 * 60_000

/**
 * Asks for fresh data when a page opens and when the person comes back to its tab. `refresh` gets the
 * age it may have (5 minutes) and does nothing when what is on screen is newer.
 */
export function useRefreshOnReturn(refresh) {
  useEffect(() => {
    const run = () => {
      if (document.visibilityState === 'visible') refresh(MAX_AGE_MS)
    }
    run()
    document.addEventListener('visibilitychange', run)
    return () => document.removeEventListener('visibilitychange', run)
  }, [refresh])
}
