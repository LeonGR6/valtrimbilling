import { useCallback, useEffect, useState } from 'react'
import { listRequestEmails } from '../services/customerServiceEmailHistory.js'

// The emails of a request, newest first, with their resend options (10 Dec 2026): for its
// Emails list, the waiting proposal and the visit card. reload reads them again after a
// resend. requestId null loads nothing.
export function useRequestEmails(requestId) {
  const [loaded, setLoaded] = useState({ requestId: null, emails: [], error: '' })
  const load = useCallback(() => listRequestEmails(requestId)
    .then((emails) => ({ requestId, emails, error: '' }))
    .catch((error) => ({ requestId, emails: [], error: error.message })), [requestId])
  useEffect(() => {
    if (requestId == null) return undefined
    let active = true
    load().then((next) => { if (active) setLoaded(next) })
    return () => { active = false }
  }, [load, requestId])
  const reload = useCallback(async () => setLoaded(await load()), [load])
  const ready = requestId != null && loaded.requestId === requestId
  return { ready, emails: ready ? loaded.emails : [], error: ready ? loaded.error : '', reload }
}
