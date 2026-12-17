import { useState } from 'react'
import {
  Box,
  ButtonBase,
  Chip,
  InputAdornment,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import CheckRoundedIcon from '@mui/icons-material/CheckRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'

import { CatalogEmptyState } from '../../../components/common/CatalogPage'
import {
  EVENT_STATUS,
  GOOGLE_COMPARISON,
  GOOGLE_KEPT_HELP,
  GOOGLE_TODAY_HELP,
  calendarAction,
  eventCounts,
  eventsByDay,
  formatDay,
  googleNotice,
  lineChips,
  visibleEvents,
} from '../services/purchasingRecord.js'

// Events: the DM, HW and WS events of the window grouped by day, each one line: the event, the purchasing
// lines it would show (in short: category, PO, complete), how it matched, and how that compares with Google.
// The full lines and the rows behind them are in the event panel.

function LineChips({ event }) {
  const chips = lineChips(event)
  if (!chips.length) return <Typography variant="body2" color="text.secondary">No purchasing line</Typography>
  return (
    <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap' }}>
      {chips.map((chip) => (
        <Chip
          key={chip.key}
          size="small"
          variant="outlined"
          color={chip.complete ? 'success' : 'default'}
          icon={chip.complete ? <CheckRoundedIcon /> : undefined}
          label={chip.label}
          sx={{ fontVariantNumeric: 'tabular-nums', '& .MuiChip-label': { px: 1 } }}
        />
      ))}
    </Stack>
  )
}

function EventRow({ event, compared, onOpen }) {
  const status = EVENT_STATUS[event.status]
  const google = event.google ? GOOGLE_COMPARISON[event.google.comparison] : null
  const kept = calendarAction(event) === 'KEEP' && event.inWindow
  return (
    <ButtonBase
      onClick={() => onOpen(event.scheduleId)}
      sx={{
        width: '100%',
        display: 'grid',
        gridTemplateColumns: { xs: '1fr', sm: 'minmax(0, 1fr) auto' },
        gap: { xs: 1, sm: 2 },
        alignItems: 'start',
        textAlign: 'left',
        px: 2,
        py: 1.5,
        '&:hover': { bgcolor: 'action.hover' },
        '&.Mui-focusVisible': { bgcolor: 'action.focus' },
      }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{event.title}</Typography>
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 1 }}>
          {event.builderName}, job {event.jobCode}
        </Typography>
        <LineChips event={event} />
      </Box>
      <Stack spacing={0.75} sx={{ alignItems: { xs: 'flex-start', sm: 'flex-end' } }}>
        <Chip
          size="small"
          color={status.color}
          variant={event.status === 'MATCHED' ? 'outlined' : 'filled'}
          label={`${status.label} · ${event.pos.length} row${event.pos.length === 1 ? '' : 's'}`}
        />
        {compared && google && (
          <Tooltip title={google.help} arrow placement="left">
            <Chip size="small" variant="outlined" color={google.color} label={google.label} />
          </Tooltip>
        )}
        {kept && (
          <Tooltip title={GOOGLE_KEPT_HELP} arrow placement="left">
            <Typography variant="caption" color="text.secondary">Google kept until reviewed</Typography>
          </Tooltip>
        )}
      </Stack>
    </ButtonBase>
  )
}

export default function PurchasingEvents({ result, day, onClearDay, initialDiffering = false, onOpen }) {
  const [status, setStatus] = useState('all')
  const [search, setSearch] = useState('')
  const [includeLaterDm, setIncludeLaterDm] = useState(false)
  const [onlyDiffering, setOnlyDiffering] = useState(initialDiffering)
  const compared = result.google?.status === 'READ'
  const counts = eventCounts(result, { includeLaterDm })
  const events = visibleEvents(result, { includeLaterDm, status, search, onlyDiffering: compared && onlyDiffering, day })
  const groups = eventsByDay(events)
  const notice = googleNotice(result.google)

  return (
    <Stack spacing={2}>
      <Stack direction={{ xs: 'column', lg: 'row' }} spacing={1.5} sx={{ alignItems: { lg: 'center' }, justifyContent: 'space-between' }}>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={status}
          onChange={(_, next) => next && setStatus(next)}
          aria-label="Match status"
          sx={{ flexWrap: 'wrap', '& .MuiToggleButton-root': { textTransform: 'none', fontWeight: 600, px: 1.5 } }}
        >
          <ToggleButton value="all">All {counts.all}</ToggleButton>
          <ToggleButton value="MATCHED">Matched {counts.MATCHED}</ToggleButton>
          <ToggleButton value="REVIEW">Review {counts.REVIEW}</ToggleButton>
          <ToggleButton value="MISSING">No records {counts.MISSING}</ToggleButton>
        </ToggleButtonGroup>
        <TextField
          size="small"
          placeholder="Search community, PO, Lot…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          sx={{ minWidth: { lg: 280 } }}
          slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchRoundedIcon fontSize="small" /></InputAdornment> } }}
        />
      </Stack>

      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
        {day && <Chip color="primary" label={`Only ${formatDay(day)}`} onDelete={onClearDay} />}
        {compared && (
          <Chip
            variant={onlyDiffering ? 'filled' : 'outlined'}
            color={onlyDiffering ? 'primary' : 'default'}
            label="Differs from Google"
            onClick={() => setOnlyDiffering((value) => !value)}
            aria-pressed={onlyDiffering}
          />
        )}
        {!day && (
          <Chip
            variant={includeLaterDm ? 'filled' : 'outlined'}
            color={includeLaterDm ? 'primary' : 'default'}
            label="DM events after 21 days"
            onClick={() => setIncludeLaterDm((value) => !value)}
            aria-pressed={includeLaterDm}
          />
        )}
        {notice && (
          <Tooltip title={`${notice.text} ${GOOGLE_TODAY_HELP}`} arrow>
            <Stack direction="row" spacing={0.5} tabIndex={0} sx={{ ml: { sm: 'auto' }, alignItems: 'center', color: 'text.secondary' }}>
              <Typography variant="caption">
                {result.google?.writesEnabled ? 'The app writes the purchasing lines' : 'Calendar writes off: compared with Google only'}
              </Typography>
              <InfoOutlinedIcon sx={{ fontSize: 16 }} aria-hidden="true" />
            </Stack>
          </Tooltip>
        )}
      </Stack>

      {groups.length === 0 ? (
        <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1.5 }}>
          <CatalogEmptyState title="No events" description="Try another status, search or day." />
        </Box>
      ) : (
        <Stack spacing={2.5}>
          {groups.map((group) => (
            <Box component="section" key={group.day} aria-label={formatDay(group.day)}>
              <Stack direction="row" spacing={1} sx={{ alignItems: 'baseline', mb: 0.75 }}>
                <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>
                  {formatDay(group.day)}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  {group.events.length} event{group.events.length === 1 ? '' : 's'}
                </Typography>
              </Stack>
              <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1.5, overflow: 'hidden', bgcolor: 'background.paper' }}>
                {group.events.map((event, index) => (
                  <Box key={event.scheduleId} sx={{ borderTop: index ? 1 : 0, borderColor: 'divider' }}>
                    <EventRow event={event} compared={compared} onOpen={onOpen} />
                  </Box>
                ))}
              </Box>
            </Box>
          ))}
        </Stack>
      )}
    </Stack>
  )
}
