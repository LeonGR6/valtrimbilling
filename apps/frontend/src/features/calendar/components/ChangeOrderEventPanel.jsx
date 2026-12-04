import { useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Divider,
  Paper,
  Stack,
  Typography,
} from '@mui/material'
import ArrowForwardRoundedIcon from '@mui/icons-material/ArrowForwardRounded'
import BusinessRoundedIcon from '@mui/icons-material/BusinessRounded'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'
import EditOutlinedIcon from '@mui/icons-material/EditOutlined'
import LocationOnOutlinedIcon from '@mui/icons-material/LocationOnOutlined'
import ReceiptLongOutlinedIcon from '@mui/icons-material/ReceiptLongOutlined'
import ScheduleRoundedIcon from '@mui/icons-material/ScheduleRounded'
import TagRoundedIcon from '@mui/icons-material/TagRounded'

import { useAuth } from '../../auth/context/useAuth.js'
import { canOpenPage } from '../../auth/authorization/roleAccess.js'
import ChangeOrderEventDialog from '../../change-orders/components/ChangeOrderEventDialog.jsx'
import {
  canScheduleChangeOrderEvents,
  describeEventCount,
  describeEventLots,
  eventDateParts,
  eventDayDistance,
  eventWorkByScope,
  formatEventDay,
  groupText,
  todayKey,
} from '../../change-orders/services/changeOrderEventRecord.js'
import { deleteChangeOrderEvent } from '../../change-orders/services/changeOrderRepository.js'
import { formatDateTime } from '../../draw-invoice/utils/drawInvoiceFormatters.js'
import DrawerHeader from './DrawerHeader.jsx'

function InfoRow({ icon, label, muted = false, children }) {
  return (
    <Box className="activity-detail__row">
      <Box className="activity-detail__row-icon" aria-hidden="true">{icon}</Box>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0 }}>{label}</Typography>
        <Typography
          variant="body2"
          fontWeight={muted ? 500 : 650}
          color={muted ? 'text.secondary' : 'text.primary'}
          sx={{ overflowWrap: 'anywhere' }}
        >
          {children}
        </Typography>
      </Box>
    </Box>
  )
}

/** When the event was put on the Calendar and, if it was changed afterwards, when. */
function stampsText(event) {
  if (!event.createdAt) return ''
  const added = formatDateTime(event.createdAt)
  const changed = event.updatedAt ? formatDateTime(event.updatedAt) : added
  return changed === added ? `Added ${added}` : `Added ${added} · Last changed ${changed}`
}

/**
 * What an event of its own of an Extra / CO shows when it is opened on the Production Calendar: the day and
 * whether it is confirmed, the Job, the work by Scope of Work with its Lots (and the lines without a Lot, by
 * their place) and the note; the way to the Extra / CO and, for the roles that schedule them, changing its
 * date, note or Confirmed, or removing it. `onChanged(message)` runs after a change.
 */
export default function ChangeOrderEventPanel({ event, onClose, onChanged }) {
  const { profile } = useAuth()
  const canWrite = canScheduleChangeOrderEvents(profile?.roles)
  const canOpenOrder = ['changeOrders', 'drawInvoice', 'scheduling'].some((area) => canOpenPage(profile?.roles, area))
  const [editing, setEditing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState('')

  if (!event) return null

  const day = eventDateParts(event.date)
  const distance = eventDayDistance(event.date, todayKey())
  const work = eventWorkByScope(event.lots)
  const stamps = stampsText(event)

  const askRemove = () => {
    setError('')
    setConfirming(true)
  }

  const remove = async () => {
    setRemoving(true)
    setError('')
    try {
      await deleteChangeOrderEvent(event.id)
      setRemoving(false)
      setConfirming(false)
      await onChanged('CO event removed from the Calendar. What was in it needs an event again.', { closed: true })
    } catch (failure) {
      setRemoving(false)
      setError(failure.message)
    }
  }

  return (
    <Box className="activity-drawer__layout">
      <DrawerHeader eyebrow="EXTRA / CHANGE ORDER EVENT" title={event.changeOrderNumber} onClose={onClose} />

      <Box className="activity-drawer__scroll">
        <Box className="activity-detail__hero activity-detail__hero--extra activity-tone--change-order">
          <Box className="co-event__leaf" aria-hidden="true">
            <span className="co-event__leaf-month">{day?.month ?? '—'}</span>
            <span className="co-event__leaf-day">{day?.day ?? '··'}</span>
          </Box>
          <Box className="activity-detail__hero-text">
            <span className="activity-detail__hero-title">{day?.long ?? 'No date'}</span>
            <span className="co-event__status">
              {distance && <span>{distance}</span>}
              <span className={event.confirmed ? 'co-event__pill' : 'co-event__pill co-event__pill--pending'}>
                {event.confirmed ? <CheckCircleRoundedIcon /> : <ScheduleRoundedIcon />}
                {event.confirmed ? 'Confirmed' : 'Not confirmed yet'}
              </span>
            </span>
            {event.lots.length > 0 && (
              <span className="activity-detail__hero-meta">{describeEventLots(event.lots)}</span>
            )}
          </Box>
        </Box>

        <Box className="activity-detail__grid">
          <InfoRow icon={<TagRoundedIcon />} label="Job">#{event.jobCode}</InfoRow>
          <InfoRow icon={<LocationOnOutlinedIcon />} label="Community" muted={!event.community}>
            {event.community || 'Not on file'}
          </InfoRow>
          <InfoRow icon={<BusinessRoundedIcon />} label="Builder" muted={!event.builderName}>
            {event.builderName || 'Not on file'}
          </InfoRow>
          <InfoRow icon={<ReceiptLongOutlinedIcon />} label="PO / CO #" muted={!event.poCoNumber}>
            {event.poCoNumber || 'Not on file'}
          </InfoRow>
        </Box>

        {work.length > 0 && (
          <>
            <Divider />
            <Box className="activity-detail__section activity-tone--change-order">
              <Box className="activity-detail__section-title">
                <Box>
                  <Typography variant="subtitle1" fontWeight={750}>Scope of Work</Typography>
                  <Typography variant="caption" color="text.secondary">What is done on this day, and where.</Typography>
                </Box>
                <Chip size="small" label={describeEventCount(event.lots)} className="activity-detail__chip" />
              </Box>
              {work.map((group) => (
                <Box key={group.scope || '(none)'} className="co-event__scope">
                  <Typography
                    variant="body2"
                    className={group.scope ? 'co-event__scope-text' : 'co-event__scope-text co-event__scope-text--empty'}
                  >
                    {group.scope || 'No Scope of Work written'}
                  </Typography>
                  <Box component="dl" className="co-event__places">
                    {group.places.map((place) => (
                      <Box key={place.place || '(lots)'} className="co-event__place">
                        {place.place && <dt>{place.place}</dt>}
                        <dd className={place.place ? undefined : 'co-event__place-wide'}>{groupText(place)}</dd>
                      </Box>
                    ))}
                    {group.plans.length > 0 && (
                      <Box className="co-event__place">
                        <dt>{group.plans.length === 1 ? 'Plan type' : 'Plan types'}</dt>
                        <dd>{group.plans.join(', ')}</dd>
                      </Box>
                    )}
                  </Box>
                </Box>
              ))}
            </Box>
          </>
        )}

        {event.note && (
          <Paper variant="outlined" className="activity-detail__notes">
            <Typography variant="caption" color="text.secondary" fontWeight={750}>NOTE</Typography>
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{event.note}</Typography>
          </Paper>
        )}

        {stamps && (
          <Typography variant="caption" color="text.secondary" className="co-event__stamps">{stamps}</Typography>
        )}
      </Box>

      <Box className="activity-drawer__footer activity-drawer__footer--detail co-event__footer">
        {canWrite && (
          <Button
            variant="outlined"
            color="error"
            startIcon={<DeleteOutlineRoundedIcon />}
            onClick={askRemove}
            className="activity-drawer__delete-action"
          >
            Remove event
          </Button>
        )}
        {canOpenOrder && (
          <Button
            variant="outlined"
            component={RouterLink}
            to={`/change-orders/${event.changeOrderId}`}
            endIcon={<ArrowForwardRoundedIcon />}
          >
            Open {event.changeOrderNumber}
          </Button>
        )}
        {canWrite && (
          <Button variant="contained" disableElevation startIcon={<EditOutlinedIcon />} onClick={() => setEditing(true)}>
            Edit event
          </Button>
        )}
        {!canWrite && !canOpenOrder && (
          <Button variant="outlined" color="inherit" onClick={onClose}>Close</Button>
        )}
      </Box>

      {editing && (
        <ChangeOrderEventDialog
          order={{ id: event.changeOrderId, number: event.changeOrderNumber }}
          event={event}
          onClose={() => setEditing(false)}
          onSaved={async () => {
            setEditing(false)
            await onChanged('CO event changed.')
          }}
        />
      )}

      <Dialog open={confirming} onClose={() => !removing && setConfirming(false)} maxWidth="xs" fullWidth>
        <DialogTitle>Remove this CO event?</DialogTitle>
        <DialogContent>
          <Stack spacing={2}>
            <DialogContentText>
              {[formatEventDay(event.date), event.changeOrderNumber, describeEventLots(event.lots)].filter(Boolean).join(' · ')}.
              {' '}It leaves the Calendar and what is in it will need an event again.
            </DialogContentText>
            {error && <Alert severity="error">{error}</Alert>}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button color="inherit" onClick={() => setConfirming(false)} disabled={removing}>Keep it</Button>
          <Button
            color="error"
            variant="contained"
            disableElevation
            startIcon={<DeleteOutlineRoundedIcon />}
            onClick={remove}
            disabled={removing}
          >
            {removing ? 'Removing…' : 'Remove event'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}
