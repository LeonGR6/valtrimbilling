import { useState } from 'react'
import {
  Alert, Box, Button, Dialog, DialogContent, DialogTitle, IconButton, LinearProgress, List, ListItemButton,
  Stack, TextField, ToggleButton, ToggleButtonGroup, Typography,
} from '@mui/material'
import { alpha } from '@mui/material/styles'
import CheckCircleOutlineRoundedIcon from '@mui/icons-material/CheckCircleOutlineRounded'
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import EventRoundedIcon from '@mui/icons-material/EventRounded'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import MailOutlineRoundedIcon from '@mui/icons-material/MailOutlineRounded'
import SendRoundedIcon from '@mui/icons-material/SendRounded'
import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import { useRequestEmails } from '../hooks/useRequestEmails.js'
import EmailsNotLoaded from './EmailsNotLoaded.jsx'
import {
  resendCustomerServiceEmail, resendCustomerServiceReminder,
} from '../services/customerServiceAppointmentsRepository.js'
import { failedEmailsOfRequest } from '../utils/automationHealth.js'
import {
  alternativeButtonLabel, emailPreviewText, groupEmailsByTopic, initialEmailChoice,
  resendUnavailableNote, resendWording, resolveEmailChoice, sentByLabel,
} from '../utils/customerServiceEmailResend.js'
import { formatCaliforniaTime, formatLongCaliforniaDate, formatLongCaliforniaDateTime } from '../utils/dates.js'
import { normalizeCustomerEmail } from '../utils/proposalDraft.js'
import Pill from './Pill.jsx'

const isNotice = (email) => email.type === 'COORDINATOR_NOTICE'
const topicIcons = { VISIT: EventRoundedIcon, PROPOSAL: SendRoundedIcon, REQUEST: MailOutlineRoundedIcon }

// The bar at the foot of the chosen email, always in view (redesign of 10 Dec 2026 after the
// UI/UX review): who it goes to and Resend, asking in place before it sends. mode: RESEND (it
// can go again), WAIT (it went out less than 10 minutes ago: only to a different email), RETRY
// (it did not go out) or NONE (note says why it cannot). Change email corrects the customer's
// address first; it is saved to the request. onSend(customerEmail) gets it, or undefined.
// wording: the button and its question, "Send another reminder" for a proposal reminder.
function ResendBar({ mode, to = '', lastTo = '', note = '', testMode, onSend, extra = null, wording = resendWording('') }) {
  const [step, setStep] = useState('IDLE')
  const [sending, setSending] = useState(false)
  const [input, setInput] = useState(to)
  const [touched, setTouched] = useState(false)
  const corrected = normalizeCustomerEmail(input)
  const changed = Boolean(corrected) && corrected !== to.trim().toLowerCase()
  const edited = input.trim().toLowerCase() !== to.trim().toLowerCase()
  const fieldError = !corrected ? 'Enter a valid email, like name@example.com.'
    : mode === 'WAIT' && !changed ? 'It can go out now only to a different email.' : ''
  const startChange = () => { setInput(to); setTouched(false); setStep('CHANGE') }
  const send = async (customerEmail) => {
    setSending(true)
    await onSend(customerEmail)
    setSending(false)
    setStep('IDLE')
  }
  const saveAndSend = () => {
    if (fieldError) {
      setTouched(true)
      return
    }
    void send(changed ? corrected : undefined)
  }

  if (step === 'CHANGE') {
    return (
      <Stack spacing={1.5}>
        <TextField label="Customer email" type="email" size="small" fullWidth autoFocus value={input} disabled={sending}
          onChange={(event) => setInput(event.target.value)} onBlur={() => setTouched(true)}
          error={touched && Boolean(fieldError)}
          helperText={touched && fieldError ? fieldError : 'It is saved to the request, and the email goes there.'}
          slotProps={{ formHelperText: { role: touched && fieldError ? 'alert' : undefined } }} />
        <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
          <Button onClick={() => setStep('IDLE')} disabled={sending}>Cancel</Button>
          <Button variant="contained" startIcon={<SendRoundedIcon />} onClick={saveAndSend} disabled={sending}>
            {sending ? 'Sending…' : edited ? 'Save and send' : wording.confirm}
          </Button>
        </Stack>
      </Stack>
    )
  }
  if (step === 'CONFIRM') {
    return (
      <Stack spacing={1.5}>
        <Box>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>
            {mode === 'RETRY' ? 'Try sending it again now?' : wording.question(to)}
          </Typography>
          {mode !== 'RETRY' && (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              {wording.detail}
            </Typography>
          )}
          {lastTo && <Typography variant="body2" sx={{ color: 'text.secondary' }}>Last time it went to {lastTo}.</Typography>}
          {testMode && (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              Test mode is on, so it may go to the test mailbox instead.
            </Typography>
          )}
        </Box>
        <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
          <Button onClick={() => setStep('IDLE')} disabled={sending}>Cancel</Button>
          <Button variant="contained" startIcon={<SendRoundedIcon />} onClick={() => { void send(undefined) }} disabled={sending}>
            {sending ? 'Sending…' : mode === 'RETRY' ? 'Send again' : wording.confirm}
          </Button>
        </Stack>
      </Stack>
    )
  }
  const line = (text, icon = null) => (
    <Stack direction="row" spacing={1} sx={{ flex: 1, minWidth: 0, alignItems: 'center' }}>
      {icon}
      <Typography variant="body2" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>{text}</Typography>
    </Stack>
  )
  return (
    <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
      {mode === 'RESEND' && (
        <>
          {line(to ? `Goes to ${to}` : 'The request has no customer email.')}
          <Button onClick={startChange}>{to ? 'Change email' : 'Add email'}</Button>
          {to && (
            <Button variant="contained" startIcon={<SendRoundedIcon />} onClick={() => setStep('CONFIRM')}>{wording.action}</Button>
          )}
        </>
      )}
      {mode === 'WAIT' && (
        <>
          {line(note)}
          <Button onClick={startChange}>Send to a different email</Button>
        </>
      )}
      {mode === 'RETRY' && (
        <>
          {line('It did not go out.')}
          <Button variant="contained" startIcon={<SendRoundedIcon />} onClick={() => setStep('CONFIRM')}>Try again</Button>
        </>
      )}
      {mode === 'NONE' && (
        <>
          {line(note, <InfoOutlinedIcon fontSize="small" sx={{ color: 'text.secondary' }} />)}
          {extra}
        </>
      )}
    </Stack>
  )
}

// Did it go out, when, and to whom: the answer to "I didn't get it", on top of the email.
function DeliverySummary({ sent, line, to, from, message, help }) {
  const Icon = sent ? CheckCircleOutlineRoundedIcon : ErrorOutlineRoundedIcon
  return (
    <Box sx={(theme) => {
      const color = sent ? theme.palette.success.main : theme.palette.error.main
      return { border: 1, borderColor: alpha(color, 0.5), bgcolor: alpha(color, 0.08), borderRadius: 1, p: 1.5 }
    }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', color: sent ? 'success.main' : 'error.main' }}>
        <Icon fontSize="small" />
        <Typography variant="body2" sx={{ fontWeight: 700, color: 'inherit' }}>{line}</Typography>
      </Stack>
      {to && <Typography variant="body2" sx={{ mt: 0.75, overflowWrap: 'anywhere' }}>To {to}</Typography>}
      {from && <Typography variant="body2" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>From {from}</Typography>}
      {message && <Typography variant="body2" sx={{ mt: 0.75 }}>{message}</Typography>}
      {help && <Typography variant="body2" sx={{ mt: 0.75, color: 'text.secondary' }}>{help}</Typography>}
    </Box>
  )
}

// date and time: when it went out (or failed), so two emails of one day read apart (14 Dec 2026).
function EmailRow({ selected, failed, name, date, time, note, onClick }) {
  return (
    <ListItemButton selected={selected} onClick={onClick}
      sx={{ borderRadius: 1, py: 0.75, px: 1, gap: 1, alignItems: 'flex-start' }}>
      {failed
        ? <ErrorOutlineRoundedIcon fontSize="small" sx={{ color: 'error.main', mt: '2px' }} titleAccess="Did not go out" />
        : <CheckCircleOutlineRoundedIcon fontSize="small" sx={{ color: 'success.main', mt: '2px' }} titleAccess="Sent" />}
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: selected ? 700 : 500 }}>{name}</Typography>
        {note && <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>{note}</Typography>}
      </Box>
      <Box sx={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>{date}</Typography>
        {time && <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>{time}</Typography>}
      </Box>
    </ListItemButton>
  )
}

function GroupHeader({ icon, title, subtitle = '', status = '', tone = 'neutral', danger = false }) {
  const Icon = icon
  return (
    <Stack direction="row" spacing={1} sx={{ px: 1, pt: 2, pb: 0.5 }}>
      <Icon fontSize="small" sx={{ color: danger ? 'error.main' : 'text.secondary', mt: '1px' }} />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <Typography variant="body2" component="h3" sx={{ fontWeight: 700 }}>{title}</Typography>
          {status && <Pill label={status} color={tone} dense />}
        </Stack>
        {subtitle && <Typography variant="body2" sx={{ color: 'text.secondary' }}>{subtitle}</Typography>}
      </Box>
    </Stack>
  )
}

// The Emails window of a request (10 Dec 2026, docs/customer-service-notificaciones-plan.md),
// laid out after the UI/UX review: on the left, the emails to the customer (or all of them,
// with the notices to Valtrim), grouped by the visit or proposal they are about, current ones
// first and earlier ones folded; on the right, whether the chosen one went out and to whom,
// the email as sent, and a bar always in view with Resend, which can correct the customer's
// email first. A fixed height keeps it from jumping between emails. Opened from the request
// row, the request window, the Calendar visit, the waiting proposal and "Emails today". focus:
// { emailId } of one email (Emails today), { kind, targetId } of the email to open on, or
// { failedId } of a failed one to try again (H-17); otherwise one that did not go out, or the
// first that can go out again. request: { id, requestNumber, contactEmail }. onChanged runs after a resend.
export default function RequestEmailsDialog({ request, focus = null, onClose, onChanged }) {
  const { automationHealth, refreshEmailAutomation, reloadRequests, testMode } = useCustomerServicePrototype()
  const { ready, emails, error, reload } = useRequestEmails(request.id)
  const failed = failedEmailsOfRequest(automationHealth?.failedEmails, request.id)
  const [showNotices, setShowNotices] = useState(false)
  const [earlierOpen, setEarlierOpen] = useState(null)
  const { latest, earlier, notices } = groupEmailsByTopic(emails, { showNotices })
  const [chosen, setChosen] = useState(() => initialEmailChoice(focus))
  const [notice, setNotice] = useState(null)
  const [savedEmail, setSavedEmail] = useState('')

  const resolve = (choice) => resolveEmailChoice(choice, emails, failed)
  const firstEmail = emails.find((email) => email.resend?.applies) ?? latest[0]?.emails[0] ?? emails.find((email) => !isNotice(email))
  const fallback = failed[0] ? { failed: failed[0] } : firstEmail ? { email: firstEmail } : null
  const selected = resolve(chosen) ?? fallback
  const choose = (choice) => { setNotice(null); setChosen(choice) }
  const selectedInEarlier = earlier.some((group) => group.emails.some((email) => email.id === selected?.email?.id))
  const showEarlier = earlierOpen ?? selectedInEarlier

  const finish = async (result, next) => {
    setNotice(result)
    await Promise.all([reload(), refreshEmailAutomation?.()])
    setChosen(next)
    onChanged?.()
  }
  const sendAgain = async (email, customerEmail) => {
    try {
      const answer = await resendCustomerServiceEmail({ kind: email.resend.kind, targetId: email.resend.targetId, customerEmail })
      if (customerEmail) {
        // The request has the corrected email now, whatever happened to the send.
        setSavedEmail(customerEmail)
        void reloadRequests?.()
      }
      await finish({ severity: answer?.status === 'SENT' ? 'success' : 'warning', text: answer?.message ?? '' }, { target: email.resend })
    } catch (failure) {
      await finish({ severity: 'error', text: failure.message }, { target: email.resend })
    }
  }
  const tryAgain = async (item) => {
    try {
      const answer = await resendCustomerServiceReminder(item.deliveryId)
      await finish({ severity: answer?.status === 'FAILED' ? 'error' : answer?.status === 'SENT' ? 'success' : 'warning',
        text: answer?.message ?? '' }, null)
    } catch (failure) {
      await finish({ severity: 'error', text: failure.message }, { failedId: item.id })
    }
  }
  const changeFilter = (event, value) => {
    if (!value) return
    if (value === 'CUSTOMER' && selected?.email && isNotice(selected.email)) setChosen(null)
    setShowNotices(value === 'ALL')
  }

  const emailRow = (email) => (
    <EmailRow key={email.id} selected={selected?.email?.id === email.id} failed={!email.sent}
      name={email.shortLabel ?? email.label} date={formatLongCaliforniaDate(email.at)} time={formatCaliforniaTime(email.at)}
      note={isNotice(email) ? 'To the coordinator' : sentByLabel(email)}
      onClick={() => choose({ emailId: email.id })} />
  )
  const section = (group) => (
    <Box component="section" key={group.key}>
      <GroupHeader icon={topicIcons[group.kind] ?? MailOutlineRoundedIcon} title={group.title} subtitle={group.subtitle}
        status={group.status} tone={group.tone} />
      <List dense disablePadding>{group.emails.map(emailRow)}</List>
    </Box>
  )
  const contactEmail = savedEmail || (request.contactEmail?.trim() ?? '')
  const email = selected?.email
  const toCustomer = Boolean(email) && !isNotice(email)

  let bar = null
  if (selected?.failed) {
    bar = selected.failed.deliveryId
      ? <ResendBar key={selected.failed.id} mode="RETRY" testMode={testMode} onSend={() => tryAgain(selected.failed)} />
      : <ResendBar key={selected.failed.id} mode="NONE"
        note="It cannot be sent again: send a new proposal from Proposal Workspace." />
  } else if (email) {
    const lastTo = email.recipient && contactEmail && email.recipient.toLowerCase() !== contactEmail.toLowerCase()
      ? email.recipient : ''
    bar = email.resend?.applies ? (
      <ResendBar key={email.id} mode={email.resend.reason ? 'WAIT' : 'RESEND'} to={contactEmail} lastTo={lastTo}
        note={email.resend.reason} testMode={testMode} wording={resendWording(email.resend.kind)}
        onSend={(customerEmail) => sendAgain(email, customerEmail)} />
    ) : (
      <ResendBar key={email.id} mode="NONE" note={resendUnavailableNote(email)}
        extra={email.alternative
          ? <Button onClick={() => choose({ target: email.alternative })}>{alternativeButtonLabel(email)}</Button>
          : email.latestId != null
            ? <Button onClick={() => choose({ emailId: email.latestId })}>Open the latest</Button>
            : null} />
    )
  }

  return (
    <Dialog open onClose={onClose} maxWidth="md" fullWidth aria-labelledby="request-emails-title"
      slotProps={{ paper: { sx: { height: { md: 'min(720px, calc(100% - 64px))' } } } }}>
      <DialogTitle id="request-emails-title" sx={{ display: 'flex', alignItems: 'center', gap: 1, pr: 1 }}>
        <Box sx={{ flex: 1 }}>Emails · {request.requestNumber}</Box>
        <IconButton onClick={onClose} aria-label="Close emails"><CloseRoundedIcon /></IconButton>
      </DialogTitle>
      <DialogContent dividers sx={{ p: 0, display: 'flex', flexDirection: 'column', overflow: { md: 'hidden' } }}>
        {!ready && <LinearProgress aria-label="Loading emails" />}
        {ready && error && (
          <>
            {/* How a resend ended, when only the list could not be read after it. */}
            {notice?.text && <Alert severity={notice.severity} variant="outlined" sx={{ m: 2, mb: 0 }}>{notice.text}</Alert>}
            <EmailsNotLoaded onRetry={reload} sx={{ m: 2 }} />
          </>
        )}
        {ready && !error && !emails.length && !failed.length && (
          <Typography variant="body2" sx={{ color: 'text.secondary', p: 3 }}>
            No emails have gone out for this request yet.
          </Typography>
        )}
        {ready && !error && (emails.length > 0 || failed.length > 0) && (
          <Box sx={{
            display: 'grid', flex: 1, minHeight: 0,
            gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: '320px minmax(0, 1fr)' },
          }}>
            <Box role="region" aria-label="Emails of this request" sx={{
              borderRight: { md: 1 }, borderBottom: { xs: 1, md: 0 }, borderColor: 'divider',
              p: 1.5, overflowY: { md: 'auto' }, overflowX: 'hidden', scrollbarGutter: 'stable', minHeight: 0,
            }}>
              {notices > 0 && (
                <ToggleButtonGroup exclusive fullWidth size="small" value={showNotices ? 'ALL' : 'CUSTOMER'}
                  onChange={changeFilter} aria-label="Which emails to show">
                  <ToggleButton value="CUSTOMER">To the customer</ToggleButton>
                  <ToggleButton value="ALL">All ({emails.length})</ToggleButton>
                </ToggleButtonGroup>
              )}
              {failed.length > 0 && (
                <Box component="section">
                  <GroupHeader icon={ErrorOutlineRoundedIcon} title="Did not go out" danger />
                  <List dense disablePadding>
                    {failed.map((item) => (
                      <EmailRow key={item.id} selected={selected?.failed?.id === item.id} failed
                        name={item.shortLabel ?? item.label} date={formatLongCaliforniaDate(item.at)} time={formatCaliforniaTime(item.at)}
                        onClick={() => choose({ failedId: item.id })} />
                    ))}
                  </List>
                </Box>
              )}
              {latest.map(section)}
              {!latest.length && !earlier.length && !failed.length && (
                <Typography variant="body2" sx={{ color: 'text.secondary', px: 1, py: 2 }}>
                  No emails to the customer yet. Choose All to see the notices to Valtrim.
                </Typography>
              )}
              {earlier.length > 0 && (
                <ListItemButton onClick={() => setEarlierOpen(!showEarlier)} aria-expanded={showEarlier}
                  sx={{ mt: 1.5, borderRadius: 1, px: 1, gap: 1, borderTop: 1, borderColor: 'divider' }}>
                  {showEarlier
                    ? <ExpandMoreRoundedIcon fontSize="small" sx={{ color: 'text.secondary' }} />
                    : <ChevronRightRoundedIcon fontSize="small" sx={{ color: 'text.secondary' }} />}
                  <Typography variant="body2" sx={{ fontWeight: 500 }}>Earlier proposals and visits ({earlier.length})</Typography>
                </ListItemButton>
              )}
              {showEarlier && earlier.map(section)}
            </Box>
            <Box sx={{ display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0 }}>
              <Box sx={{ flex: 1, overflowY: { md: 'auto' }, p: 2.5 }}>
                <Stack spacing={2}>
                  {notice?.text && <Alert severity={notice.severity} variant="outlined">{notice.text}</Alert>}
                  {selected?.failed && (
                    <>
                      <Box>
                        <Typography variant="h6" component="h3">{selected.failed.label}</Typography>
                        {selected.failed.about && (
                          <Typography variant="body2" sx={{ color: 'text.secondary' }}>{selected.failed.about}</Typography>
                        )}
                      </Box>
                      <DeliverySummary sent={false} line={`Did not go out · ${formatLongCaliforniaDateTime(selected.failed.at)}`}
                        message={selected.failed.message} />
                    </>
                  )}
                  {email && (
                    <>
                      <Box>
                        <Typography variant="h6" component="h3">{email.label}</Typography>
                        {email.about && <Typography variant="body2" sx={{ color: 'text.secondary' }}>{email.about}</Typography>}
                      </Box>
                      <DeliverySummary sent={email.sent}
                        line={!email.sent ? `Did not go out · ${formatLongCaliforniaDateTime(email.at)}`
                          : email.resentBy ? `${sentByLabel(email)} · ${formatLongCaliforniaDateTime(email.at)}`
                            : email.automatic ? `Sent automatically ${formatLongCaliforniaDateTime(email.at)}`
                              : `Sent ${formatLongCaliforniaDateTime(email.at)}`}
                        to={email.recipient} from={email.sender} message={email.message}
                        help={toCustomer && email.sent
                          ? "It left Valtrim's mailbox. If the customer can't find it, ask them to check spam and confirm their email address."
                          : ''} />
                      <Box>
                        <Typography variant="body2" sx={{ color: 'text.secondary', mb: 0.75 }}>
                          Email as sent on {formatLongCaliforniaDateTime(email.at)}
                          {email.resend?.applies ? " · a resend uses today's details" : ''}
                        </Typography>
                        <Box sx={{ bgcolor: 'action.hover', borderRadius: 1, p: 1.5 }}>
                          {email.subject && (
                            <Typography variant="body2" sx={{ fontWeight: 700, mb: 1, overflowWrap: 'anywhere' }}>{email.subject}</Typography>
                          )}
                          <Typography variant="body2" sx={{
                            whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: email.text ? 'text.primary' : 'text.secondary',
                          }}>
                            {emailPreviewText(email.text) || 'The text of this email was not kept.'}
                          </Typography>
                        </Box>
                      </Box>
                    </>
                  )}
                </Stack>
              </Box>
              {bar && <Box sx={{ borderTop: 1, borderColor: 'divider', px: 2.5, py: 1.5 }}>{bar}</Box>}
            </Box>
          </Box>
        )}
      </DialogContent>
    </Dialog>
  )
}
