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
  FormControlLabel,
  MenuItem,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material'

import { formatMoment } from '../../../utils/format.js'
import { EmailStatusChip } from '../../purchasing/components/PurchasingEmails.jsx'
import { invalidRecipients, parseRecipients } from '../../purchasing/services/purchasingRecord.js'
import {
  EMAIL_WEEKDAYS,
  getInvoiceEmailSettings,
  previewInvoiceEmail,
  saveInvoiceEmailSettings,
  sendInvoiceEmailTest,
} from '../services/changeOrderInvoiceEmail.js'

const MOST = 10

/** The switch, the day and the recipients of the weekly email, how it looks now, and the last ones sent. */
export default function ChangeOrderInvoiceEmailDialog({ onClose }) {
  const [settings, setSettings] = useState(null)
  // null = as saved.
  const [draft, setDraft] = useState(null)
  const [preview, setPreview] = useState(null)
  const [previewError, setPreviewError] = useState(null)
  const [busy, setBusy] = useState(null)
  const [message, setMessage] = useState(null)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    let active = true
    getInvoiceEmailSettings()
      .then((data) => { if (active) setSettings(data) })
      .catch((error) => { if (active) setMessage({ severity: 'error', text: error.message }) })
    return () => { active = false }
  }, [version])

  useEffect(() => {
    let active = true
    previewInvoiceEmail()
      .then((data) => { if (active) setPreview(data) })
      .catch((error) => { if (active) setPreviewError(error.message) })
    return () => { active = false }
  }, [])

  const act = async (name, work) => {
    setBusy(name)
    setMessage(null)
    try {
      await work()
    } catch (error) {
      setMessage({ severity: 'error', text: error.message })
    } finally {
      setBusy(null)
    }
  }

  const form = draft ?? {
    enabled: settings?.enabled ?? false,
    weekday: settings?.weekday ?? 1,
    text: (settings?.recipients ?? []).join('\n'),
  }
  const change = (part) => {
    setMessage(null)
    setDraft({ ...form, ...part })
  }
  const recipients = parseRecipients(form.text)
  const invalid = invalidRecipients(recipients)
  const problem = invalid.length > 0
    ? `Not an email address: ${invalid.join(', ')}`
    : recipients.length > MOST
      ? `At most ${MOST} recipients.`
      : form.enabled && recipients.length === 0
        ? 'Add who receives the email, or turn it off.'
        : ''
  const locked = settings === null || busy !== null

  const save = () => act('save', async () => {
    await saveInvoiceEmailSettings({ enabled: form.enabled, recipients, weekday: form.weekday })
    setSettings(await getInvoiceEmailSettings())
    setDraft(null)
    setMessage({ severity: 'success', text: form.enabled ? 'Saved. The email is on.' : 'Saved. The email is off.' })
  })
  const sendTest = () => act('test', async () => {
    const result = await sendInvoiceEmailTest()
    setMessage({ severity: 'success', text: `Test copy sent to ${result.recipients.join(', ')}.` })
    setVersion((value) => value + 1)
  })

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="lg" aria-labelledby="weekly-co-email-title">
      <DialogTitle id="weekly-co-email-title">
        <Typography variant="h5" component="span" sx={{ display: 'block', fontWeight: 750 }}>
          Weekly email: Extras / COs to invoice
        </Typography>
        <Typography variant="body2" color="textSecondary" component="span" sx={{ display: 'block' }}>
          Once a week, the approved Extras / COs that are on no Package yet. It invoices nothing, and with nothing to
          invoice there is no email.
        </Typography>
      </DialogTitle>
      <DialogContent dividers>
        <Box sx={{ display: 'grid', gap: 3, alignItems: 'start', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: '300px minmax(0, 1fr)' } }}>
          <Stack spacing={2}>
            <FormControlLabel
              control={(
                <Switch
                  checked={form.enabled}
                  disabled={locked}
                  onChange={(event) => change({ enabled: event.target.checked })}
                />
              )}
              label="Send it every week"
            />
            <TextField
              select
              size="small"
              label="Day"
              value={form.weekday}
              disabled={locked}
              onChange={(event) => change({ weekday: Number(event.target.value) })}
              helperText="Shortly after 8 AM, California time."
              fullWidth
            >
              {EMAIL_WEEKDAYS.map(({ value, label }) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
            </TextField>
            <TextField
              label="Recipients"
              size="small"
              multiline
              minRows={3}
              value={form.text}
              disabled={locked}
              onChange={(event) => change({ text: event.target.value })}
              error={Boolean(problem)}
              helperText={problem || `One address per line, ${MOST} at most. Only active users or people of the company.`}
              fullWidth
            />
            {message && <Alert severity={message.severity}>{message.text}</Alert>}
            <Button
              variant="contained"
              disableElevation
              disabled={locked || draft === null || problem !== ''}
              onClick={save}
            >
              {busy === 'save' ? 'Saving…' : 'Save'}
            </Button>
            <Button variant="outlined" disabled={locked} onClick={sendTest}>
              {busy === 'test' ? 'Sending…' : 'Send me a test copy'}
            </Button>

            {settings?.emails.length > 0 && (
              <Box>
                <Typography variant="subtitle2" component="h3" sx={{ fontWeight: 700, mb: 0.5 }}>Last emails</Typography>
                <Stack spacing={1}>
                  {settings.emails.map((email) => (
                    <Box key={email.id}>
                      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                        <Typography variant="body2">{formatMoment(email.createdAt)}</Typography>
                        <EmailStatusChip status={email.status === 'QUEUED' ? 'SENDING' : email.status} />
                      </Stack>
                      <Typography variant="caption" color="textSecondary" component="div" sx={{ overflowWrap: 'anywhere' }}>
                        {email.kind === 'TEST' ? 'Test copy to ' : 'To '}{email.recipients.join(', ')}
                      </Typography>
                      {email.error && <Typography variant="caption" color="error" component="div">{email.error}</Typography>}
                    </Box>
                  ))}
                </Stack>
              </Box>
            )}
          </Stack>

          <Box>
            <Typography variant="subtitle2" component="h3" sx={{ fontWeight: 700, mb: 1 }}>As it would go now</Typography>
            {previewError && <Alert severity="error">{previewError}</Alert>}
            {!preview && !previewError && (
              <Box sx={{ display: 'grid', placeItems: 'center', py: 8 }}>
                <CircularProgress size={28} aria-label="Preparing the email" />
              </Box>
            )}
            {preview && (
              <>
                <Typography variant="body2" sx={{ mb: 1 }}>Subject: {preview.subject}</Typography>
                {/* The email exactly as the function builds it; sandboxed, with no scripts. */}
                <Box
                  component="iframe"
                  title="Email preview"
                  sandbox=""
                  srcDoc={preview.html}
                  sx={{ display: 'block', width: '100%', height: '62vh', border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: '#fff' }}
                />
              </>
            )}
          </Box>
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 2 }}>
        <Button color="inherit" onClick={onClose} disabled={busy !== null}>Close</Button>
      </DialogActions>
    </Dialog>
  )
}
