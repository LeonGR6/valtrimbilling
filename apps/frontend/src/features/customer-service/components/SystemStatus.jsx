import { useState } from 'react'
import { Alert, Box, Button, Chip, Divider, Popover, Stack, Typography } from '@mui/material'
import CheckCircleOutlineRoundedIcon from '@mui/icons-material/CheckCircleOutlineRounded'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import { useAuth } from '../../auth/context/useAuth.js'
import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import { emailAutomationMessage } from '../services/customerServiceEmailAutomation.js'
import {
  failedEmailDays, failedEmailsShown, failedEmailText, lateTaskImpact, lateTaskText, microsoftKeyText, systemStatus,
} from '../utils/automationHealth.js'
import { formatLongDate } from '../utils/dates.js'
import { labelColor } from '../utils/labelColor.js'
import EmailAutomationStatus from './EmailAutomationStatus.jsx'
import ResendReminderButton from './ResendReminderButton.jsx'

const icons = {
  success: <CheckCircleOutlineRoundedIcon />,
  warning: <WarningAmberRoundedIcon />,
  error: <ErrorOutlineRoundedIcon />,
}

const keyColors = { OK: 'text.secondary', NOT_RECORDED: 'text.secondary', ENDS_SOON: (theme) => labelColor(theme, 'warning'), EXPIRED: 'error.main' }

function Section({ title, children }) {
  return (
    <Box>
      <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5 }}>{title}</Typography>
      {children}
    </Box>
  )
}

// The system status in the header, on the four tabs (decided 30 Nov 2026, in place of the
// notices above the tabs). A small chip ("Connect Outlook" in green, "All systems OK" until
// 15 Dec 2026; "2 issues") opens the detail: the Outlook connection, the Microsoft 365 key and
// the automatic emails that failed in the last 7 days, each one opening its request; the late
// automatic processes (monitoring M3) and
// the holiday list only while they need attention (15 Dec 2026). The rest of the Customer
// Service team (CUSTOMER_SERVICE, or SCHEDULING with the personal access) sees only the
// failed emails, and only while there are some.
export default function SystemStatus({ requests, onOpenRequest }) {
  const {
    automationHealth, emailAutomation, emailAutomationError, refreshEmailAutomation, resetEmailSyncCursor,
    holidays, microsoftKeyExpiresOn,
  } = useCustomerServicePrototype()
  const { profile } = useAuth()
  const [anchor, setAnchor] = useState(null)
  // The check that reads this runs every minute, only for whoever works Customer Service.
  if (!automationHealth || !profile) return null
  const outlookMessage = emailAutomationError
    ? { severity: 'warning' }
    : emailAutomationMessage(emailAutomation)
  // While the automatic Outlook import is not configured or paused on purpose, its sync and
  // import are not judged as late (M6).
  const emailPaused = !emailAutomationError && Boolean(emailAutomation)
    && (!emailAutomation.configured || !emailAutomation.enabled)
  const status = systemStatus({
    role: profile.role,
    runs: automationHealth.runs,
    emailPaused,
    outlookIssue: outlookMessage.severity === 'warning',
    failedEmails: automationHealth.failedEmails,
    failedEmailsMore: automationHealth.failedEmailsMore,
    holidays,
    microsoftKeyExpiresOn,
  }, new Date(automationHealth.checkedAt))
  if (!status.visible) return null
  const requestById = new Map(requests.map((request) => [String(request.id), request]))
  const close = () => setAnchor(null)

  return (
    <>
      <Chip
        size="small"
        variant="outlined"
        color={status.severity}
        icon={icons[status.severity]}
        label={status.label}
        onClick={(event) => setAnchor(event.currentTarget)}
        aria-haspopup="dialog"
        aria-label={`System status: ${status.label}`}
        sx={{ '& .MuiChip-label': { color: (theme) => labelColor(theme, status.severity) } }}
      />
      <Popover
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={close}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{ paper: { sx: { width: 440, maxWidth: 'calc(100vw - 32px)' } } }}
      >
        <Stack spacing={1.5} divider={<Divider flexItem />} sx={{ p: 2 }} role="dialog" aria-label="System status">
          <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>System status</Typography>
          {/* Shown only while a task is late (15 Dec 2026): with every task on time the panel
              leaves it out, and the last runs are read in Supabase (service_automation_runs). */}
          {status.admin && status.late.length > 0 && (
            <Section title="Automatic processes">
              <Box component="ul" sx={{ my: 0, pl: 2.5 }}>
                {status.late.map((task) => (
                  <Typography component="li" variant="body2" sx={{ color: 'error.main' }} key={task.job}>{lateTaskImpact(task)}</Typography>
                ))}
              </Box>
              <Box component="details" sx={{ mt: 0.5 }}>
                <Typography component="summary" variant="caption" sx={{ cursor: 'pointer' }}>Details</Typography>
                <Box component="ul" sx={{ my: 0.5, pl: 2.5 }}>
                  {status.late.map((task) => (
                    <Typography component="li" variant="caption" key={task.job}>{lateTaskText(task)}</Typography>
                  ))}
                </Box>
                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                  Check the function logs in Supabase.
                </Typography>
              </Box>
            </Section>
          )}
          {/* Shown only once less than a year of holidays is left (15 Dec 2026): until then it
              would read the same line for years. */}
          {status.admin && status.holidayList?.endsSoon && (
            <Section title="Holidays">
              <Typography variant="body2" sx={{ color: (theme) => labelColor(theme, 'warning') }}>
                The holiday list ends on {formatLongDate(status.holidayList.lastDate)}. Add the next year&apos;s
                holidays to service_holidays: after the last one, due dates, proposals and reminders count every
                weekday as a business day.
              </Typography>
            </Section>
          )}
          {status.admin && (
            <Section title="Microsoft 365 key">
              <Typography variant="body2" sx={{ color: keyColors[status.microsoftKey.state] }}>
                {microsoftKeyText(status.microsoftKey)}
              </Typography>
            </Section>
          )}
          {status.admin && (
            <Section title="Outlook import">
              <EmailAutomationStatus
                status={emailAutomation} error={emailAutomationError} onRefresh={refreshEmailAutomation}
                onResetCursor={profile.role === 'ADMIN' ? resetEmailSyncCursor : undefined}
              />
            </Section>
          )}
          <Section title={`Automatic emails that failed (last ${failedEmailDays} days)`}>
            {status.emails.length ? (
              <Stack spacing={0.5}>
                {status.emails.map((email) => {
                  const request = requestById.get(String(email.requestId))
                  return (
                    <Stack key={email.id} direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
                      <Typography variant="body2" sx={{ flex: 1, minWidth: 0 }}>
                        {failedEmailText(email, request?.requestNumber)}
                      </Typography>
                      {email.deliveryId && <ResendReminderButton deliveryId={email.deliveryId} />}
                      {request && (
                        <Button size="small" onClick={() => { close(); onOpenRequest(request) }}
                          aria-label={`Open ${request.requestNumber}`}>
                          Open
                        </Button>
                      )}
                    </Stack>
                  )
                })}
                {status.emailsMore && (
                  // H-18: more failed than the status check reads.
                  <Alert severity="warning" variant="outlined">
                    Only the {failedEmailsShown} most recent are listed. Older ones from these {failedEmailDays} days do
                    not show here or in the Emails windows until these are resolved.
                  </Alert>
                )}
                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                  The customer or coordinator did not get these emails. Each one also shows in its request.
                </Typography>
              </Stack>
            ) : (
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>None.</Typography>
            )}
          </Section>
        </Stack>
      </Popover>
    </>
  )
}
