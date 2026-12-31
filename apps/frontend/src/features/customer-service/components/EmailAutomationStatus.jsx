import { useState } from 'react'
import { Alert, Box, Button, Stack, Typography } from '@mui/material'
import { useToast } from '../../../components/common/Toasts'
import {
  emailAutomationDispatchErrors, emailAutomationMessage, emailSyncCursorExpired,
} from '../services/customerServiceEmailAutomation.js'

export default function EmailAutomationStatus({ status, error, onRefresh, onResetCursor }) {
  const toast = useToast()
  const [resetting, setResetting] = useState(false)
  const [resetError, setResetError] = useState(null)
  const message = error ? { severity: 'warning', text: error } : emailAutomationMessage(status)
  const codes = [status?.errorCode, status?.connectionError, status?.scan?.errorCode,
    ...emailAutomationDispatchErrors(status)
      .map((entry) => `${entry.kind}: ${entry.errorCode}${entry.httpStatus ? ` (${entry.httpStatus})` : ''}`)].filter(Boolean)
  // Checking the connection cannot clear an expired cursor, so that state offers the
  // restart instead. Only ADMIN gets it; the database refuses anyone else.
  const expired = !error && emailSyncCursorExpired(status) && Boolean(onResetCursor)
  const restart = async () => {
    setResetting(true)
    setResetError(null)
    try {
      await onResetCursor()
      toast('Outlook sync restarted.')
    } catch {
      setResetError('The sync cursor could not be restarted. Try again in a moment.')
    } finally {
      setResetting(false)
    }
  }
  const action = expired
    ? <Button color="inherit" disabled={resetting} onClick={() => { void restart() }}>
      {resetting ? 'Restarting…' : 'Restart sync cursor'}
    </Button>
    : message.severity === 'warning' && onRefresh
      ? <Button color="inherit" onClick={() => { void onRefresh() }}>Check connection</Button>
      : undefined
  return (
    <Alert severity={message.severity} variant="outlined" sx={{ mb: 2, flexWrap: { xs: 'wrap', sm: 'nowrap' },
      '& .MuiAlert-message': { flex: 1, minWidth: 0 }, '& .MuiAlert-action': { width: { xs: '100%', sm: 'auto' }, m: 0, pl: { xs: 4, sm: 2 } } }}
      action={action}>
      <Stack spacing={0.5}>
        <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{message.text}</Typography>
        {resetError && <Typography variant="body2" color="error">{resetError}</Typography>}
        {codes.length > 0 && <Box component="details"><Typography component="summary" variant="caption">Connection details</Typography>
          <Typography variant="caption">{codes.join(' · ')}</Typography></Box>}
      </Stack>
    </Alert>
  )
}
