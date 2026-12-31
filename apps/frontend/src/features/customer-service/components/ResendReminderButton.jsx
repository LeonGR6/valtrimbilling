import { useState } from 'react'
import { Button, Stack, Typography } from '@mui/material'
import { useToast } from '../../../components/common/Toasts'
import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import { resendCustomerServiceReminder } from '../services/customerServiceAppointmentsRepository.js'

// Try again (plan v2 step 1.3): one more attempt for an email that failed for good, from the
// system status panel or from the request. Named as in the Emails window (10 Dec 2026), where
// "Resend" is kept for an email that did go out. Once it is sent, or no longer applies (SKIPPED:
// the visit moved, the day was approved; M1, 7 Dec 2026), the next status check takes it
// off the failed list.
export default function ResendReminderButton({ deliveryId }) {
  const toast = useToast()
  const { refreshEmailAutomation } = useCustomerServicePrototype()
  const [state, setState] = useState({ sending: false, failed: false, message: '' })

  const resend = async () => {
    setState({ sending: true, failed: false, message: '' })
    try {
      const result = await resendCustomerServiceReminder(deliveryId)
      toast(result?.message, ['SENT', 'SKIPPED'].includes(result?.status) ? 'success' : 'warning')
      setState({ sending: false, failed: !['SENT', 'SKIPPED'].includes(result?.status), message: result?.message ?? '' })
    } catch (error) {
      setState({ sending: false, failed: true, message: error.message })
    }
    await refreshEmailAutomation?.()
  }

  return (
    <Stack sx={{ alignItems: 'flex-end', flexShrink: 0 }}>
      <Button size="small" onClick={() => { void resend() }} disabled={state.sending}>
        {state.sending ? 'Sending…' : 'Try again'}
      </Button>
      {state.message && (
        <Typography variant="caption" sx={{ color: state.failed ? 'error.main' : 'success.main', maxWidth: 220, textAlign: 'right' }}>
          {state.message}
        </Typography>
      )}
    </Stack>
  )
}
