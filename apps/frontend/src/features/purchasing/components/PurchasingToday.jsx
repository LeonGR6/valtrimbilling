import { Box, ButtonBase, Stack, Tooltip, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'

import { attentionItems, formatDay, runwayDays } from '../services/purchasingRecord.js'

// Today: the first thing seen. The installation runway (every day of the 21-day window with its DM, HW and
// WS events, each a mark coloured by how its material stands), then what needs someone, most urgent first.

const STATE_COLOR = { ok: 'success', review: 'warning', missing: 'error' }
const STATE_LABEL = { ok: 'On track', review: 'Waiting for review', missing: 'No Purchasing Log record' }

function eventMarkState(event) {
  if (event.status === 'MISSING') return 'missing'
  if (event.status === 'REVIEW' || (event.review ?? []).some((item) => item.kind !== 'PO_NOT_CONFIRMED')) return 'review'
  return 'ok'
}

function RunwayDay({ day, isToday, onPick }) {
  const hasEvents = day.events.length > 0
  const label = `${formatDay(day.day)}: ${day.events.length} event${day.events.length === 1 ? '' : 's'}` +
    (day.review ? `, ${day.review} to review` : '') + (day.missing ? `, ${day.missing} without a record` : '')
  return (
    <ButtonBase
      onClick={() => hasEvents && onPick(day.day)}
      disabled={!hasEvents}
      aria-label={label}
      sx={(theme) => ({
        flex: day.weekend ? '0 0 28px' : '1 0 44px',
        minWidth: day.weekend ? 28 : 44,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'stretch',
        justifyContent: 'flex-start',
        gap: 0.75,
        px: 0.5,
        pt: 1,
        pb: 1.25,
        borderRadius: 1,
        borderLeft: day.weekday === 'Mon' ? `1px solid ${theme.palette.divider}` : 'none',
        bgcolor: isToday ? alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.16 : 0.07) : 'transparent',
        '&:hover': hasEvents ? { bgcolor: alpha(theme.palette.primary.main, 0.12) } : {},
        '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: 1 },
      })}
    >
      <Box sx={{ textAlign: 'center', lineHeight: 1.1 }}>
        <Typography
          component="div"
          sx={{ fontSize: 11, fontWeight: 600, color: day.weekend ? 'text.disabled' : 'text.secondary' }}
        >
          {day.weekend ? day.weekday.slice(0, 1) : day.weekday}
        </Typography>
        <Typography
          component="div"
          sx={{
            fontSize: day.weekend ? 12 : 15,
            fontWeight: isToday ? 800 : 700,
            color: day.weekend ? 'text.disabled' : isToday ? 'primary.main' : 'text.primary',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {day.date}
        </Typography>
      </Box>
      <Stack spacing={0.5} sx={{ alignItems: 'center', minHeight: 24 }}>
        {day.events.map((event) => {
          const state = eventMarkState(event)
          return (
            <Tooltip key={event.scheduleId} title={`${event.title} · ${STATE_LABEL[state]}`} placement="top" arrow>
              <Box
                sx={{
                  width: '100%',
                  maxWidth: 30,
                  height: 8,
                  borderRadius: 0.75,
                  bgcolor: `${STATE_COLOR[state]}.main`,
                  opacity: state === 'ok' ? 0.75 : 1,
                }}
              />
            </Tooltip>
          )
        })}
      </Stack>
    </ButtonBase>
  )
}

function Legend() {
  return (
    <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: 'wrap', mt: 1.5 }}>
      {Object.entries(STATE_LABEL).map(([state, label]) => (
        <Stack key={state} direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
          <Box sx={{ width: 14, height: 8, borderRadius: 0.75, bgcolor: `${STATE_COLOR[state]}.main` }} />
          <Typography variant="caption" color="text.secondary">{label}</Typography>
        </Stack>
      ))}
    </Stack>
  )
}

function Runway({ result, onPickDay }) {
  const days = runwayDays(result)
  const total = days.reduce((sum, day) => sum + day.events.length, 0)
  const open = days.reduce((sum, day) => sum + day.review + day.missing, 0)
  return (
    <Box component="section" aria-labelledby="runway-title">
      <Stack direction="row" sx={{ alignItems: 'baseline', justifyContent: 'space-between', mb: 1, gap: 2, flexWrap: 'wrap' }}>
        <Typography id="runway-title" variant="h6" component="h2" sx={{ fontWeight: 800 }}>
          The next 21 days of installations
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
          {total} DM, HW and WS events, {open ? `${open} need a look` : 'all on track'}
        </Typography>
      </Stack>
      <Box sx={{ overflowX: 'auto', pb: 0.5 }}>
        <Stack direction="row" spacing={0.25} sx={{ minWidth: 720 }}>
          {days.map((day) => (
            <RunwayDay key={day.day} day={day} isToday={day.day === result.today} onPick={onPickDay} />
          ))}
        </Stack>
      </Box>
      <Legend />
    </Box>
  )
}

const TONE_COLOR = { error: 'error', warning: 'warning', info: 'info' }

function AttentionList({ items, onGo }) {
  if (!items.length) {
    return (
      <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center', py: 2 }}>
        <CheckCircleRoundedIcon color="success" />
        <Typography variant="body1" sx={{ fontWeight: 600 }}>
          Nothing needs attention: every PO of the next 21 days is on track.
        </Typography>
      </Stack>
    )
  }
  return (
    <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, border: 1, borderColor: 'divider', borderRadius: 1.5, overflow: 'hidden' }}>
      {items.map((item, index) => (
        <Box component="li" key={item.key} sx={{ borderTop: index ? 1 : 0, borderColor: 'divider' }}>
          <ButtonBase
            onClick={() => onGo(item)}
            sx={(theme) => ({
              width: '100%',
              justifyContent: 'flex-start',
              textAlign: 'left',
              px: 2,
              py: 1.5,
              gap: 1.5,
              boxShadow: `inset 3px 0 0 ${theme.palette[TONE_COLOR[item.tone]].main}`,
              '&:hover': { bgcolor: 'action.hover' },
              '&.Mui-focusVisible': { bgcolor: 'action.focus' },
            })}
          >
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="body1" sx={{ fontWeight: 700 }}>{item.label}</Typography>
              <Typography variant="body2" color="text.secondary">{item.hint}</Typography>
            </Box>
            <ChevronRightRoundedIcon color="action" />
          </ButtonBase>
        </Box>
      ))}
    </Box>
  )
}

export default function PurchasingToday({ result, onPickDay, onGo }) {
  const items = attentionItems(result)
  return (
    <Stack spacing={4}>
      <Runway result={result} onPickDay={onPickDay} />
      <Box component="section" aria-labelledby="attention-title">
        <Typography id="attention-title" variant="h6" component="h2" sx={{ fontWeight: 800, mb: 1 }}>
          What needs attention
        </Typography>
        <AttentionList items={items} onGo={onGo} />
      </Box>
    </Stack>
  )
}
