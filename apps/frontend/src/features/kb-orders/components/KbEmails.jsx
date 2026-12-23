import { useEffect, useState } from 'react'
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, Stack,
  Switch, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography,
} from '@mui/material'

import { CatalogEmptyState, CatalogSkeletonRows } from '../../../components/common/CatalogPage'
import { catalogTableSx } from '../../../components/common/CatalogPage/catalogStyles.js'
import { formatMoment } from '../../../utils/format.js'
import { KB_AUTOMATIC_READS_ENABLED } from '../../../config/appConfig.js'
import { EmailStatusChip } from '../../purchasing/components/PurchasingEmails.jsx'
import { invalidRecipients, parseRecipients } from '../../purchasing/services/purchasingRecord.js'
import { getKbNoticeSettings, previewKbNotice, sendKbNoticeTest, setKbNotices } from '../services/kbOrdersRepository.js'

const MOST = 10

/** Who is told by email what each automatic read brought, how it looks, and the emails already sent. */
export default function KbEmails({ scheduledReads }) {
  const [settings, setSettings] = useState(null)
  // null = as saved; a text = being edited.
  const [draft, setDraft] = useState(null)
  const [busy, setBusy] = useState(null)
  const [preview, setPreview] = useState(null)
  const [message, setMessage] = useState(null)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    let active = true
    getKbNoticeSettings()
      .then((data) => { if (active) setSettings(data) })
      .catch((loadError) => { if (active) setMessage({ severity: 'error', text: loadError.message }) })
    return () => { active = false }
  }, [version])

  const act = async (name, work) => {
    setBusy(name)
    setMessage(null)
    try {
      await work()
    } catch (actionError) {
      setMessage({ severity: 'error', text: actionError.message })
    } finally {
      setBusy(null)
    }
  }

  const recipients = settings?.recipients ?? []
  const typed = parseRecipients(draft ?? recipients.join('\n'))
  const invalid = invalidRecipients(typed)
  const wrong = invalid.length > 0 ? `Not an email address: ${invalid.join(', ')}` : typed.length > MOST ? `At most ${MOST} recipients.` : null
  const emptyWhileOn = Boolean(settings?.enabled) && typed.length === 0

  const save = (enabled, addresses) => act('save', async () => {
    await setKbNotices(enabled, addresses)
    setDraft(null)
    setVersion((value) => value + 1)
  })
  const test = () => act('test', async () => {
    const { status, recipients: to, error } = await sendKbNoticeTest()
    setMessage(status === 'SENT' ? { severity: 'success', text: `Test copy sent to ${to.join(', ')}.` } : { severity: 'warning', text: error })
  }).finally(() => setVersion((value) => value + 1))

  return (
    <Box sx={{ display: 'grid', gap: 4, alignItems: 'start', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(320px, 420px) minmax(0, 1fr)' } }}>
      <Stack spacing={2.5}>
        <Box>
          <FormControlLabel
            control={(
              <Switch
                checked={settings?.enabled ?? false}
                disabled={!settings || busy !== null || draft !== null || recipients.length === 0}
                onChange={(event) => save(event.target.checked, recipients)}
              />
            )}
            label="Email what is new"
          />
          <Typography variant="body2" color="textSecondary">
            After each automatic read, one email with the orders to review and the Lots different from Valtrim that nobody was told about yet.
            It also says when KB Home cannot be read. With nothing new there is no email.
          </Typography>
        </Box>
        {settings?.enabled && !scheduledReads && (
          <Alert severity="warning">{KB_AUTOMATIC_READS_ENABLED
            ? 'Automatic reads are off, so no email goes out. Turn them on at the top of the page.'
            : 'Automatic reads are not set up yet, so no email goes out. Preview and the test copy work.'}</Alert>
        )}

        <Box>
          <TextField
            label="Recipients" value={draft ?? recipients.join('\n')} disabled={!settings || busy === 'save'}
            onChange={(event) => setDraft(event.target.value)} multiline minRows={2} fullWidth sx={{ maxWidth: 560, display: 'flex' }}
            error={Boolean(wrong) || (draft !== null && emptyWhileOn)}
            helperText={wrong ?? (emptyWhileOn && draft !== null ? 'Turn the emails off before removing everyone.' : `One address per line, ${MOST} at most. They see KB Home amounts.`)}
          />
          {draft !== null && (
            <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
              <Button variant="contained" size="small" disabled={busy !== null || Boolean(wrong) || emptyWhileOn} onClick={() => save(settings.enabled, typed)}>
                Save recipients
              </Button>
              <Button size="small" disabled={busy !== null} onClick={() => setDraft(null)}>Cancel</Button>
            </Stack>
          )}
        </Box>

        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
          <Button variant="outlined" disabled={busy !== null} onClick={() => act('preview', async () => setPreview(await previewKbNotice()))}>
            {busy === 'preview' ? <CircularProgress size={18} /> : 'Preview'}
          </Button>
          <Button variant="outlined" disabled={busy !== null} onClick={test}>
            {busy === 'test' ? <CircularProgress size={18} /> : 'Send test to me'}
          </Button>
        </Stack>
        {message && <Alert severity={message.severity} onClose={() => setMessage(null)}>{message.text}</Alert>}

      </Stack>
      <Box>
        <Typography variant="subtitle2" component="h2" sx={{ fontWeight: 700, mb: 1 }}>Last emails</Typography>
        <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
          <Table size="small" sx={catalogTableSx}>
            <TableHead>
              <TableRow>
                <TableCell>When</TableCell>
                <TableCell>Subject</TableCell>
                <TableCell>To</TableCell>
                <TableCell>Result</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {settings === null && !message && <CatalogSkeletonRows columns={4} />}
              {settings?.emails.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4}><CatalogEmptyState title="No emails yet" description="The ones sent, and test copies, appear here." /></TableCell>
                </TableRow>
              )}
              {settings?.emails.map((email) => (
                <TableRow key={email.id} sx={{ verticalAlign: 'top' }}>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{formatMoment(email.createdAt)}</TableCell>
                  <TableCell>
                    {email.subject ?? '—'}
                    {email.kind === 'TEST' && !email.subject && <Chip size="small" variant="outlined" label="Test" sx={{ ml: 1 }} />}
                  </TableCell>
                  <TableCell>{email.recipients.join(', ')}</TableCell>
                  <TableCell>
                    <EmailStatusChip status={email.status} />
                    {email.error && <Typography variant="caption" color="error" component="div">{email.error}</Typography>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>

        {preview && (
          <Dialog open onClose={() => setPreview(null)} maxWidth="md" fullWidth>
            <DialogTitle sx={{ pb: 0.5 }}>{preview.subject}</DialogTitle>
            <DialogContent>
              <Typography variant="body2" color="textSecondary" sx={{ mb: 1.5 }}>
                With everything open now. The real email only brings what is new since the last one.
              </Typography>
              {/* The email exactly as the function builds it; sandboxed, with no scripts. */}
              <Box
                component="iframe" title="Email preview" sandbox="" srcDoc={preview.html}
                sx={{ width: '100%', height: '60vh', border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: '#fff' }}
              />
            </DialogContent>
            <DialogActions><Button onClick={() => setPreview(null)}>Close</Button></DialogActions>
          </Dialog>
        )}
      </Box>
    </Box>
  )
}
