import { useEffect, useState } from 'react'
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
  Stack,
  Typography,
} from '@mui/material'
import EmailRoundedIcon from '@mui/icons-material/EmailRounded'
import { sequenceSheetEmailPreviewDocument } from '../../sequence-sheets/services/sequenceSheetEmailRecord.js'
import { previewDateNotice, sendDateNotice } from '../services/dateNoticeRepository.js'

/**
 * The email that asks the Jobsite Superintendent to confirm the dates that were just saved, to read before it leaves.
 * The dates are already on the Calendar: closing this only leaves the Superintendent without the email.
 */
export default function DateNoticeDialog({ notice, onClose, onSent }) {
  const { activityId, items } = notice
  const [preview, setPreview] = useState(null)
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [result, setResult] = useState(null)
  // One per window: pressing Send again after a doubt never sends twice.
  const [requestId] = useState(() => crypto.randomUUID())

  useEffect(() => {
    let active = true
    previewDateNotice({ activityId, items })
      .then((loaded) => { if (active) setPreview(loaded) })
      .catch((loadError) => { if (active) setError(loadError.message) })
    return () => { active = false }
  }, [activityId, items])

  const send = async () => {
    setSending(true)
    setError('')
    try {
      const sent = await sendDateNotice({ activityId, items, requestId })
      // Only on a developer's computer: nothing was sent, and the answer page can be opened from here.
      if (sent.answerLink) setResult(sent)
      else onSent(`Email sent to ${preview.recipient.name}. The Calendar will show the answer.`)
    } catch (sendError) {
      setError(sendError.message)
    } finally {
      setSending(false)
    }
  }
  const close = result ? () => onSent('') : onClose

  return (
    <Dialog open onClose={sending ? undefined : close} fullWidth maxWidth="sm" aria-labelledby="date-notice-title">
      <DialogTitle id="date-notice-title">
        <Typography variant="h6" component="span" sx={{ display: 'block', fontWeight: 700 }}>
          {preview ? `Ask ${preview.recipient.name} to confirm` : 'Ask the Superintendent to confirm'}
        </Typography>
        <Typography variant="body2" color="text.secondary" component="span">The new date is saved. This email asks to confirm it.</Typography>
      </DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          {error && <Alert severity="error">{error}</Alert>}
          {!preview && !error && (
            <Stack sx={{ alignItems: 'center', py: 6 }}><CircularProgress size={28} aria-label="Preparing the email" /></Stack>
          )}
          {result && (
            <Alert severity="info">
              Local copy: no email was sent.{' '}
              <Link href={result.answerLink} target="_blank" rel="noreferrer" color="inherit">Open the page the Superintendent would see</Link>
            </Alert>
          )}
          {preview && !result && (
            <>
              {preview.mode === 'OFF' && (
                <Alert severity="warning">Sending these emails is not turned on yet. This is only how it will look.</Alert>
              )}
              <Box>
                <Typography variant="body2"><Box component="span" sx={{ color: 'text.secondary' }}>To</Box> {preview.recipient.name} · {preview.recipient.email}</Typography>
                {preview.sender && (
                  <Typography variant="body2"><Box component="span" sx={{ color: 'text.secondary' }}>From</Box> {preview.sender.name} · {preview.sender.email}</Typography>
                )}
                <Typography variant="body2"><Box component="span" sx={{ color: 'text.secondary' }}>Subject</Box> {preview.rendered.subject}</Typography>
              </Box>
              <Box
                component="iframe"
                title="Email to the Superintendent"
                srcDoc={sequenceSheetEmailPreviewDocument(preview.rendered.html)}
                sandbox=""
                sx={{ display: 'block', width: '100%', height: 460, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: '#f8fafc' }}
              />
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 2 }}>
        <Button color="inherit" onClick={close} disabled={sending}>{result ? 'Close' : 'Don\'t send'}</Button>
        {!result && (
          <Button
            variant="contained"
            disableElevation
            startIcon={<EmailRoundedIcon />}
            onClick={send}
            disabled={!preview || preview.mode === 'OFF' || sending}
          >
            {sending ? 'Sending…' : 'Send email'}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  )
}
