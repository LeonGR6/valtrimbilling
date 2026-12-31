import { useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material'
import { useToast } from '../../../components/common/Toasts'

import { CatalogEmptyState, CatalogSkeletonRows } from '../../../components/common/CatalogPage'
import { EMAIL_STATUS, dash, invalidRecipients, parseRecipients } from '../services/purchasingRecord.js'
import { previewReportEmail, sendReport, sendReportTest, setReportRecipients } from '../services/purchasingRepository.js'

// The purchasing reports by email, in pieces the page places where they belong: the email actions next to
// each report (Reports), who receives them (Setup) and every email sent (History).

const boxSx = { border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }

const dateTime = (value) => (value
  ? new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  : '—')

export function EmailStatusChip({ status }) {
  const known = EMAIL_STATUS[status]
  return <Chip size="small" variant="outlined" color={known?.color ?? 'default'} label={known?.label ?? status} />
}

function RecipientsDialog({ recipients, onClose, onSaved }) {
  const [text, setText] = useState(recipients.join('\n'))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const parsed = parseRecipients(text)
  const invalid = invalidRecipients(parsed)

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      onSaved(await setReportRecipients(parsed))
    } catch (saveError) {
      setError(saveError.message)
      setSaving(false)
    }
  }

  return (
    <Dialog open onClose={() => !saving && onClose()} maxWidth="sm" fullWidth>
      <DialogTitle>Report recipients</DialogTitle>
      <DialogContent>
        <DialogContentText sx={{ mb: 2 }}>
          Every purchasing report goes to all of them in one email. One address per line.
        </DialogContentText>
        <TextField
          autoFocus
          fullWidth
          multiline
          minRows={3}
          value={text}
          onChange={(event) => setText(event.target.value)}
          error={invalid.length > 0}
          helperText={invalid.length ? `Not an email address: ${invalid.join(', ')}` : `${parsed.length} recipient${parsed.length === 1 ? '' : 's'}`}
        />
        {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={saving || invalid.length > 0 || parsed.length > 10}>Save</Button>
      </DialogActions>
    </Dialog>
  )
}

/** Who receives the reports, with its editor. */
export function RecipientsCard({ settings, onSaved }) {
  const [editing, setEditing] = useState(false)
  const recipients = settings?.report_recipients ?? []
  return (
    <Box sx={{ ...boxSx, p: 2 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ justifyContent: 'space-between', alignItems: { sm: 'flex-start' } }}>
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>Report recipients</Typography>
          <Typography variant="body2" color="textSecondary" sx={{ mb: 1 }}>
            Every purchasing report goes to all of them in one email, from the company mailbox.
          </Typography>
          {settings === null ? (
            <Typography variant="body2" color="textSecondary">Loading…</Typography>
          ) : recipients.length ? (
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
              {recipients.map((address) => <Chip key={address} size="small" label={address} />)}
            </Stack>
          ) : (
            <Typography variant="body2" sx={{ fontWeight: 600 }}>No recipients yet.</Typography>
          )}
        </Box>
        <Button variant="outlined" onClick={() => setEditing(true)} disabled={settings === null} sx={{ flexShrink: 0 }}>
          Edit recipients
        </Button>
      </Stack>
      {editing && (
        <RecipientsDialog
          recipients={recipients}
          onClose={() => setEditing(false)}
          onSaved={(saved) => {
            setEditing(false)
            onSaved(saved)
          }}
        />
      )}
    </Box>
  )
}

function PreviewDialog({ preview, onClose }) {
  return (
    <Dialog open onClose={onClose} maxWidth="xl" fullWidth>
      <DialogTitle sx={{ pb: 0.5 }}>{preview.subject}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="textSecondary" sx={{ mb: 1.5 }}>
          To: {preview.recipients.length ? preview.recipients.join(', ') : 'no recipients yet'} ·
          {' '}{preview.rowCount} row{preview.rowCount === 1 ? '' : 's'}
          {preview.rowCount === 0 && ' · an empty report is not sent'}
        </Typography>
        {/* The email exactly as built by the function; sandboxed with no scripts. */}
        <Box
          component="iframe"
          title="Email preview"
          sandbox=""
          srcDoc={preview.html}
          sx={{ width: '100%', height: '70vh', border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: '#fff' }}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  )
}

function outcomeText(report, answer, test) {
  if (answer.status === 'SENT') return `${test ? 'Test copy of ' : ''}${report.label} sent to ${answer.recipients.join(', ')}.`
  if (answer.status === 'SKIPPED_EMPTY') return `${report.label} has nothing to report: no email was sent.`
  if (answer.status === 'ALREADY_SENT') return `${report.label} was already sent today. Use Send again to send it twice.`
  return `${report.label}: ${answer.error ?? 'the email may not have been sent.'}`
}

/**
 * The email of one report of the run: its preview, a test copy to oneself, and (only while report emails are
 * on) the real send, once a day unless sent again on purpose.
 */
export function ReportEmailBar({ runId, report, rowCount, settings, lastEmail, onSent }) {
  const toast = useToast()
  const [busy, setBusy] = useState(null)
  const [preview, setPreview] = useState(null)
  const [resend, setResend] = useState(false)
  const [message, setMessage] = useState(null)
  const enabled = Boolean(settings?.report_emails_enabled)
  const recipients = settings?.report_recipients ?? []

  const act = async (key, action) => {
    setBusy(key)
    setMessage(null)
    try {
      await action()
    } catch (actionError) {
      setMessage({ severity: 'error', text: actionError.message })
    } finally {
      setBusy(null)
    }
  }

  const sendNow = (again) => act('send', async () => {
    const answer = await sendReport(runId, report.key, { again })
    setResend(false)
    toast(outcomeText(report, answer, false), answer.status === 'SENT' ? 'success' : 'info')
    setMessage({ severity: answer.status === 'SENT' ? 'success' : 'info', text: outcomeText(report, answer, false) })
    onSent?.()
  })

  return (
    <Box>
      <Stack
        direction={{ xs: 'column', xl: 'row' }}
        spacing={1.25}
        sx={{ alignItems: { xl: 'center' }, justifyContent: 'space-between', py: 1.25, px: 2, ...boxSx }}
      >
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>{report.subject} — MM/DD/YYYY</Typography>
          <Typography variant="body2" color="textSecondary">
            {enabled
              ? recipients.length ? `Goes to ${recipients.join(', ')} with the scheduled run.` : 'No recipients yet: add them in Setup.'
              : 'Report emails are off: the outside automation sends this report. Only a test copy goes out from here.'}
          </Typography>
        </Box>
        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', flexShrink: 0 }}>
          {lastEmail && (
            <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
              <Typography variant="caption" color="textSecondary">Today</Typography>
              <EmailStatusChip status={lastEmail.status} />
            </Stack>
          )}
          <Button size="small" variant="outlined" disabled={busy !== null} onClick={() => act('preview', async () => setPreview(await previewReportEmail(runId, report.key)))}>
            {busy === 'preview' ? <CircularProgress size={16} /> : 'Preview'}
          </Button>
          <Button
            size="small"
            variant="outlined"
            disabled={busy !== null || rowCount === 0}
            onClick={() => act('test', async () => {
              const answer = await sendReportTest(runId, report.key)
              setMessage({ severity: answer.status === 'SENT' ? 'success' : 'info', text: outcomeText(report, answer, true) })
              onSent?.()
            })}
          >
            {busy === 'test' ? <CircularProgress size={16} /> : 'Send test to me'}
          </Button>
          {enabled && (
            <Button
              size="small"
              variant="contained"
              disabled={busy !== null || rowCount === 0 || recipients.length === 0}
              onClick={() => (lastEmail && lastEmail.status !== 'FAILED' && lastEmail.status !== 'SKIPPED_EMPTY' ? setResend(true) : sendNow(false))}
            >
              {busy === 'send' ? <CircularProgress size={16} color="inherit" /> : lastEmail?.status === 'SENT' ? 'Send again' : 'Send'}
            </Button>
          )}
        </Stack>
      </Stack>
      {message && <Alert severity={message.severity} onClose={() => setMessage(null)} sx={{ mt: 1 }}>{message.text}</Alert>}
      {preview && <PreviewDialog preview={preview} onClose={() => setPreview(null)} />}
      <Dialog open={resend} onClose={() => busy === null && setResend(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Send this report again?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {`${report.label} already went out today (or may have). Sending it again emails ${recipients.join(', ')} a second time.`}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setResend(false)} disabled={busy !== null}>Cancel</Button>
          <Button variant="contained" onClick={() => sendNow(true)} disabled={busy !== null}>Send again</Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}

/** Every report email and test copy, newest first. */
export function EmailLog({ emails }) {
  return (
    <TableContainer sx={boxSx}>
      <Table size="small" sx={{ '& th': { whiteSpace: 'nowrap' } }}>
        <TableHead>
          <TableRow>
            <TableCell>When</TableCell>
            <TableCell>Subject</TableCell>
            <TableCell>To</TableCell>
            <TableCell>By</TableCell>
            <TableCell>Result</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {emails === null && <CatalogSkeletonRows columns={5} />}
          {emails?.length === 0 && (
            <TableRow>
              <TableCell colSpan={5}>
                <CatalogEmptyState title="No report email yet" description="Test copies and reports sent from Reports appear here." />
              </TableCell>
            </TableRow>
          )}
          {emails?.map((email) => (
            <TableRow key={email.id} sx={{ verticalAlign: 'top' }}>
              <TableCell sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{dateTime(email.created_at)}</TableCell>
              <TableCell>
                {email.subject}
                {email.kind === 'TEST' && <Chip size="small" variant="outlined" label="Test" sx={{ ml: 1 }} />}
              </TableCell>
              <TableCell>{dash(email.recipients?.join(', '))}</TableCell>
              <TableCell>{email.requested_by_user?.name ?? (email.kind === 'REPORT' ? 'Scheduled run' : '—')}</TableCell>
              <TableCell>
                <EmailStatusChip status={email.status} />
                {email.attempts > 1 && (
                  <Typography variant="caption" color="textSecondary" component="div">{email.attempts} attempts</Typography>
                )}
                {email.error && <Typography variant="caption" color="error" component="div">{email.error}</Typography>}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  )
}
