import { useCallback, useEffect, useState } from 'react'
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

import { CatalogSkeletonRows } from '../../../components/common/CatalogPage'
import {
  EMAIL_STATUS,
  REPORTS,
  dash,
  invalidRecipients,
  lastReportEmails,
  parseRecipients,
  reportCount,
} from '../services/purchasingRecord.js'
import {
  getPurchasingSettings,
  listReportEmails,
  previewReportEmail,
  sendReport,
  sendReportTest,
  setReportRecipients,
} from '../services/purchasingRepository.js'

const tableSx = { border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }

const dateTime = (value) => (value
  ? new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  : '—')

function StatusChip({ status }) {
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

function PreviewDialog({ preview, onClose }) {
  return (
    <Dialog open onClose={onClose} maxWidth="xl" fullWidth>
      <DialogTitle sx={{ pb: 0.5 }}>{preview.subject}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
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

/**
 * The purchasing reports by email: who receives them, each report of the last run with its preview and a
 * test copy, and every email sent. Real reports go out only once report emails are on (the cut-over).
 */
export default function PurchasingEmails({ runId, runDay, result }) {
  const [settings, setSettings] = useState(null)
  const [emails, setEmails] = useState(null)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [busy, setBusy] = useState(null)
  const [preview, setPreview] = useState(null)
  const [editing, setEditing] = useState(false)
  const [resend, setResend] = useState(null)

  const load = useCallback(async () => {
    try {
      const [saved, list] = await Promise.all([getPurchasingSettings(), listReportEmails()])
      setSettings(saved)
      setEmails(list)
    } catch (loadError) {
      setError(loadError.message)
      setEmails((current) => current ?? [])
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first load of the tab's data
    load()
  }, [load])

  const enabled = Boolean(settings?.report_emails_enabled)
  const recipients = settings?.report_recipients ?? []
  const lastByReport = lastReportEmails(emails, runDay)

  const act = async (key, action) => {
    setBusy(key)
    setError(null)
    setNotice(null)
    try {
      await action()
    } catch (actionError) {
      setError(actionError.message)
    } finally {
      setBusy(null)
    }
  }

  const showPreview = (report) => act(`preview-${report.key}`, async () => {
    setPreview(await previewReportEmail(runId, report.key))
  })

  const describe = (report, answer, test) => {
    if (answer.status === 'SENT') {
      return `${test ? 'Test copy of ' : ''}${report.label} sent to ${answer.recipients.join(', ')}.`
    }
    if (answer.status === 'SKIPPED_EMPTY') return `${report.label} has nothing to report: no email was sent.`
    if (answer.status === 'ALREADY_SENT') return `${report.label} was already sent today. Use Send again to send it twice.`
    return `${report.label}: ${answer.error ?? 'the email may not have been sent.'}`
  }

  const sendTest = (report) => act(`test-${report.key}`, async () => {
    const answer = await sendReportTest(runId, report.key)
    setNotice(describe(report, answer, true))
    await load()
  })

  const sendNow = (report, again) => act(`send-${report.key}`, async () => {
    const answer = await sendReport(runId, report.key, { again })
    setResend(null)
    setNotice(describe(report, answer, false))
    await load()
  })

  return (
    <Stack spacing={2}>
      <Alert severity={enabled ? 'success' : 'info'}>
        {enabled
          ? 'Report emails are on: the app sends each purchasing report to the recipients below, once a day.'
          : 'Report emails are off: the outside PO Check automation still sends these reports. Only a test copy to yourself can be sent from here.'}
      </Alert>
      {error && <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>}
      {notice && <Alert severity="success" onClose={() => setNotice(null)}>{notice}</Alert>}

      <Box sx={{ ...tableSx, p: 2 }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ justifyContent: 'space-between', alignItems: { sm: 'center' } }}>
          <Box>
            <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>Recipients</Typography>
            {settings === null ? (
              <Typography variant="body2" color="text.secondary">Loading…</Typography>
            ) : recipients.length ? (
              <Stack direction="row" spacing={1} sx={{ mt: 0.5, flexWrap: 'wrap', rowGap: 1 }}>
                {recipients.map((address) => <Chip key={address} size="small" label={address} />)}
              </Stack>
            ) : (
              <Typography variant="body2" color="text.secondary">No recipients yet: every report goes to all of them.</Typography>
            )}
          </Box>
          <Button variant="outlined" onClick={() => setEditing(true)} disabled={settings === null}>Edit recipients</Button>
        </Stack>
      </Box>

      <TableContainer sx={tableSx}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Report</TableCell>
              <TableCell align="right">Rows</TableCell>
              <TableCell>Sent today</TableCell>
              <TableCell align="right">Email</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {REPORTS.map((report) => {
              const rows = reportCount(result, report.key)
              const last = lastByReport[report.key]
              return (
                <TableRow key={report.key} sx={{ verticalAlign: 'top' }}>
                  <TableCell>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>{report.label}</Typography>
                    <Typography variant="caption" color="text.secondary">{report.subject} — MM/DD/YYYY</Typography>
                  </TableCell>
                  <TableCell align="right">{rows}</TableCell>
                  <TableCell>
                    {last ? (
                      <>
                        <StatusChip status={last.status} />
                        <Typography variant="caption" color="text.secondary" component="div">{dateTime(last.finished_at ?? last.created_at)}</Typography>
                      </>
                    ) : <Typography variant="body2" color="text.secondary">—</Typography>}
                  </TableCell>
                  <TableCell align="right">
                    <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end', flexWrap: 'wrap', rowGap: 1 }}>
                      <Button size="small" onClick={() => showPreview(report)} disabled={busy !== null}>
                        {busy === `preview-${report.key}` ? <CircularProgress size={16} /> : 'Preview'}
                      </Button>
                      <Button size="small" onClick={() => sendTest(report)} disabled={busy !== null || rows === 0}>
                        {busy === `test-${report.key}` ? <CircularProgress size={16} /> : 'Send test to me'}
                      </Button>
                      {enabled && (
                        <Button
                          size="small"
                          variant="contained"
                          onClick={() => (last && last.status !== 'FAILED' && last.status !== 'SKIPPED_EMPTY' ? setResend(report) : sendNow(report, false))}
                          disabled={busy !== null || rows === 0 || recipients.length === 0}
                        >
                          {busy === `send-${report.key}` ? <CircularProgress size={16} color="inherit" /> : last && last.status === 'SENT' ? 'Send again' : 'Send'}
                        </Button>
                      )}
                    </Stack>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </TableContainer>

      <Box>
        <Typography variant="subtitle2" sx={{ fontWeight: 800, mb: 1 }}>Emails sent</Typography>
        <TableContainer sx={tableSx}>
          <Table size="small">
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
                <TableRow><TableCell colSpan={5}><Typography variant="body2" color="text.secondary">No report email yet.</Typography></TableCell></TableRow>
              )}
              {emails?.map((email) => (
                <TableRow key={email.id} sx={{ verticalAlign: 'top' }}>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{dateTime(email.created_at)}</TableCell>
                  <TableCell>
                    {email.subject}
                    {email.kind === 'TEST' && <Chip size="small" variant="outlined" label="Test" sx={{ ml: 1 }} />}
                  </TableCell>
                  <TableCell>{dash(email.recipients?.join(', '))}</TableCell>
                  <TableCell>{dash(email.requested_by_user?.name)}</TableCell>
                  <TableCell>
                    <StatusChip status={email.status} />
                    {email.attempts > 1 && (
                      <Typography variant="caption" color="text.secondary" component="div">{email.attempts} attempts</Typography>
                    )}
                    {email.error && <Typography variant="caption" color="error" component="div">{email.error}</Typography>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </Box>

      {preview && <PreviewDialog preview={preview} onClose={() => setPreview(null)} />}
      {editing && (
        <RecipientsDialog
          recipients={recipients}
          onClose={() => setEditing(false)}
          onSaved={(saved) => {
            setSettings((current) => ({ ...current, report_recipients: saved }))
            setEditing(false)
            setNotice('Recipients saved.')
          }}
        />
      )}
      <Dialog open={Boolean(resend)} onClose={() => busy === null && setResend(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Send this report again?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {resend && `${resend.label} already went out today (or may have). Sending it again emails ${recipients.join(', ')} a second time.`}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setResend(null)} disabled={busy !== null}>Cancel</Button>
          <Button variant="contained" onClick={() => sendNow(resend, true)} disabled={busy !== null}>Send again</Button>
        </DialogActions>
      </Dialog>
    </Stack>
  )
}
