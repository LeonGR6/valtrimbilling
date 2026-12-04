import {
  Alert,
  Box,
  Button,
  Card,
  CircularProgress,
  Typography,
} from '@mui/material'
import Inventory2RoundedIcon from '@mui/icons-material/Inventory2Rounded'
import { formatSearchDate, groupEventsByDay } from '../utils/calendarEventSearch.js'
import { ResultRow } from './CalendarSearchResults.jsx'

/**
 * The EXT events still missing "Order material" (purple in the Calendar), as one list by day from
 * the oldest to the most recent. Selecting one opens it in the drawer, like on the Calendar.
 */
export default function OrderMaterials({
  missing,
  today,
  ready,
  error = null,
  selectedId,
  onOpen,
  onRetry,
}) {
  const groups = groupEventsByDay(missing)

  if (error) {
    return (
      <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto', p: { xs: 2.5, md: 4 } }}>
        <Alert
          severity="error"
          action={onRetry ? <Button color="inherit" onClick={onRetry}>Retry</Button> : undefined}
        >
          The Calendar events could not be loaded: {error}
        </Alert>
      </Box>
    )
  }

  if (!ready) {
    return (
      <Box sx={{ minHeight: 220, flex: 1, display: 'grid', placeItems: 'center' }}>
        <CircularProgress size={30} aria-label="Loading Order material events" />
      </Box>
    )
  }

  return (
    <Box className="calendar-search" role="region" aria-label="Order material events">
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap', pt: 1 }}>
        <Typography variant="body2" color="text.secondary">
          {missing.length} EXT {missing.length === 1 ? 'event' : 'events'} without Order material
          checked, the oldest first.
        </Typography>
      </Box>

      {groups.length === 0 ? (
        <Card variant="outlined" sx={{ p: 5, mt: 2, textAlign: 'center' }}>
          <Inventory2RoundedIcon color="disabled" sx={{ fontSize: 42 }} />
          <Typography fontWeight={750} sx={{ mt: 1 }}>
            Every EXT event has Order material checked
          </Typography>
          <Typography variant="body2" color="text.secondary">
            An EXT event without Order material will appear here.
          </Typography>
        </Card>
      ) : groups.map((group) => (
        <Box key={group.date} className="calendar-search__day">
          <Typography variant="subtitle2" className="calendar-search__date">
            {formatSearchDate(group.date)}
            {group.date === today && <span className="calendar-search__today">Today</span>}
          </Typography>
          {group.events.map((event) => (
            <ResultRow
              key={event.id}
              event={event}
              selected={event.id === selectedId}
              onOpen={onOpen}
            />
          ))}
        </Box>
      ))}
    </Box>
  )
}
