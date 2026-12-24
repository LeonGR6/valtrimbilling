import { useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Chip,
  IconButton,
  Link,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material'
import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded'
import GoogleIcon from '@mui/icons-material/Google'
import PlaceOutlinedIcon from '@mui/icons-material/PlaceOutlined'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import EditOutlinedIcon from '@mui/icons-material/EditOutlined'
import EventAvailableRoundedIcon from '@mui/icons-material/EventAvailableRounded'
import EventNoteOutlinedIcon from '@mui/icons-material/EventNoteOutlined'
import FlagOutlinedIcon from '@mui/icons-material/FlagOutlined'
import HomeWorkOutlinedIcon from '@mui/icons-material/HomeWorkOutlined'
import PhoneOutlinedIcon from '@mui/icons-material/PhoneOutlined'
import PersonOutlineRoundedIcon from '@mui/icons-material/PersonOutlineRounded'
import BuildOutlinedIcon from '@mui/icons-material/BuildOutlined'
import MarkEmailReadOutlinedIcon from '@mui/icons-material/MarkEmailReadOutlined'
import {
  formatWorkTypes,
  serviceAppointmentStatusLabels,
} from '../data/serviceCalendarEvents.js'
import { formatCaliforniaDateTime, formatWeekdayDate, toIsoDate } from '../utils/dates.js'
import { formatPhoneNumber } from '../../../utils/phoneNumbers.js'
import { sentByLabel, visitDetailsEmail, visitReminderStatus } from '../utils/customerServiceEmailResend.js'
import { useRequestEmails } from '../hooks/useRequestEmails.js'
import EmailsNotLoaded from './EmailsNotLoaded.jsx'
import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import { failedEmailsOfRequest } from '../utils/automationHealth.js'
import RequestEmailsButton from './RequestEmailsButton.jsx'
import SendEmailNowButton from './SendEmailNowButton.jsx'

const timeFormatter = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
})

function Field({ icon, label, children }) {
  return (
    <Stack direction="row" spacing={1.5} sx={{ alignItems: 'flex-start' }}>
      <Box sx={{ color: 'text.secondary', display: 'flex', mt: 0.25 }}>{icon}</Box>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
          {label}
        </Typography>
        <Typography variant="body2" sx={{ fontWeight: 600, mt: 0.25 }}>
          {children || '—'}
        </Typography>
      </Box>
    </Stack>
  )
}

function formatEventDate(event) {
  const start = event.start instanceof Date ? event.start : new Date(event.start)
  const end = event.end
    ? event.end instanceof Date ? event.end : new Date(event.end)
    : null
  return `${formatWeekdayDate(toIsoDate(start))} · ${timeFormatter.format(start)}${end ? `–${timeFormatter.format(end)}` : ''}`
}

function formatInternalSlot(event) {
  const slot = event.extendedProps.internalSlot
  if (!slot?.start || !slot?.end) return ''
  const date = event.start instanceof Date ? event.start : new Date(event.start)
  const [startHours, startMinutes] = slot.start.split(':').map(Number)
  const [endHours, endMinutes] = slot.end.split(':').map(Number)
  const start = new Date(date)
  const end = new Date(date)
  start.setHours(startHours, startMinutes, 0, 0)
  end.setHours(endHours, endMinutes, 0, 0)
  return `${timeFormatter.format(start)}–${timeFormatter.format(end)}`
}

// Coordinates as saved on the property, with buttons that copy them (for a map app) and
// open them in Google Maps in a new tab.
function CoordinatesField({ coordinates }) {
  const [copyState, setCopyState] = useState('')
  const text = coordinates ? `${coordinates.latitude}, ${coordinates.longitude}` : ''
  const mapUrl = coordinates
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${coordinates.latitude},${coordinates.longitude}`)}`
    : ''
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopyState('Copied')
    } catch {
      setCopyState('Copy failed')
    }
  }
  return (
    <Field icon={<PlaceOutlinedIcon fontSize="small" />} label="Coordinates">
      {coordinates ? (
        <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', wordBreak: 'break-all' }}>
          {text}
          <Box component="span" sx={{ display: 'inline-flex' }}>
            <Tooltip title={copyState || 'Copy coordinates'} onClose={() => setCopyState('')}>
              <IconButton size="small" onClick={copy} aria-label="Copy coordinates">
                <ContentCopyRoundedIcon fontSize="inherit" />
              </IconButton>
            </Tooltip>
            <Tooltip title="Open in Google Maps">
              <IconButton size="small" component="a" href={mapUrl} target="_blank" rel="noopener noreferrer"
                aria-label="Open in Google Maps">
                <GoogleIcon fontSize="inherit" />
              </IconButton>
            </Tooltip>
          </Box>
        </Box>
      ) : 'No coordinates saved'}
    </Field>
  )
}

// The emails to the customer about a scheduled visit (email review, 10 Dec 2026), so the
// coordinator sees what the customer got without opening anything: its confirmation (or visit
// moved email) and its reminder, sent or when it goes out. "Send visit details again" sends that
// confirmation again with today's details; the reminder itself is only shown. View emails opens
// the request's Emails window on them.
function VisitEmailsField({ request, appointment, date }) {
  const { ready, emails, error, reload } = useRequestEmails(request.id)
  const { automationHealth } = useCustomerServicePrototype()
  const [notice, setNotice] = useState(null)
  if (!ready) return null
  const details = visitDetailsEmail(emails, appointment.id)
  // Without its emails nothing says whether the reminder went out (finding 18, 22 Dec 2026).
  const status = error ? { text: '' } : visitReminderStatus({
    appointmentId: appointment.id, date, createdAt: appointment.createdAt, emails,
    failedEmails: failedEmailsOfRequest(automationHealth?.failedEmails, request.id),
    detailsCanGoOut: Boolean(details?.resend?.applies),
  })
  if (!details && !status.text && !error) return null
  const to = request.contactEmail?.trim() ?? ''
  const name = details?.type === 'VISIT_MOVED' ? 'Visit moved' : 'Confirmation'
  const by = details ? sentByLabel(details) : ''
  const lineSx = { fontWeight: 600, mt: 0.25, overflowWrap: 'anywhere' }
  return (
    <Stack direction="row" spacing={1.5} sx={{ alignItems: 'flex-start' }}>
      <Box sx={{ color: 'text.secondary', display: 'flex', mt: 0.25 }}><MarkEmailReadOutlinedIcon fontSize="small" /></Box>
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>Emails to the customer</Typography>
        {error && <EmailsNotLoaded onRetry={reload} sx={{ mt: 0.5 }} />}
        {details && (
          <Typography variant="body2" sx={lineSx}>
            {`${name} · ${details.sent ? 'sent' : 'did not go out'} ${formatCaliforniaDateTime(details.at)}${by ? ` · ${by}` : ''}`}
          </Typography>
        )}
        {status.text && (
          <Typography variant="body2" sx={lineSx}>
            Visit reminder · {status.text}{status.email?.recipient ? ` to ${status.email.recipient}` : ''}
          </Typography>
        )}
        {details?.resend?.applies && (
          <Box sx={{ mt: 1 }}>
            <SendEmailNowButton target={{ kind: details.resend.kind, targetId: details.resend.targetId }}
              label="Send visit details again" to={to}
              question={to ? `Send the visit details again to ${to} now?` : 'Send the visit details again now?'}
              detail={`The customer gets the ${name.toLowerCase()} email again, with the day and arrival window as they are now.`}
              confirmLabel="Send again" waitReason={details.resend.reason}
              onDone={async (result) => {
                setNotice(result)
                await reload()
              }} />
          </Box>
        )}
        {notice?.message && (
          // A long email address wraps instead of scrolling inside the notice.
          <Alert severity={notice.severity} variant="outlined"
            sx={{ mt: 1, '& .MuiAlert-message': { minWidth: 0, overflowWrap: 'anywhere' } }}>
            {notice.message}
          </Alert>
        )}
      </Box>
      {(details || status.email) && (
        <RequestEmailsButton request={request}
          // A failed reminder that can be tried again opens on its Try again (finding H-17).
          focus={status.failedId ? { failedId: status.failedId }
            : details ? details.resend : { kind: 'VISIT_REMINDER', targetId: appointment.id }}
          label="View emails" variant="text" onChanged={reload} sx={{ flexShrink: 0 }} />
      )}
    </Stack>
  )
}

// canCancel: false shows the visit read-only (the Proposal Workspace day agenda).
// visitActions: Move visit and Cancel visit, passed by the Calendar (Reschedule block).
export default function CustomerServiceCalendarDetail({
  event, onClose, onEdit, onViewRequest, canCancel = true, visitActions = null,
}) {
  if (!event) return null

  const props = event.extendedProps
  const isService = props.calendarType === 'CUSTOMER_SERVICE'
  // The request of this visit, for its Emails window (10 Dec 2026).
  const emailsRequest = { id: props.requestId ?? null, requestNumber: props.requestNumber, contactEmail: props.customerEmail ?? '' }

  // Only visits open here: holidays are not clickable (production events left on 11 Dec 2026).
  if (!isService) return null

  return (
    <Box className="service-detail-panel">
      <Box className="service-detail-panel__header" sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Box>
          <Typography variant="overline" sx={{ color: 'text.secondary' }}>Service request</Typography>
          <Typography variant="h6" sx={{ fontWeight: 750 }}>{props.requestNumber}</Typography>
        </Box>
        <IconButton onClick={onClose} aria-label="Close service details">
          <CloseRoundedIcon />
        </IconButton>
      </Box>

      <Stack spacing={2.5} sx={{ p: 3 }}>
        {/* The day the request was reported, which its deadline counts from, and its last on-time day. */}
        <Stack direction="row" spacing={3} useFlexGap sx={{ flexWrap: 'wrap' }}>
          <Field icon={<EventNoteOutlinedIcon fontSize="small" />} label="Reported on">
            {formatWeekdayDate(props.reportedOn)}
          </Field>
          <Field icon={<FlagOutlinedIcon fontSize="small" />} label="Last on-time day">
            {formatWeekdayDate(props.dueOn)}
          </Field>
        </Stack>
        <Chip
          label={props.status === 'PROPOSED' ? 'Proposed · not reserved'
            : props.status === 'AWAITING_CUSTOMER' ? 'Sent · held until the customer answers'
              : serviceAppointmentStatusLabels[props.status] ?? props.status}
          color={props.status === 'OVERDUE' ? 'error' : props.status === 'COMPLETED' ? 'success'
            : ['PROPOSED', 'AWAITING_CUSTOMER'].includes(props.status) ? 'secondary' : 'primary'}
          size="small"
          sx={{ alignSelf: 'flex-start' }}
        />

        <Field icon={<PersonOutlineRoundedIcon fontSize="small" />} label="Homeowner">
          {props.homeowner}
        </Field>
        {/* To call the customer from the visit, without opening the request (23 Dec 2026). */}
        <Field icon={<PhoneOutlinedIcon fontSize="small" />} label="Phone">
          {props.customerPhone
            ? <Link href={`tel:${props.customerPhone}`}>{formatPhoneNumber(props.customerPhone)}</Link>
            : 'No phone'}
        </Field>
        <Field icon={<HomeWorkOutlinedIcon fontSize="small" />} label="Property">
          {props.community} · Lot {props.lotNumber}
          {props.address ? ` · ${props.address}` : ''}
        </Field>
        <CoordinatesField coordinates={props.coordinates} />
        <Field icon={<BuildOutlinedIcon fontSize="small" />} label="Work type">
          {formatWorkTypes(props.workTypes)}
        </Field>
        <Field icon={<EventAvailableRoundedIcon fontSize="small" />} label="Customer arrival window">
          {formatEventDate(event)}
          {props.customerWindow?.exceptional ? ' · Exception window' : ''}
        </Field>
        {formatInternalSlot(event) && (
          <Field icon={<BuildOutlinedIcon fontSize="small" />} label="Planned work">
            {formatInternalSlot(event)}
          </Field>
        )}
        <Field icon={<PersonOutlineRoundedIcon fontSize="small" />} label="Technician">
          {props.technician}
        </Field>
        {props.appointment?.id != null && props.appointment.state === 'SCHEDULED' && (
          <VisitEmailsField request={emailsRequest} appointment={props.appointment} date={String(event.start).slice(0, 10)} />
        )}

        {/* The last completed visit, the issue and the notes are left out (24 Nov 2026): they
            are in the full request. */}
        {(onViewRequest || emailsRequest.id != null) && (
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', '& > *': { flex: '1 1 140px' } }}>
            {onViewRequest && (
              <Button variant="outlined" onClick={() => onViewRequest(event)}>
                View full request
              </Button>
            )}
            <RequestEmailsButton request={emailsRequest} size="medium" />
          </Stack>
        )}
        {canCancel && props.appointment?.state === 'SCHEDULED' && visitActions}
        {onEdit && (
          <Button
            variant="outlined"
            color="inherit"
            startIcon={<EditOutlinedIcon />}
            onClick={() => onEdit(event)}
          >
            Edit visit
          </Button>
        )}
      </Stack>
    </Box>
  )
}

