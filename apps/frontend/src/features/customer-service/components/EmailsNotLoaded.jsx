import { useState } from 'react'
import { Alert, Button } from '@mui/material'

// A request's emails could not be read (finding 18, 22 Dec 2026): it says so instead of showing
// them as not sent. Used by the Calendar visit, the waiting proposal and the Emails window.
export default function EmailsNotLoaded({ onRetry, sx }) {
  const [loading, setLoading] = useState(false)
  const retry = async () => {
    setLoading(true)
    try { await onRetry() } finally { setLoading(false) }
  }
  return (
    <Alert severity="warning" variant="outlined" sx={sx}
      action={<Button color="inherit" size="small" onClick={retry} disabled={loading}>{loading ? 'Loading…' : 'Retry'}</Button>}>
      Emails could not be loaded.
    </Alert>
  )
}
