import { useMemo, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import {
  Alert,
  Box,
  Button,
  Card,
  Chip,
  CircularProgress,
  Divider,
  Link,
  Stack,
  Typography,
} from '@mui/material'
import EventAvailableRoundedIcon from '@mui/icons-material/EventAvailableRounded'
import EventBusyRoundedIcon from '@mui/icons-material/EventBusyRounded'

import ChangeOrderEventDialog from '../../change-orders/components/ChangeOrderEventDialog.jsx'
import {
  describeEventLots,
  describeWaiting,
  distinctScopes,
  eventsCreatedNotice,
  groupUnscheduledByJob,
} from '../../change-orders/services/changeOrderEventRecord.js'

const SCOPES_SHOWN = 2

/** "Dec 2, 2026" from the moment it was approved. */
function approvedOn(value) {
  const date = value ? new Date(value) : null
  if (!date || Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function WaitingOrder({ order, canSchedule, canOpenOrders, onSchedule }) {
  const scopes = distinctScopes(order.lines)
  const more = scopes.length - SCOPES_SHOWN
  const approved = approvedOn(order.approvedAt)

  return (
    <Stack
      direction={{ xs: 'column', sm: 'row' }}
      spacing={1.5}
      sx={{ px: 2.5, py: 1.75, alignItems: { sm: 'center' } }}
    >
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'baseline', flexWrap: 'wrap' }}>
          {canOpenOrders ? (
            <Link component={RouterLink} to={`/change-orders/${order.id}`} fontWeight={750} underline="hover">
              {order.number}
            </Link>
          ) : (
            <Typography fontWeight={750} component="span">{order.number}</Typography>
          )}
          {order.poCoNumber && (
            <Typography variant="body2" color="text.secondary" component="span" sx={{ overflowWrap: 'anywhere' }}>
              PO / CO # {order.poCoNumber}
            </Typography>
          )}
          {approved && (
            <Typography variant="caption" color="text.secondary" component="span">
              Approved {approved}
            </Typography>
          )}
        </Stack>
        <Typography variant="body2" fontWeight={600} sx={{ mt: 0.25, overflowWrap: 'anywhere' }}>
          {describeEventLots(order.lines)}
        </Typography>
        {scopes.slice(0, SCOPES_SHOWN).map((scope) => (
          <Typography
            key={scope}
            variant="body2"
            color="text.secondary"
            sx={{
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
              overflowWrap: 'anywhere',
            }}
          >
            {scope}
          </Typography>
        ))}
        {more > 0 && (
          <Typography variant="caption" color="text.secondary">
            and {more} more {more === 1 ? 'scope' : 'scopes'}
          </Typography>
        )}
      </Box>
      <Chip size="small" variant="outlined" label={describeWaiting(order.lines)} sx={{ alignSelf: { xs: 'flex-start', sm: 'center' } }} />
      <Button
        variant="contained"
        size="small"
        disableElevation
        disabled={!canSchedule}
        onClick={() => onSchedule(order)}
        aria-label={`Schedule the CO event of ${order.number}`}
        sx={{ flexShrink: 0, alignSelf: { xs: 'flex-start', sm: 'center' } }}
      >
        Schedule
      </Button>
    </Stack>
  )
}

/**
 * The approved Extras / COs whose lines are not charged with an EXT, DM or HW event and still have no event
 * of their own on the Calendar, by Job, each with a shortcut to schedule it (one event for all its lines,
 * or one for each). `onScheduled(message)` runs after an event was created, so the Calendar reads again.
 */
export default function UnscheduledChangeOrders({
  orders,
  loading,
  error = '',
  canSchedule,
  canOpenOrders = false,
  onScheduled,
  onRetry,
}) {
  const groups = useMemo(() => groupUnscheduledByJob(orders), [orders])
  const [scheduling, setScheduling] = useState(null)

  if (error) {
    return (
      <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto', p: { xs: 2.5, md: 4 } }}>
        <Alert
          severity="error"
          action={onRetry ? <Button color="inherit" onClick={onRetry}>Retry</Button> : undefined}
        >
          The Extras / COs waiting for an event could not be loaded: {error}
        </Alert>
      </Box>
    )
  }

  if (loading && orders.length === 0) {
    return (
      <Box sx={{ minHeight: 220, flex: 1, display: 'grid', placeItems: 'center' }}>
        <CircularProgress size={30} aria-label="Loading the Extras / COs waiting for an event" />
      </Box>
    )
  }

  return (
    // The Calendar page clips its content, so this tab scrolls on its own.
    <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto', p: { xs: 2.5, md: 4 } }}>
      {groups.length === 0 ? (
        <Card variant="outlined" sx={{ p: 5, textAlign: 'center' }}>
          <EventAvailableRoundedIcon color="success" sx={{ fontSize: 42 }} />
          <Typography fontWeight={750} sx={{ mt: 1 }}>
            Every approved Extra / CO has its event
          </Typography>
          <Typography variant="body2" color="text.secondary">
            An Extra / CO approved with lines on &quot;Own CO event&quot; appears here until it is scheduled.
          </Typography>
        </Card>
      ) : (
        <Stack spacing={2}>
          <Alert severity="warning">
            {orders.length} approved {orders.length === 1 ? 'Extra / CO has' : 'Extras / COs have'} work
            that is not on the Calendar yet: it is not charged with an EXT, DM or HW event and has no
            event of its own.
          </Alert>
          {!canSchedule && (
            <Alert severity="info">
              Your role can look at these but not schedule them.
            </Alert>
          )}
          {groups.map((job) => (
            <Card key={job.jobId} variant="outlined" sx={{ overflow: 'hidden' }}>
              <Stack
                direction="row"
                spacing={1.5}
                sx={{ px: 2.5, py: 1.75, bgcolor: 'action.hover', alignItems: 'center' }}
              >
                <EventBusyRoundedIcon color="warning" />
                <Box sx={{ minWidth: 0, flex: 1 }}>
                  <Typography fontWeight={800}>Job #{job.jobCode}</Typography>
                  <Typography variant="body2" color="text.secondary" noWrap>
                    {[job.builderName, job.community].filter(Boolean).join(' · ')}
                  </Typography>
                </Box>
                <Chip
                  size="small"
                  color="warning"
                  label={`${job.orders.length} ${job.orders.length === 1 ? 'Extra / CO' : 'Extras / COs'}`}
                />
              </Stack>
              {job.orders.map((order) => (
                <Box key={order.id}>
                  <Divider />
                  <WaitingOrder
                    order={order}
                    canSchedule={canSchedule}
                    canOpenOrders={canOpenOrders}
                    onSchedule={setScheduling}
                  />
                </Box>
              ))}
            </Card>
          ))}
        </Stack>
      )}

      {scheduling && (
        <ChangeOrderEventDialog
          order={scheduling}
          lines={scheduling.lines}
          onClose={() => setScheduling(null)}
          onSaved={(_, result) => {
            const { number } = scheduling
            setScheduling(null)
            onScheduled(`${number}: ${eventsCreatedNotice(result?.count ?? 1)}`)
          }}
        />
      )}
    </Box>
  )
}
