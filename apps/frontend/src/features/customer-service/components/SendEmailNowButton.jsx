import { useState } from 'react'
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material'
import { useToast } from '../../../components/common/Toasts'
import SendRoundedIcon from '@mui/icons-material/SendRounded'
import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import { resendCustomerServiceEmail } from '../services/customerServiceAppointmentsRepository.js'

// One email to the customer sent now, after asking (email review, 10 Dec 2026): "Send another
// reminder" on a waiting proposal and "Send visit details again" on a Calendar visit, right where
// the coordinator looks, without opening the Emails window. target: { kind, targetId }; to: the
// customer's email today; waitReason: why it cannot go out yet (the button is then disabled and
// the reason shows under it); confirmLabel: the button that sends, in the question. onDone({
// severity, message }) gets the answer, for the green notice.
export default function SendEmailNowButton({
  target, label, to = '', question, detail, confirmLabel = 'Send', waitReason = '', onDone,
}) {
  const toast = useToast()
  const { refreshEmailAutomation, testMode } = useCustomerServicePrototype()
  const [open, setOpen] = useState(false)
  const [sending, setSending] = useState(false)

  const send = async () => {
    setSending(true)
    let result
    try {
      const answer = await resendCustomerServiceEmail({ kind: target.kind, targetId: target.targetId })
      result = { severity: answer?.status === 'SENT' ? 'success' : 'warning', message: answer?.message ?? '' }
    } catch (failure) {
      result = { severity: 'error', message: failure.message }
    }
    toast(result)
    setSending(false)
    setOpen(false)
    await onDone?.(result)
    void refreshEmailAutomation?.()
  }

  return (
    <>
      <Stack spacing={0.5} sx={{ alignItems: 'flex-start' }}>
        <Button size="small" variant="outlined" startIcon={<SendRoundedIcon />} disabled={Boolean(waitReason) || !to}
          onClick={() => setOpen(true)}>
          {label}
        </Button>
        {(waitReason || !to) && (
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {waitReason || 'The request has no customer email.'}
          </Typography>
        )}
      </Stack>
      <Dialog open={open} onClose={sending ? undefined : () => setOpen(false)} maxWidth="xs" fullWidth
        aria-labelledby="send-email-now-title">
        <DialogTitle id="send-email-now-title">{label}</DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{question}</Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>{detail}</Typography>
          {testMode && (
            <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
              Test mode is on, so it may go to the test mailbox instead.
            </Typography>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)} disabled={sending}>Cancel</Button>
          <Button variant="contained" startIcon={<SendRoundedIcon />} onClick={() => { void send() }} disabled={sending}>
            {sending ? 'Sending…' : confirmLabel}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  )
}
