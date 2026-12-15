import { useState } from 'react'
import { Box, Button, Chip, Divider, Popover, Stack, Typography } from '@mui/material'
import MarkEmailReadOutlinedIcon from '@mui/icons-material/MarkEmailReadOutlined'
import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import { formatTime } from '../utils/dates.js'
import { sentTodayShown } from '../utils/automationHealth.js'
import { californiaClockAt } from '../utils/customerServiceScheduling.js'
import RequestEmailsDialog from './RequestEmailsDialog.jsx'

// "Emails today" in the header, next to the system status (email review, 10 Dec 2026, decisions
// D3 and D4): every email that went out to a customer today and who sent it, so the coordinator
// knows without opening each request. "Automatic" marks the reminders, a confirmation after a
// customer accepted a day on the proposal page, and a retry; the rest say who sent them. It reads
// with the status check every minute. Open shows the request's Emails window on that email, with
// its subject and text as sent (14 Dec 2026; before, it opened the request).
export default function SentToday({ requests }) {
  const { automationHealth } = useCustomerServicePrototype()
  const [anchor, setAnchor] = useState(null)
  // { request, emailId } of the email whose Emails window is open.
  const [opened, setOpened] = useState(null)
  const requestById = new Map(requests.map((request) => [String(request.id), request]))
  // The window stays open even if the next status check cannot be read.
  const dialog = opened && (
    <RequestEmailsDialog request={requestById.get(String(opened.request.id)) ?? opened.request}
      focus={{ emailId: opened.emailId }} onClose={() => setOpened(null)} />
  )
  const sent = automationHealth?.sentToday
  // More went out than the ones listed (finding H-18, 14 Dec 2026).
  const more = Boolean(automationHealth?.sentTodayMore)
  if (!sent) return dialog || null
  const close = () => setAnchor(null)
  const label = `Emails today · ${sent.length}${more ? '+' : ''}`

  return (
    <>
      <Chip size="small" variant="outlined" icon={<MarkEmailReadOutlinedIcon />} label={label}
        onClick={(event) => setAnchor(event.currentTarget)} aria-haspopup="dialog"
        aria-label={more ? `More than ${sent.length} emails went out to customers today`
          : `${sent.length} ${sent.length === 1 ? 'email' : 'emails'} went out to customers today`} />
      <Popover open={Boolean(anchor)} anchorEl={anchor} onClose={close} anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{ paper: { sx: { width: 440, maxWidth: 'calc(100vw - 32px)', maxHeight: 480 } } }}>
        <Stack spacing={1.5} sx={{ p: 2 }} role="dialog" aria-label="Emails to customers today">
          <Box>
            <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>Emails to customers today</Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              Everything customers got today, and who sent it.
            </Typography>
          </Box>
          {sent.length ? (
            <Stack spacing={1.25} divider={<Divider flexItem />}>
              {sent.map((email) => {
                const request = requestById.get(String(email.requestId))
                return (
                  <Stack key={email.id} direction="row" spacing={1.5} sx={{ alignItems: 'flex-start' }}>
                    <Typography variant="body2" sx={{ fontWeight: 700, minWidth: 64, whiteSpace: 'nowrap' }}>
                      {formatTime(californiaClockAt(new Date(email.at)).time)}
                    </Typography>
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Typography variant="body2" sx={{ fontWeight: 700 }}>
                        {email.folio ? `${email.folio} · ` : ''}{email.label}
                      </Typography>
                      {email.note && <Typography variant="body2" sx={{ color: 'text.secondary' }}>{email.note}</Typography>}
                      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>
                        {[email.recipient && `To ${email.recipient}`, email.by].filter(Boolean).join(' · ')}
                      </Typography>
                    </Box>
                    {request && (
                      <Button size="small" onClick={() => { close(); setOpened({ request, emailId: email.id }) }}
                        aria-label={`Open the ${email.label} email of ${request.requestNumber}`}>
                        Open
                      </Button>
                    )}
                  </Stack>
                )
              })}
            </Stack>
          ) : (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>No email went to a customer today.</Typography>
          )}
          {more && (
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              Only the latest {sentTodayShown} are listed: more went out today. Each request&apos;s Emails window shows all of its own.
            </Typography>
          )}
        </Stack>
      </Popover>
      {dialog}
    </>
  )
}
