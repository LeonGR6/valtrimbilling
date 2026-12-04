import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import EmailRoundedIcon from '@mui/icons-material/EmailRounded'

import {
  addRecipients,
  describeMissingRoles,
  emailDraftFromPreview,
  removeRecipient,
  validateRecipients,
} from '../../purchase-orders/services/purchaseOrderEmailRecord.js'
import {
  MAX_SEQUENCE_SHEET_SUBJECT_LENGTH,
  sequenceSheetEmailPreviewDocument,
  validateSequenceSheetSubject,
} from '../../sequence-sheets/services/sequenceSheetEmailRecord.js'

function newRequestId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return `request-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

/**
 * An email about an Extra / CO, to review before it leaves: the exact message, who gets it (the contacts
 * the Edge Function suggests, which the person can remove or add to) and its subject. Nothing is sent
 * until "Send email"; the other button tells no one.
 *
 * `previewEmail(changeOrderId)` and `sendEmail({ changeOrderId, recipientEmails, subject, requestId })` talk to
 * the Edge Function; `title(preview)` and `description` head the dialog; `step` is a line above the title
 * when the dialog is one step of several ("Step 1 of 2"). `onSent(result)` receives what the function
 * answered; `onClose` is called for the button that does not send too (`skipLabel`).
 */
export default function EmailReviewDialog({
  changeOrderId,
  previewEmail,
  sendEmail,
  title,
  description,
  step = '',
  recipientsHelp,
  skipLabel = "Don't send",
  onClose,
  onSent,
}) {
  const [preview, setPreview] = useState(null)
  const [loading, setLoading] = useState(true)
  const [recipients, setRecipients] = useState([])
  const [subject, setSubject] = useState('')
  const [typed, setTyped] = useState('')
  const [recipientError, setRecipientError] = useState('')
  const [subjectError, setSubjectError] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  // One identifier per opening: a retry after a failure cannot send the email twice.
  const requestId = useRef(newRequestId())

  useEffect(() => {
    let ignore = false

    previewEmail(changeOrderId)
      .then((result) => {
        if (ignore) return
        const draft = emailDraftFromPreview(result)
        setPreview({ ...result, missingRoles: draft.missingRoles })
        setRecipients(draft.recipients)
        setSubject(draft.subject)
      })
      .catch((previewError) => {
        if (!ignore) setError(previewError.message)
      })
      .finally(() => {
        if (!ignore) setLoading(false)
      })

    return () => {
      ignore = true
    }
  }, [changeOrderId, previewEmail])

  const roleByEmail = useMemo(
    () => new Map(recipients.map(({ email, role }) => [email, role])),
    [recipients],
  )
  const missingMessage = preview ? describeMissingRoles(preview.missingRoles) : null

  const commit = (values) => {
    const result = addRecipients(recipients, values)
    setRecipients(result.recipients)
    setRecipientError(result.error)
  }

  const handleSend = async () => {
    const checkedRecipients = validateRecipients(recipients)
    const checkedSubject = validateSequenceSheetSubject(subject)
    setRecipientError(checkedRecipients.success ? '' : checkedRecipients.error)
    setSubjectError(checkedSubject.success ? '' : checkedSubject.error)
    if (!checkedRecipients.success || !checkedSubject.success) return

    setSending(true)
    setError('')
    try {
      const result = await sendEmail({
        changeOrderId,
        recipientEmails: checkedRecipients.emails,
        subject: checkedSubject.subject,
        requestId: requestId.current,
      })
      onSent(result)
    } catch (sendError) {
      setError(sendError.message)
    } finally {
      setSending(false)
    }
  }

  return (
    <Dialog
      open
      onClose={sending ? undefined : onClose}
      fullWidth
      maxWidth="lg"
      aria-labelledby="change-order-email-title"
      slotProps={{
        paper: { sx: { maxHeight: { xs: '100%', sm: 'calc(100% - 48px)' } } },
      }}
    >
      <DialogTitle id="change-order-email-title">
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={1}
          sx={{ alignItems: { sm: 'center' }, justifyContent: 'space-between' }}
        >
          <Box>
            {step && (
              <Typography
                variant="caption"
                color="primary"
                component="span"
                sx={{ display: 'block', fontWeight: 700, letterSpacing: 0.4, textTransform: 'uppercase' }}
              >
                {step}
              </Typography>
            )}
            <Typography variant="h5" component="span" fontWeight={750} sx={{ display: 'block' }}>
              {title(preview)}
            </Typography>
            <Typography variant="body2" color="text.secondary" component="span" sx={{ display: 'block' }}>
              {description}
            </Typography>
          </Box>
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', flexShrink: 0 }}>
            {preview?.sentFrom && (
              <Chip size="small" variant="outlined" label={`From ${preview.sentFrom}`} />
            )}
            <Chip size="small" color="info" variant="outlined" label="HTML email · No attachments" />
          </Stack>
        </Stack>
      </DialogTitle>

      <DialogContent dividers>
        <Stack spacing={2.25}>
          {error && <Alert severity="error">{error}</Alert>}

          {loading && (
            <Box sx={{ py: 8, display: 'grid', placeItems: 'center' }}>
              <Stack spacing={1.5} sx={{ alignItems: 'center' }}>
                <CircularProgress size={30} />
                <Typography variant="body2" color="text.secondary">
                  Building email preview…
                </Typography>
              </Stack>
            </Box>
          )}

          {preview && (
            <Paper variant="outlined" sx={{ p: 2 }}>
              <Stack spacing={2}>
                {missingMessage && <Alert severity="info">{missingMessage}</Alert>}

                <Autocomplete
                  multiple
                  freeSolo
                  autoSelect
                  options={[]}
                  value={recipients.map(({ email }) => email)}
                  inputValue={typed}
                  disabled={sending}
                  onChange={(_, values, reason) => {
                    if (reason === 'removeOption' || reason === 'clear') {
                      setRecipients((current) => current.filter(({ email }) => values.includes(email)))
                      setRecipientError('')
                      return
                    }
                    commit(values)
                  }}
                  onInputChange={(_, text, reason) => {
                    // A comma, semicolon or space ends an address, like pressing Enter.
                    if (reason === 'input' && /[,;\s]$/u.test(text) && text.trim() !== '') {
                      commit([text])
                      setTyped('')
                      return
                    }
                    setTyped(text)
                  }}
                  renderValue={(values, getItemProps) => values.map((email, index) => {
                    const { key, ...itemProps } = getItemProps({ index })
                    const role = roleByEmail.get(email)
                    return (
                      <Tooltip key={key} title={role ?? 'Added by you'}>
                        <Chip
                          size="small"
                          color={role ? 'primary' : 'default'}
                          variant={role ? 'filled' : 'outlined'}
                          label={role ? `${role} · ${email}` : email}
                          {...itemProps}
                          onDelete={() => setRecipients((current) => removeRecipient(current, email))}
                        />
                      </Tooltip>
                    )
                  })}
                  renderInput={(params) => (
                    <TextField
                      {...params}
                      label="Recipients"
                      placeholder={recipients.length === 0 ? 'name@example.com' : 'Add another email'}
                      error={Boolean(recipientError)}
                      helperText={recipientError || recipientsHelp}
                    />
                  )}
                />

                <TextField
                  label="Subject"
                  value={subject}
                  onChange={(event) => {
                    setSubject(event.target.value)
                    setSubjectError('')
                  }}
                  error={Boolean(subjectError)}
                  helperText={subjectError || ' '}
                  disabled={sending}
                  fullWidth
                  slotProps={{ htmlInput: { maxLength: MAX_SEQUENCE_SHEET_SUBJECT_LENGTH } }}
                />
              </Stack>
            </Paper>
          )}

          {preview?.rendered && (
            <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
              <Box
                sx={{
                  px: 2,
                  py: 1.25,
                  borderBottom: 1,
                  borderColor: 'divider',
                  bgcolor: 'action.hover',
                }}
              >
                <Typography variant="overline" color="text.secondary">
                  Rendered email
                </Typography>
              </Box>
              <Box
                component="iframe"
                title="Rendered email"
                srcDoc={sequenceSheetEmailPreviewDocument(preview.rendered.html)}
                sandbox=""
                sx={{ display: 'block', width: '100%', height: 480, border: 0, bgcolor: '#f8fafc' }}
              />
            </Paper>
          )}
        </Stack>
      </DialogContent>

      <DialogActions sx={{ px: 3, py: 2 }}>
        <Button color="inherit" onClick={onClose} disabled={sending}>{skipLabel}</Button>
        <Button
          variant="contained"
          disableElevation
          startIcon={sending ? <CircularProgress size={16} color="inherit" /> : <EmailRoundedIcon />}
          onClick={handleSend}
          disabled={loading || !preview?.rendered || sending}
        >
          {sending ? 'Sending…' : 'Send email'}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
