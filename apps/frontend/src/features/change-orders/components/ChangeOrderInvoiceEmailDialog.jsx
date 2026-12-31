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
  Divider,
  FormControlLabel,
  MenuItem,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material'
import { useToast } from '../../../components/common/Toasts'

import { formatMoment } from '../../../utils/format.js'
import { EmailStatusChip } from '../../purchasing/components/PurchasingEmails.jsx'
import { invalidRecipients, parseRecipients } from '../../purchasing/services/purchasingRecord.js'
import {
  EMAIL_WEEKDAYS,
  getInvoiceEmailSettings,
  previewInvoiceEmail,
  saveInvoiceEmailSettings,
  sendInvoiceEmailNow,
} from '../services/changeOrderInvoiceEmail.js'

const MOST = 10
const KIND_LABELS = { WEEKLY: 'Automatic, to ', MANUAL: 'Sent by hand, to ', TEST: 'Test copy to ' }

/**
 * The email with the Extras / COs to invoice: who receives it, sending it now or every week, how it looks now, and the
 * last ones sent. Both ways use the same recipients.
 */
export default function ChangeOrderInvoiceEmailDialog({ onClose }) {
  const toast = useToast()
  const [settings, setSettings] = useState(null)
  // null = as saved.
  const [draft, setDraft] = useState(null)
  const [preview, setPreview] = useState(null)
  const [previewError, setPreviewError] = useState(null)
  const [busy, setBusy] = useState(null)
  const [message, setMessage] = useState(null)
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    let active = true
    getInvoiceEmailSettings()
      .then((data) => { if (active) setSettings(data) })
      .catch((error) => { if (active) setMessage({ severity: 'error', text: error.message }) })
    return () => { active = false }
  }, [])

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
    setConfirming(false)
    setDraft({ ...form, ...part })
  }
  const recipients = parseRecipients(form.text)
  const invalid = invalidRecipients(recipients)
  const problem = invalid.length > 0
    ? `Not an email address: ${invalid.join(', ')}`
    : recipients.length > MOST
      ? `At most ${MOST} recipients.`
      : form.enabled && recipients.length === 0
        ? 'Add who receives the email, or turn the weekly one off.'
        : ''
  const locked = settings === null || busy !== null

  const save = () => act('save', async () => {
    await saveInvoiceEmailSettings({ enabled: form.enabled, recipients, weekday: form.weekday })
    setSettings(await getInvoiceEmailSettings())
    setDraft(null)
    toast('Weekly email settings saved.')
    setMessage({
      severity: 'success',
      text: form.enabled
        ? `Saved. It goes out every ${EMAIL_WEEKDAYS.find(({ value }) => value === form.weekday)?.label}.`
        : 'Saved. The weekly email is off.',
    })
  })
  const sendNow = () => act('send', async () => {
    setConfirming(false)
    try {
      const result = await sendInvoiceEmailNow(recipients)
      toast(`Email sent to ${result.recipients.join(', ')}.`)
      setMessage({ severity: 'success', text: `Sent to ${result.recipients.join(', ')}.` })
    } finally {
      // Sent or not, it is in the list below; and the recipients were saved. The switch and the day still wait for Save.
      const saved = await getInvoiceEmailSettings().catch(() => null)
      if (saved) {
        setSettings(saved)
        const sameRecipients = saved.recipients.join() === recipients.join()
        if (sameRecipients && form.enabled === saved.enabled && form.weekday === saved.weekday) setDraft(null)
      }
    }
  })

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="lg" aria-labelledby="weekly-co-email-title">
      <DialogTitle id="weekly-co-email-title">
        <Typography variant="h5" component="span" sx={{ display: 'block', fontWeight: 750 }}>
          Email: Extras / COs to invoice
        </Typography>
        <Typography variant="body2" color="textSecondary" component="span" sx={{ display: 'block' }}>
          The approved Extras / COs with no invoice yet. Send it yourself, or let it go out every week. It
          invoices nothing.
        </Typography>
      </DialogTitle>
      <DialogContent dividers>
        <Box sx={{ display: 'grid', gap: 3, alignItems: 'start', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: '300px minmax(0, 1fr)' } }}>
          <Stack spacing={2}>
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

            {confirming ? (
              <Box sx={{ p: 1.5, border: 1, borderColor: 'primary.main', borderRadius: 1 }}>
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                  Send it now to {recipients.join(', ')}?
                </Typography>
                <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
                  <Button size="small" variant="contained" disableElevation disabled={locked} onClick={sendNow}>Send</Button>
                  <Button size="small" color="inherit" disabled={locked} onClick={() => setConfirming(false)}>Cancel</Button>
                </Stack>
              </Box>
            ) : (
              <Button
                variant="contained"
                disableElevation
                disabled={locked || problem !== '' || recipients.length === 0}
                onClick={() => {
                  setMessage(null)
                  setConfirming(true)
                }}
              >
                {busy === 'send' ? 'Sending…' : 'Send now'}
              </Button>
            )}

            <Divider>or</Divider>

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
              disabled={locked || !form.enabled}
              onChange={(event) => change({ weekday: Number(event.target.value) })}
              helperText="Shortly after 8 AM, California time. With nothing to invoice there is no email."
              fullWidth
            >
              {EMAIL_WEEKDAYS.map(({ value, label }) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
            </TextField>
            <Button variant="outlined" disabled={locked || draft === null || problem !== ''} onClick={save}>
              {busy === 'save' ? 'Saving…' : 'Save'}
            </Button>
            {message && <Alert severity={message.severity}>{message.text}</Alert>}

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
                        {KIND_LABELS[email.kind] ?? 'To '}{email.recipients.join(', ')}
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
