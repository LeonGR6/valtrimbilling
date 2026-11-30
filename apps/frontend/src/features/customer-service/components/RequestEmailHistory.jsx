import { useEffect, useState } from 'react'
import { Box, Typography } from '@mui/material'
import CheckCircleOutlineRoundedIcon from '@mui/icons-material/CheckCircleOutlineRounded'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import { listRequestEmails } from '../services/customerServiceEmailHistory.js'
import { emailHistoryText } from '../utils/automationHealth.js'

// The emails of this request (plan v2 step 1.3, decided 30 Nov 2026): read-only and folded
// at the end of the request, so it does not get in the way. Open it to check whether the
// customer got the confirmation or the reminder, for example when they say nothing came.
// Nothing is shown when the request has no emails.
export default function RequestEmailHistory({ requestId }) {
  const [loaded, setLoaded] = useState({ requestId: null, emails: [], error: '' })
  useEffect(() => {
    let active = true
    listRequestEmails(requestId)
      .then((emails) => { if (active) setLoaded({ requestId, emails, error: '' }) })
      .catch((error) => { if (active) setLoaded({ requestId, emails: [], error: error.message }) })
    return () => { active = false }
  }, [requestId])

  if (loaded.requestId !== requestId) return null
  if (loaded.error) {
    return <Typography variant="caption" sx={{ color: 'text.secondary' }}>{loaded.error}</Typography>
  }
  if (!loaded.emails.length) return null

  return (
    <Box component="details" aria-label="Emails of this request">
      <Typography component="summary" variant="subtitle2" sx={{ fontWeight: 800, cursor: 'pointer' }}>
        Emails ({loaded.emails.length})
      </Typography>
      <Box component="ul" sx={{ listStyle: 'none', pl: 0, my: 1 }}>
        {loaded.emails.map((email) => (
          <Box component="li" key={email.id} sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', py: 0.25 }}>
            {email.sent
              ? <CheckCircleOutlineRoundedIcon fontSize="small" sx={{ color: 'success.main' }} aria-label="Sent" />
              : <ErrorOutlineRoundedIcon fontSize="small" sx={{ color: 'error.main' }} aria-label="Failed" />}
            <Typography variant="body2">{emailHistoryText(email)}</Typography>
          </Box>
        ))}
      </Box>
    </Box>
  )
}
