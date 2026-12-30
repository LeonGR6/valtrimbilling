import { useCallback, useEffect, useState } from 'react'
import { listRequestEmails } from '../services/customerServiceEmailHistory.js'

const retryCheckMs = 60_000

// The emails of a request, newest first, with their resend options (10 Dec 2026): for its
// Emails list, the waiting proposal and the visit card. reload reads them again after a
// resend. requestId null loads nothing. While a visit reminder waits for its retry they are read
// every minute, so its button comes back on its own (finding 8, 30 Dec 2026); a failed read there
// keeps the list on screen.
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
  const retryPending = ready && loaded.emails.some((email) => email.retry)
  useEffect(() => {
    if (!retryPending) return undefined
    let active = true
    const timer = setInterval(() => {
      load().then((next) => { if (active && !next.error) setLoaded(next) })
    }, retryCheckMs)
    return () => { active = false; clearInterval(timer) }
  }, [load, retryPending])
  return { ready, emails: ready ? loaded.emails : [], error: ready ? loaded.error : '', reload }
}
