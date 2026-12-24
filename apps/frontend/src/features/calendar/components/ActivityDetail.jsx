import { useState } from 'react'
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  ButtonBase,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Paper,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material'
import ApartmentRoundedIcon from '@mui/icons-material/ApartmentRounded'
import BusinessRoundedIcon from '@mui/icons-material/BusinessRounded'
import CalendarMonthRoundedIcon from '@mui/icons-material/CalendarMonthRounded'
import { extraEventKey, extraEventLabel } from '../utils/calendarExtraEvents.js'
import BuildRoundedIcon from '@mui/icons-material/BuildRounded'
import LockRoundedIcon from '@mui/icons-material/LockRounded'
import AirRoundedIcon from '@mui/icons-material/AirRounded'
import BlindsRoundedIcon from '@mui/icons-material/BlindsRounded'
import StraightenRoundedIcon from '@mui/icons-material/StraightenRounded'
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'
import EditOutlinedIcon from '@mui/icons-material/EditOutlined'
import EngineeringRoundedIcon from '@mui/icons-material/EngineeringRounded'
import HistoryRoundedIcon from '@mui/icons-material/HistoryRounded'
import LayersOutlinedIcon from '@mui/icons-material/LayersOutlined'
import LocationOnOutlinedIcon from '@mui/icons-material/LocationOnOutlined'
import MailOutlineRoundedIcon from '@mui/icons-material/MailOutlineRounded'
import PhoneOutlinedIcon from '@mui/icons-material/PhoneOutlined'
import SmsOutlinedIcon from '@mui/icons-material/SmsOutlined'
import {
  activityTypeMap,
  getActivityTone,
  getDateOwnerLabel,
  getFollowUpStatusMeta,
  getLotsLabel,
} from '../data/calendarEvents.js'
import DrawerHeader from './DrawerHeader.jsx'
import { formatDate } from './calendarSchedulerUtils.js'
import { useAuth } from '../../auth/context/useAuth.js'
import {
  buildEmailUrl,
  schedulingCopy,
  buildSmsUrl,
  contactMessageTemplates,
  createEventContactMessage,
  createEventContactSubject,
  createTemplateContactMessage,
  getContactEventLabel,
  getEventContacts,
} from '../utils/calendarContactActions.js'
import { formatPhoneNumber } from '../../../utils/phoneNumbers.js'

function DetailRow({ icon, label, children }) {
  return (
    <Box className="activity-detail__row">
      <Box className="activity-detail__row-icon">{icon}</Box>
      <Box>
        <Typography variant="caption" color="textSecondary">{label}</Typography>
        <Typography variant="body2" sx={{ fontWeight: 650 }}>{children || 'Unassigned'}</Typography>
      </Box>
    </Box>
  )
}

function ContactDetailRow({ contact, onClick }) {
  return (
    <ButtonBase
      className="activity-detail__contact-row"
      onClick={() => onClick(contact)}
      disabled={!contact.name}
      aria-label={contact.name ? `Contact ${contact.role} ${contact.name}` : undefined}
    >
      <Box className="activity-detail__row-icon"><EngineeringRoundedIcon /></Box>
      <Box className="activity-detail__contact-copy">
        <Typography variant="caption" color="textSecondary">{contact.role}</Typography>
        <Typography variant="body2" sx={{ fontWeight: 650 }}>{contact.name || 'Unassigned'}</Typography>
        {contact.name && (
          <Typography variant="caption" color="primary">Click to send email or SMS</Typography>
        )}
      </Box>
      {contact.name && <MailOutlineRoundedIcon className="activity-detail__contact-action" />}
    </ButtonBase>
  )
}

function ContactActionDialog({
  contact,
  copy = null,
  subject,
  template,
  onTemplateChange,
  message,
  onMessageChange,
  onClose,
}) {
  if (!contact) return null

  const emailUrl = buildEmailUrl(contact.email, subject, message, { cc: copy?.email ?? '' })
  const smsUrl = buildSmsUrl(contact.phone, message)

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle sx={{ pb: 1 }}>
        <Typography variant="h6" component="div" sx={{ fontWeight: 750 }}>Contact {contact.name}</Typography>
        <Typography variant="body2" color="textSecondary">{contact.role}</Typography>
      </DialogTitle>
      <DialogContent sx={{ pt: '12px !important' }}>
        <Stack spacing={2}>
          <Box className="contact-action-dialog__channels">
            <Box>
              <MailOutlineRoundedIcon fontSize="small" />
              <Box>
                <Typography variant="caption" color="textSecondary">Email</Typography>
                <Typography variant="body2">{contact.email || 'No email registered'}</Typography>
              </Box>
            </Box>
            <Box>
              <PhoneOutlinedIcon fontSize="small" />
              <Box>
                <Typography variant="caption" color="textSecondary">Mobile phone</Typography>
                <Typography variant="body2">
                  {contact.phone ? formatPhoneNumber(contact.phone) : 'No mobile number registered'}
                </Typography>
              </Box>
            </Box>
          </Box>

          {emailUrl && copy && (
            <Typography variant="body2" color="textSecondary">
              The email goes with {copy.name || copy.email} ({copy.role}, {copy.email}) in copy.
            </Typography>
          )}

          {!emailUrl && !smsUrl && (
            <Alert severity="warning">
              Add an email address or mobile phone number to this contact before sending a message.
            </Alert>
          )}

          <Box>
            <Typography variant="caption" color="textSecondary" component="div" sx={{ mb: 0.75 }}>
              Message type
            </Typography>
            <ToggleButtonGroup
              exclusive
              size="small"
              color="primary"
              value={template}
              onChange={(_, value) => { if (value) onTemplateChange(value) }}
              aria-label="Message type"
            >
              {contactMessageTemplates.map((option) => (
                <ToggleButton key={option.value} value={option.value} sx={{ textTransform: 'none', px: 1.5 }}>
                  {option.label}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
          </Box>

          {emailUrl && (
            <Typography variant="body2" color="textSecondary">
              <strong>Subject:</strong> {subject}
            </Typography>
          )}

          <TextField
            label="Message"
            value={message}
            onChange={(event) => onMessageChange(event.target.value)}
            multiline
            minRows={5}
            fullWidth
          />
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5, gap: 0.5 }}>
        <Button color="inherit" onClick={onClose}>Cancel</Button>
        <Button
          component={emailUrl ? 'a' : 'button'}
          href={emailUrl || undefined}
          disabled={!emailUrl}
          variant="outlined"
          startIcon={<MailOutlineRoundedIcon />}
        >
          Email
        </Button>
        <Button
          component={smsUrl ? 'a' : 'button'}
          href={smsUrl || undefined}
          disabled={!smsUrl}
          variant="contained"
          startIcon={<SmsOutlinedIcon />}
          disableElevation
        >
          SMS
        </Button>
      </DialogActions>
    </Dialog>
  )
}

const changeDateFormatter = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
})

function formatChangeDate(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : changeDateFormatter.format(date)
}

// What each extra event looks like in the hero, so it is not read as the
// stage (DM, EXT, HW) it hangs from.
const EXTRA_EVENT_ICONS = {
  shutter: <BlindsRoundedIcon />,
  'install-only': <BuildRoundedIcon />,
  'baseboard-install': <StraightenRoundedIcon />,
  'lock-up': <LockRoundedIcon />,
  weatherstripping: <AirRoundedIcon />,
}

function ScheduleRow({ label, lotStart, lotEnd, lotNumbers, date, dateOwner, note, tone, confirmed = false, focused = false }) {
  return (
    <Box className={`schedule-row activity-tone--${tone}${focused ? ' is-focused' : ''}`}>
      <Box className="schedule-row__date">
        <Box className="schedule-row__date-value">
          <CalendarMonthRoundedIcon fontSize="small" />
          <span>{formatDate(date)}</span>
        </Box>
        <span className="schedule-row__owner">{getDateOwnerLabel(dateOwner)}</span>
      </Box>
      <Box className="schedule-row__label">
        <Typography variant="body2" sx={{ fontWeight: 750 }}>{confirmed ? `* ${label}` : label}</Typography>
        {confirmed && <Chip size="small" color="success" variant="outlined" label="Confirmed" />}
        {focused && <span className="schedule-row__focus">This event</span>}
      </Box>
      <Typography variant="caption" color="textSecondary">
        {getLotsLabel(lotStart, lotEnd, lotNumbers)} · All day
      </Typography>
      {note && (
        <Typography variant="body2" className="schedule-row__note">
          {note}
        </Typography>
      )}
    </Box>
  )
}

function DateHistory({ history, tone }) {
  if (!history?.length) return null

  return (
    <Box className="activity-detail__section">
      <Box className="activity-detail__section-title">
        <Box>
          <Typography variant="subtitle1" sx={{ fontWeight: 750 }}>Date change history</Typography>
          <Typography variant="caption" color="textSecondary">
            Previous date, date type and note for this event.
          </Typography>
        </Box>
        <Chip size="small" icon={<HistoryRoundedIcon />} label={history.length} />
      </Box>
      <Stack spacing={0.75}>
        {[...history].reverse().map((entry, index) => (
          <Paper
            key={`${entry.changedAt}-${entry.date}-${index}`}
            variant="outlined"
            className={`date-history-row activity-tone--${tone}`}
          >
            <Box className="date-history-row__heading">
              <Box className="date-history-row__date">
                <CalendarMonthRoundedIcon fontSize="small" />
                <Typography variant="body2" sx={{ fontWeight: 750 }}>{formatDate(entry.date)}</Typography>
              </Box>
              <Chip size="small" variant="outlined" label={getDateOwnerLabel(entry.dateOwner)} />
            </Box>
            <Typography variant="body2" color={entry.note ? 'textPrimary' : 'textSecondary'}>
              {entry.note || 'No note was saved for this date.'}
            </Typography>
            {formatChangeDate(entry.changedAt) && (
              <Typography variant="caption" color="textSecondary">
                Replaced {formatChangeDate(entry.changedAt)}
              </Typography>
            )}
          </Paper>
        ))}
      </Stack>
    </Box>
  )
}

function StageScheduleDetail({ activityType, schedule, lotStart, lotEnd, lotNumbers, focusVariant = null }) {
  const type = activityTypeMap[activityType]
  const tone = getActivityTone(activityType, schedule.orderMaterial)
  const schedules = schedule.splitPhase
    ? schedule.splitParts.map((part) => ({
      ...part,
      lotNumbers: lotNumbers.filter((lot) => (
        Number(lot) >= Number(part.lotStart) && Number(lot) <= Number(part.lotEnd)
      )),
    }))
    : [{
      id: `${activityType}-base`,
      lotStart,
      lotEnd,
      lotNumbers,
      date: schedule.date,
      dateOwner: schedule.dateOwner,
      note: schedule.note,
      confirmed: schedule.confirmed,
    }]
  const optionLabels = [
    schedule.orderMaterial && 'Order material',
    schedule.installOnly && 'Install only',
    schedule.baseboardInstall && 'Baseboard install',
    schedule.splitPhase && 'Split phase',
    schedule.shutters && 'Shutter',
    schedule.lockUp && 'Lock up',
    schedule.weatherstripping && 'Weatherstripping',
  ].filter(Boolean)

  return (
    <Box className="activity-detail__stage">
      <Box className="activity-detail__stage-heading">
        <Box className={`activity-stage-title activity-tone--${tone}`}>
          <span className="activity-stage-title__dot" />
          <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>{type.label}</Typography>
        </Box>
        <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {optionLabels.map((label) => <Chip key={label} size="small" label={label} />)}
        </Stack>
      </Box>
      <Stack spacing={0.75}>
        {schedules.map((part, index) => (
          <ScheduleRow
            key={part.id ?? `${activityType}-${index}`}
            label={schedule.splitPhase ? `Division ${index + 1}` : type.label}
            lotStart={part.lotStart}
            lotEnd={part.lotEnd}
            lotNumbers={part.lotNumbers}
            date={part.date}
            dateOwner={part.dateOwner ?? schedule.dateOwner}
            note={part.note ?? schedule.note}
            tone={tone}
            confirmed={Boolean(part.confirmed)}
          />
        ))}
        {schedule.installOnly && (
          <ScheduleRow
            label="Install only"
            lotStart={lotStart}
            lotEnd={lotEnd}
            lotNumbers={lotNumbers}
            date={schedule.installDate}
            dateOwner={schedule.installDateOwner}
            note={schedule.installDateNote}
            tone={tone}
            confirmed={Boolean(schedule.installConfirmed)}
            focused={focusVariant === 'install-only'}
          />
        )}
        {schedule.baseboardInstall && (
          <ScheduleRow
            label="Baseboard install"
            lotStart={lotStart}
            lotEnd={lotEnd}
            lotNumbers={lotNumbers}
            date={schedule.baseboardInstallDate}
            dateOwner={schedule.baseboardInstallDateOwner}
            note={schedule.baseboardInstallDateNote}
            confirmed={Boolean(schedule.baseboardInstallConfirmed)}
            tone={getActivityTone(activityType, false, 'baseboard-install')}
            focused={focusVariant === 'baseboard-install'}
          />
        )}
        {schedule.lockUp && (
          <ScheduleRow
            label="Lock up"
            lotStart={lotStart}
            lotEnd={lotEnd}
            lotNumbers={lotNumbers}
            date={schedule.lockUpDate}
            dateOwner={schedule.lockUpDateOwner}
            note={schedule.lockUpDateNote}
            confirmed={Boolean(schedule.lockUpConfirmed)}
            tone={tone}
            focused={focusVariant === 'lock-up'}
          />
        )}
        {schedule.weatherstripping && (
          <ScheduleRow
            label="Weatherstripping"
            lotStart={lotStart}
            lotEnd={lotEnd}
            lotNumbers={lotNumbers}
            date={schedule.weatherstrippingDate}
            dateOwner={schedule.weatherstrippingDateOwner}
            note={schedule.weatherstrippingDateNote}
            confirmed={Boolean(schedule.weatherstrippingConfirmed)}
            tone={tone}
            focused={focusVariant === 'weatherstripping'}
          />
        )}
      </Stack>
    </Box>
  )
}

export default function ActivityDetail({
  event,
  jobs = [],
  people = [],
  builderContacts = [],
  onClose,
  onEdit,
  onDelete,
  onRemoveExtra,
  canEdit = true,
  deleting = false,
  notice = '',
  onDismissNotice,
}) {
  const { profile } = useAuth()
  const [contactTarget, setContactTarget] = useState(null)
  const [contactMessage, setContactMessage] = useState('')
  const [contactTemplate, setContactTemplate] = useState('blank')
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [deleteError, setDeleteError] = useState('')

  if (!event) return null

  const props = event.extendedProps
  // An extra event (Shutter, install only, baseboard install, lock up, weatherstripping) is taken
  // off on its own; EXT, DM and HW belong to an activity that is deleted as a whole.
  const extraKey = extraEventKey(props)
  const extraLabel = extraEventLabel(extraKey)
  const type = activityTypeMap[props.activityType]
  const tone = getActivityTone(props.activityType, props.orderMaterial, props.variant, props.dateOwner)
  const phaseLotNumbers = props.phaseLotNumbers ?? props.lotNumbers ?? []
  const lotStart = phaseLotNumbers[0] ?? props.lotStart
  const lotEnd = phaseLotNumbers.at(-1) ?? props.lotEnd
  const eventContacts = getEventContacts(props, jobs, people, builderContacts)
  const followUp = getFollowUpStatusMeta(props.followUp)

  // The date of the event that was opened (a division or an extra event has its own).
  const eventDate = String(event.start ?? '').slice(0, 10)
  const contactTemplateMessage = createTemplateContactMessage(contactTemplate, props, eventDate, contactTarget?.name)
  const contactSubject = contactTemplateMessage?.subject
    ?? createEventContactSubject(props, getContactEventLabel(props))

  const writeContactMessage = (contact, template) => {
    setContactTemplate(template)
    setContactMessage(
      createTemplateContactMessage(template, props, eventDate, contact.name)?.body
        ?? createEventContactMessage(props, getContactEventLabel(props), contact.name),
    )
  }

  const openContact = (contact) => {
    setContactTarget(contact)
    writeContactMessage(contact, 'blank')
  }

  const closeDeleteDialog = () => {
    if (deleting) return
    setDeleteDialogOpen(false)
    setDeleteError('')
  }

  const confirmDelete = async () => {
    setDeleteError('')
    try {
      await (extraLabel ? onRemoveExtra() : onDelete())
    } catch (error) {
      setDeleteError(error.message)
    }
  }

  return (
    <Box className="activity-drawer__layout">
      <DrawerHeader
        eyebrow={extraLabel ?? 'PRODUCTION ACTIVITY'}
        title={`Job #${props.jobCode}`}
        onClose={onClose}
      />

      <Box className="activity-drawer__scroll">
        {/* The result of the save that brought the person here, at the top of a view that opens
            at its top, so it is seen without looking for it. */}
        {notice && (
          <Alert
            severity="success"
            role="status"
            className="activity-drawer__notice"
            onClose={onDismissNotice}
          >
            <AlertTitle>Saved</AlertTitle>
            {notice}
          </Alert>
        )}

        {extraLabel ? (
          <Box className={`activity-detail__hero activity-detail__hero--extra activity-tone--${tone}`}>
            <Box className="activity-detail__type-mark" aria-hidden="true">
              {EXTRA_EVENT_ICONS[extraKey]}
            </Box>
            <Box className="activity-detail__hero-text">
              <span className="activity-detail__hero-title">{extraLabel}</span>
              <span className="activity-detail__hero-date">
                {formatDate(String(event.start).slice(0, 10))}
                <span className="activity-detail__hero-owner">{getDateOwnerLabel(props.dateOwner)}</span>
              </span>
              <span className="activity-detail__hero-meta">
                {type.shortLabel} · {props.phase} · {getLotsLabel(lotStart, lotEnd, phaseLotNumbers)}
              </span>
            </Box>
          </Box>
        ) : (
          <Box className={`activity-detail__hero activity-tone--${tone}`}>
            <Box className="activity-detail__type-mark">{type.shortLabel}</Box>
            <Box>
              <Typography variant="h6" sx={{ fontWeight: 780 }}>{type.label}</Typography>
              <Typography variant="body2" color="textSecondary">
                {props.phase} · {getLotsLabel(lotStart, lotEnd, phaseLotNumbers)}
              </Typography>
            </Box>
            <Chip size="small" label="Production" className="activity-detail__chip" />
          </Box>
        )}

        {followUp && (
          <Alert severity={followUp.color === 'default' ? 'info' : followUp.color}>
            <Typography variant="body2" sx={{ fontWeight: 760 }}>
              Builder follow-up: {followUp.label}
            </Typography>
            {props.followUp?.confirmedForDate && (
              <Typography variant="caption" sx={{ display: 'block' }}>
                Confirmed date: {formatDate(props.followUp.confirmedForDate)}
              </Typography>
            )}
            {props.followUp?.note && (
              <Typography variant="caption" sx={{ display: 'block' }}>
                {props.followUp.note}
              </Typography>
            )}
          </Alert>
        )}

        <Box className="activity-detail__grid">
          <DetailRow icon={<BusinessRoundedIcon />} label="Builder">{props.builder}</DetailRow>
          <DetailRow icon={<LocationOnOutlinedIcon />} label="Community">{props.community}</DetailRow>
          <DetailRow icon={<LayersOutlinedIcon />} label="Phase">{props.phase}</DetailRow>
          {props.building && (
            <DetailRow icon={<ApartmentRoundedIcon />} label="Building">{props.building}</DetailRow>
          )}
          <ContactDetailRow contact={eventContacts.supervisor} onClick={openContact} />
          <ContactDetailRow contact={eventContacts.superintendent} onClick={openContact} />
        </Box>

        <Divider />

        <Box className="activity-detail__section">
          <Box className="activity-detail__section-title">
            <Box>
              <Typography variant="subtitle1" sx={{ fontWeight: 750 }}>{type.label} schedule</Typography>
              <Typography variant="caption" color="textSecondary">
                {extraLabel
                  ? `Where ${extraLabel.toLowerCase()} sits in the ${type.shortLabel} stage.`
                  : 'Options and dates for the selected event.'}
              </Typography>
            </Box>
            <Chip size="small" label={type.shortLabel} />
          </Box>
          <StageScheduleDetail
            activityType={props.activityType}
            schedule={props.productionSchedule[props.activityType]}
            lotStart={lotStart}
            lotEnd={lotEnd}
            lotNumbers={phaseLotNumbers}
            focusVariant={extraLabel ? props.variant : null}
          />
        </Box>

        <DateHistory history={props.dateHistory} tone={tone} />

        {props.notes && (
          <Paper variant="outlined" className="activity-detail__notes">
            <Typography variant="caption" color="textSecondary" sx={{ fontWeight: 750 }}>NOTES</Typography>
            <Typography variant="body2">{props.notes}</Typography>
          </Paper>
        )}
      </Box>

      <Box className="activity-drawer__footer activity-drawer__footer--detail">
        <Button
          variant="outlined"
          color="error"
          startIcon={<DeleteOutlineRoundedIcon />}
          onClick={() => setDeleteDialogOpen(true)}
          disabled={!canEdit || deleting}
          className="activity-drawer__delete-action"
        >
          {extraLabel ? `Remove ${extraLabel.toLowerCase()}` : 'Delete activity'}
        </Button>
        <Button variant="outlined" color="inherit" onClick={onClose}>Close</Button>
        <Button
          variant="contained"
          startIcon={<EditOutlinedIcon />}
          onClick={onEdit}
          disabled={!canEdit || deleting}
          disableElevation
        >
          Configure {type.shortLabel}
        </Button>
      </Box>

      <Dialog open={deleteDialogOpen} onClose={closeDeleteDialog} fullWidth maxWidth="xs">
        <DialogTitle>
          {extraLabel ? `Remove ${extraLabel.toLowerCase()}?` : 'Delete Production activity?'}
        </DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 0.5 }}>
            <Typography variant="body2" color="textSecondary">
              {extraLabel
                ? `Only this ${extraLabel.toLowerCase()} event is removed. The EXT, DM and HW events and the rest of the activity stay as they are, and the date history is kept.`
                : 'This deletes the whole activity: every calendar event in it, including EXT, Shutter, DM, HW and any extra events (install only, baseboard install, lock up, weatherstripping). The persisted activity and its audit history will be retained.'}
            </Typography>
            {deleteError && <Alert severity="error">{deleteError}</Alert>}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button color="inherit" onClick={closeDeleteDialog} disabled={deleting}>Cancel</Button>
          <Button
            variant="contained"
            color="error"
            startIcon={<DeleteOutlineRoundedIcon />}
            onClick={confirmDelete}
            disabled={deleting}
            disableElevation
          >
            {extraLabel
              ? (deleting ? 'Removing…' : 'Remove event')
              : (deleting ? 'Deleting…' : 'Delete activity')}
          </Button>
        </DialogActions>
      </Dialog>

      <ContactActionDialog
        contact={contactTarget}
        copy={schedulingCopy(eventContacts.scheduling, { recipientEmail: contactTarget?.email, userEmail: profile?.email })}
        subject={contactSubject}
        template={contactTemplate}
        onTemplateChange={(template) => writeContactMessage(contactTarget, template)}
        message={contactMessage}
        onMessageChange={setContactMessage}
        onClose={() => setContactTarget(null)}
      />
    </Box>
  )
}
