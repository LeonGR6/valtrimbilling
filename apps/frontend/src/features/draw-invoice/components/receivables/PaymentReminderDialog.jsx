import { useEffect, useRef, useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFooter,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material'
import { useToast } from '../../../../components/common/Toasts'
import SendRoundedIcon from '@mui/icons-material/SendRounded'
import TaskAltRoundedIcon from '@mui/icons-material/TaskAltRounded'
import {
  MAX_MESSAGE_LENGTH,
  MAX_SUBJECT_LENGTH,
  newSubmissionRequestId,
  recipientsProblem,
} from '../../services/packageSubmissionRecord.js'
import { ExternalRecipientsError } from '../../services/packageSubmissionRepository.js'
import {
  chosenInvoices,
  describeRecipientsSource,
  isOldReading,
  reviewedInvoices,
} from '../../services/paymentReminderRecord.js'
import {
  ReminderChangedError,
  previewPaymentReminder,
  sendPaymentReminder,
} from '../../services/paymentReminderRepository.js'
import { formatDate, formatDateTime } from '../../utils/drawInvoiceFormatters.js'
import { jobWithCommunity } from '../../utils/receivablesAging.js'
import { ExternalRecipientsDialog, RecipientsField } from '../shared/EmailRecipients.jsx'
import { formatCents, tableHeadRowSx } from './receivablesView.js'

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`
const NOTHING_LEFT_OUT = new Set()

function ReminderInvoices({ invoices, leftOut, totalCents, disabled, onToggle }) {
  const numeric = { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }

  return (
    <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1 }}>
      <Table size="small" aria-label="Invoices in the reminder">
        <TableHead>
          <TableRow sx={tableHeadRowSx}>
            <TableCell padding="checkbox" />
            <TableCell>Invoice</TableCell>
            <TableCell>Job</TableCell>
            <TableCell>Due date</TableCell>
            <TableCell align="right">Days past due</TableCell>
            <TableCell align="right">Balance due</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {invoices.map((invoice) => {
            const included = !leftOut.has(invoice.packageId)
            const partial = invoice.originalCents != null && invoice.originalCents > invoice.balanceCents
            return (
              <TableRow key={invoice.packageId} hover sx={{ opacity: included ? 1 : 0.5 }}>
                <TableCell padding="checkbox">
                  <Checkbox
                    size="small"
                    checked={included}
                    disabled={disabled}
                    onChange={() => onToggle(invoice.packageId)}
                    slotProps={{ input: { 'aria-label': `Include invoice ${invoice.invoiceNumber ?? ''}` } }}
                  />
                </TableCell>
                <TableCell sx={{ fontWeight: 750 }}>{invoice.invoiceNumber ?? '—'}</TableCell>
                <TableCell>{jobWithCommunity(invoice.jobCode, invoice.community)}</TableCell>
                <TableCell sx={numeric}>{formatDate(invoice.dueDate)}</TableCell>
                <TableCell align="right" sx={numeric}>{invoice.daysPastDue}</TableCell>
                <TableCell align="right" sx={numeric}>
                  {formatCents(invoice.balanceCents)}
                  {partial && (
                    <Typography variant="caption" color="textSecondary" component="div">
                      of {formatCents(invoice.originalCents)}
                    </Typography>
                  )}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
        <TableFooter>
          <TableRow sx={{ '& .MuiTableCell-root': { color: 'text.primary', fontSize: 14, fontWeight: 800, borderBottom: 0 } }}>
            <TableCell colSpan={5} align="right">Total past due</TableCell>
            <TableCell align="right" sx={numeric}>{formatCents(totalCents)}</TableCell>
          </TableRow>
        </TableFooter>
      </Table>
    </TableContainer>
  )
}

/** The reminder of one Builder, from reading it to sending it. Mounted again for another Builder. */
function ReminderForm({ builderId, builderField, onBusy, onClose }) {
  const toast = useToast()
  const [preview, setPreview] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const [recipients, setRecipients] = useState([])
  const [subject, setSubject] = useState('')
  const [message, setMessage] = useState('')
  const [leftOut, setLeftOut] = useState(NOTHING_LEFT_OUT)
  const [external, setExternal] = useState(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState(null)
  const [changed, setChanged] = useState(null)
  const [sent, setSent] = useState(null)
  // One identifier per opening: a retry after a lost answer reaches the Builder once.
  const requestId = useRef(newSubmissionRequestId())

  useEffect(() => {
    let cancelled = false
    previewPaymentReminder(builderId)
      .then((result) => {
        if (cancelled) return
        setPreview(result)
        setRecipients(result.recipients)
        setSubject(result.subject)
        setMessage(result.message)
      })
      .catch((previewError) => {
        if (!cancelled) setLoadError(previewError.message)
      })
    return () => {
      cancelled = true
    }
  }, [builderId, attempt])

  const { chosen, totalCents } = chosenInvoices(preview?.invoices ?? [], leftOut)
  const problem = recipientsProblem(recipients)
  const canSend = preview !== null && !sent && !sending && problem === '' && chosen.length > 0
    && subject.trim() !== '' && message.trim() !== ''

  const toggle = (packageId) => setLeftOut((current) => {
    const next = new Set(current)
    if (!next.delete(packageId)) next.add(packageId)
    return next
  })

  const send = async (confirmedExternalRecipients = []) => {
    setExternal(null)
    setSending(true)
    onBusy(true)
    setError(null)
    setChanged(null)
    try {
      setSent(await sendPaymentReminder({
        builderId,
        invoices: reviewedInvoices(chosen),
        recipientEmails: recipients,
        subject,
        message,
        confirmedExternalRecipients,
        requestId: requestId.current,
      }))
      toast('Payment reminder sent.')
    } catch (sendError) {
      if (sendError instanceof ExternalRecipientsError) setExternal(sendError.emails)
      else if (sendError instanceof ReminderChangedError) {
        // What the person wrote stays; only the list is read again.
        setChanged(sendError.message)
        try {
          const fresh = await previewPaymentReminder(builderId)
          setPreview((current) => ({ ...current, invoices: fresh.invoices, checkedAt: fresh.checkedAt }))
        } catch (reloadError) {
          setError(reloadError.message)
        }
      } else setError(sendError.message)
    } finally {
      setSending(false)
      onBusy(false)
    }
  }

  return (
    <>
      <DialogContent dividers>
        <Stack spacing={2}>
          {builderField(sending || Boolean(sent))}

          {loadError && (
            <Alert
              severity="error"
              action={(
                <Button
                  color="inherit"
                  onClick={() => {
                    setLoadError(null)
                    setAttempt((count) => count + 1)
                  }}
                >
                  Retry
                </Button>
              )}
            >
              {loadError}
            </Alert>
          )}
          {!preview && !loadError && (
            <Box sx={{ display: 'grid', placeItems: 'center', py: 6 }}>
              <CircularProgress size={28} aria-label="Preparing the reminder" />
            </Box>
          )}

          {preview && (
            <>
              {preview.lastReminder && !sent && (
                <Alert severity="info">
                  Last reminded on {formatDateTime(preview.lastReminder.sentAt)}, for{' '}
                  {formatCents(Math.round(preview.lastReminder.totalBalance * 100))}, to{' '}
                  {preview.lastReminder.recipients.join(', ')}.
                </Alert>
              )}
              {preview.invoices.length > 0 && !sent && isOldReading(preview.checkedAt) && (
                <Alert severity="warning">
                  These balances have not been read from QuickBooks in the last 2 hours. Close this and press
                  Refresh from QuickBooks first, so you do not ask for something already paid.
                </Alert>
              )}

              <Box>
                <RecipientsField
                  recipients={recipients}
                  onChange={setRecipients}
                  disabled={sending || Boolean(sent)}
                  problem={recipients.length === 0 ? problem : ''}
                />
                <Typography variant="caption" color="textSecondary" sx={{ display: 'block', mt: 0.5, px: 1.75 }}>
                  {describeRecipientsSource(preview.recipientsSource)} It leaves from {preview.sentFrom}.
                </Typography>
              </Box>
              {problem && recipients.length > 0 && <Alert severity="warning">{problem}</Alert>}
              <TextField
                label="Subject"
                size="small"
                fullWidth
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
                disabled={sending || Boolean(sent)}
                slotProps={{ htmlInput: { maxLength: MAX_SUBJECT_LENGTH } }}
              />
              <TextField
                label="Message"
                size="small"
                fullWidth
                multiline
                minRows={6}
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                disabled={sending || Boolean(sent)}
                slotProps={{ htmlInput: { maxLength: MAX_MESSAGE_LENGTH } }}
              />

              {preview.invoices.length === 0 ? (
                <Alert severity="success">This Builder has no overdue invoices now.</Alert>
              ) : (
                <Box>
                  <Typography variant="body2" color="textSecondary" sx={{ mb: 0.75 }}>
                    This list goes under the message. Uncheck an invoice to leave it out.
                  </Typography>
                  <ReminderInvoices
                    invoices={preview.invoices}
                    leftOut={leftOut}
                    totalCents={totalCents}
                    disabled={sending || Boolean(sent)}
                    onToggle={toggle}
                  />
                </Box>
              )}
            </>
          )}
        </Stack>
      </DialogContent>
      {/* Next to the button, so the answer is seen wherever the person had scrolled to. */}
      {(changed || error || sent) && (
        <Stack spacing={1} sx={{ px: 3, pt: 2 }}>
          {changed && <Alert severity="warning">{changed}</Alert>}
          {error && <Alert severity="error">{error}</Alert>}
          {sent && (
            <Alert severity="success" icon={<TaskAltRoundedIcon />}>
              Sent to {sent.recipients.join(', ')} on {formatDateTime(sent.sentAt)}.
              {sent.recorded === false ? ' It could not be saved as the last reminder.' : ''}
              {sent.adminsNotified === true ? ' The administrators were told about the new address.' : ''}
              {sent.adminsNotified === false
                ? ' The administrators could not be told about the new address: let them know.'
                : ''}
            </Alert>
          )}
        </Stack>
      )}
      <DialogActions sx={{ px: 3, py: 2 }}>
        <Button color="inherit" onClick={onClose} disabled={sending}>{sent ? 'Close' : 'Cancel'}</Button>
        {!sent && (
          <Button
            variant="contained"
            disableElevation
            startIcon={sending ? <CircularProgress size={18} color="inherit" /> : <SendRoundedIcon />}
            disabled={!canSend}
            onClick={() => send()}
          >
            {sending ? 'Sending…' : 'Send reminder'}
          </Button>
        )}
      </DialogActions>
      <ExternalRecipientsDialog
        emails={external}
        onCancel={() => setExternal(null)}
        onConfirm={() => send(external)}
      />
    </>
  )
}

/**
 * Reminds a Builder of its overdue invoices by email: who gets it, what it says and which invoices it lists, to
 * review before it leaves. `builders` are overdueBuilders'; `initialBuilderId` is the one it opens on.
 */
export default function PaymentReminderDialog({ builders, initialBuilderId, onClose }) {
  const [builderId, setBuilderId] = useState(initialBuilderId)
  const [busy, setBusy] = useState(false)

  const builderField = (disabled) => (
    <TextField
      select
      size="small"
      label="Builder"
      value={builderId}
      onChange={(event) => setBuilderId(event.target.value)}
      disabled={disabled}
      fullWidth
    >
      {builders.map(({ id, name, invoiceCount, totalCents }) => (
        <MenuItem key={id} value={id}>
          {name} · {plural(invoiceCount, 'overdue invoice')} · {formatCents(totalCents)}
        </MenuItem>
      ))}
    </TextField>
  )

  return (
    <Dialog
      open
      onClose={busy ? undefined : onClose}
      fullWidth
      maxWidth="md"
      aria-labelledby="payment-reminder-title"
    >
      <DialogTitle id="payment-reminder-title">
        <Typography variant="h5" component="span" sx={{ display: 'block', fontWeight: 750 }}>
          Payment reminder
        </Typography>
        <Typography variant="body2" color="textSecondary" component="span" sx={{ display: 'block' }}>
          Review the email before it goes to the Builder. Nothing is sent until you press Send reminder.
        </Typography>
      </DialogTitle>
      <ReminderForm
        key={builderId}
        builderId={builderId}
        builderField={builderField}
        onBusy={setBusy}
        onClose={onClose}
      />
    </Dialog>
  )
}
