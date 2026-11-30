import { Alert, AlertTitle, Box, Button, Stack, Typography } from '@mui/material'
import { useAuth } from '../../auth/context/useAuth.js'
import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import {
  failedEmailDays, failedEmailText, lateAutomationTasks, lateTaskImpact, lateTaskText,
} from '../utils/automationHealth.js'

const SHOWN_EMAILS = 5

// The monitoring notice above the four tabs (part M3, decisions P2 and P3 of 27 Nov 2026):
// scheduled tasks without a good run within their margin, and the automatic emails that
// failed in the last 7 days, each one opening its request. Only ADMIN and SCHEDULING have
// the data: the check that reads it runs only for them.
// The late-task notice reads plainly first (30 Nov 2026): it is about the app, not a
// request; what stops happening; and who acts. The technical detail stays under Details.
export default function AutomationHealthAlert({ requests, onOpenRequest }) {
  const { automationHealth } = useCustomerServicePrototype()
  const { profile } = useAuth()
  if (!automationHealth) return null
  // The check refreshes this every minute, so the time is current enough.
  const late = lateAutomationTasks(automationHealth.runs)
  const emails = automationHealth.failedEmails
  const requestById = new Map(requests.map((request) => [String(request.id), request]))

  return (
    <>
      {late.length > 0 && (
        <Alert severity="error" variant="outlined" sx={{ mb: 2 }}>
          <AlertTitle>
            {late.length === 1 ? 'An automatic process of the app stopped' : `${late.length} automatic processes of the app stopped`}
          </AlertTitle>
          <Typography variant="body2">This is not about a request.</Typography>
          <Box component="ul" sx={{ my: 0.5, pl: 2.5 }}>
            {late.map((task) => (
              <Typography component="li" variant="body2" key={task.job}>{lateTaskImpact(task)}</Typography>
            ))}
          </Box>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>
            {profile?.role === 'ADMIN'
              ? 'Open Details for the last error, and check the function logs in Supabase.'
              : 'Tell your administrator.'}
          </Typography>
          <Box component="details" sx={{ mt: 0.5 }}>
            <Typography component="summary" variant="caption" sx={{ cursor: 'pointer' }}>Details</Typography>
            <Box component="ul" sx={{ my: 0.5, pl: 2.5 }}>
              {late.map((task) => (
                <Typography component="li" variant="caption" key={task.job}>{lateTaskText(task)}</Typography>
              ))}
            </Box>
          </Box>
        </Alert>
      )}
      {emails.length > 0 && (
        <Alert severity="warning" variant="outlined" sx={{ mb: 2 }}>
          <AlertTitle>
            {emails.length === 1 ? 'An automatic email failed' : `${emails.length} automatic emails failed`}
            {` in the last ${failedEmailDays} days`}
          </AlertTitle>
          <Stack spacing={0.5}>
            {emails.slice(0, SHOWN_EMAILS).map((email) => {
              const request = requestById.get(String(email.requestId))
              return (
                <Stack key={email.id} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                  <Typography variant="body2" sx={{ flex: 1, minWidth: 0 }}>
                    {failedEmailText(email, request?.requestNumber)}
                  </Typography>
                  {request && (
                    <Button size="small" color="inherit" onClick={() => onOpenRequest(request)}
                      aria-label={`Open ${request.requestNumber}`}>
                      Open
                    </Button>
                  )}
                </Stack>
              )
            })}
            {emails.length > SHOWN_EMAILS && (
              <Typography variant="caption">
                {emails.length - SHOWN_EMAILS} more. Each one also shows in its request.
              </Typography>
            )}
          </Stack>
        </Alert>
      )}
    </>
  )
}
