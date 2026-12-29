import { useEffect, useState } from 'react'
import { Alert, CircularProgress } from '@mui/material'
import { getAuditEventChanges } from '../services/activityHistoryRepository.js'
import ChangesList from './ChangesList.jsx'

const MAX_CHANGES = 60

/** The changes an event keeps apart from the list; `children` is what to show when it has none. */
export default function StoredChanges({ eventId, children }) {
  const [changes, setChanges] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    let current = true
    getAuditEventChanges(eventId)
      .then((rows) => current && setChanges(rows))
      .catch((loadError) => current && setError(loadError.message || 'The changes could not be loaded.'))
    return () => { current = false }
  }, [eventId])

  if (error) return <Alert severity="error">{error}</Alert>
  if (!changes) return <CircularProgress size={24} aria-label="Loading changes" />
  if (changes.length === 0) return children
  return (
    <ChangesList
      changes={changes.slice(0, MAX_CHANGES)}
      moreChanges={Math.max(changes.length - MAX_CHANGES, 0)}
    />
  )
}
