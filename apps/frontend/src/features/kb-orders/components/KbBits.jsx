import { Box, ButtonBase, Chip, Link, Tooltip } from '@mui/material'

import { focusRingSx } from '../../../components/common/CatalogPage/catalogStyles.js'
import { formatMoney, formatSignedMoney } from '../../../utils/format.js'
import { drawState } from '../services/kbLotStory.js'

// Small pieces the views of KB Orders share.

export function StatusChip({ meta }) {
  if (!meta) return null
  return (
    <Tooltip title={meta.help}>
      <Chip size="small" variant="outlined" color={meta.color} label={meta.label} sx={{ fontWeight: 600 }} />
    </Tooltip>
  )
}

export function Difference({ value }) {
  if (value === null || value === undefined) return '—'
  // KB Home rounds each order to the dollar, so a dollar or less per Draw is nothing.
  const matters = Math.abs(value) > 1
  return (
    <Box component="span" sx={{ color: matters ? 'error.main' : 'text.secondary', fontWeight: matters ? 700 : 400 }}>
      {matters ? formatSignedMoney(value) : 'Same'}
    </Box>
  )
}

const TRACK = {
  SAME: { text: 'matches', sx: { bgcolor: 'success.main', color: 'success.contrastText', borderColor: 'success.main' } },
  DIFFERENT: { text: 'has another amount', sx: { bgcolor: 'error.main', color: 'error.contrastText', borderColor: 'error.main' } },
  UNKNOWN: { text: 'cannot be compared', sx: { bgcolor: 'action.selected', color: 'text.primary', borderColor: 'divider' } },
  NONE: { text: 'has no order yet', sx: { color: 'text.secondary', borderColor: 'divider', borderStyle: 'dashed' } },
}

/** The Draws of a Lot, each as wide as its part of the Plan price: full = ordered, dashed = no order yet. */
export function DrawTrack({ draws, width = { xs: 104, sm: 132 }, height = 18 }) {
  if (!draws?.length) return null
  const words = draws.map((draw) => {
    const state = drawState(draw)
    return `Draw ${draw.draw}, ${draw.percentage}%, ${TRACK[state].text}${state === 'DIFFERENT' ? `: KB Home ${formatMoney(draw.kb)}, Valtrim ${formatMoney(draw.expected)}` : ''}`
  })
  return (
    <Tooltip title={<Box component="span" sx={{ whiteSpace: 'pre-line' }}>{words.join('\n')}</Box>}>
      <Box role="img" aria-label={words.join('. ')} sx={{ display: 'flex', gap: '3px', width, maxWidth: '100%' }}>
        {draws.map((draw) => {
          const state = drawState(draw)
          return (
            <Box
              key={draw.draw} aria-hidden
              sx={{
                flex: `${Math.max(draw.percentage, 1)} 1 0`, minWidth: height + 4, height, borderRadius: 0.5, border: 1,
                display: 'grid', placeItems: 'center', fontSize: Math.min(12, height - 6), lineHeight: 1, fontWeight: 700, ...TRACK[state].sx,
              }}
            >
              {draw.draw}{state === 'DIFFERENT' ? '!' : ''}
            </Box>
          )
        })}
      </Box>
    </Tooltip>
  )
}

/** Filters of a list, apart from the tabs of the page. options: [{ value, label, count }] */
export function KbFilter({ value, onChange, options, label }) {
  return (
    <Box
      role="group" aria-label={label}
      sx={{ display: 'flex', gap: 0.5, overflowX: 'auto', p: 0.5, borderRadius: 1.5, bgcolor: 'action.hover', maxWidth: '100%', alignSelf: 'flex-start', flexShrink: { md: 0 } }}
    >
      {options.map((option) => {
        const active = option.value === value
        return (
          <ButtonBase
            key={option.value} aria-pressed={active} onClick={() => onChange(option.value)}
            sx={{
              ...focusRingSx, px: 1.25, py: 0.75, borderRadius: 1, gap: 0.75, flexShrink: 0, typography: 'body2', fontWeight: 600, whiteSpace: 'nowrap',
              color: active ? 'text.primary' : 'text.secondary', bgcolor: active ? 'background.paper' : 'transparent',
              boxShadow: active ? 1 : 0, '&:hover': { color: 'text.primary' },
            }}
          >
            {option.label}
            <Box component="span" sx={{ fontVariantNumeric: 'tabular-nums', fontWeight: 500, color: active && option.count > 0 ? 'primary.main' : 'text.secondary' }}>
              {option.count}
            </Box>
          </ButtonBase>
        )
      })}
    </Box>
  )
}

/** "Lot 24, Sample Oaks", or only the Lot where its Job is already said. The way into a Lot from a row: the way in for the keyboard, as the click on the row is only for the mouse. */
export function OpenLot({ lot, community, onClick }) {
  return (
    <Link
      component="button" type="button" underline="hover" color="text.primary" variant="body2"
      onClick={(event) => { event.stopPropagation(); onClick() }} sx={{ ...focusRingSx, fontWeight: 700, textAlign: 'left', whiteSpace: { lg: 'nowrap' } }}
    >
      <Box component="span" sx={{ whiteSpace: 'nowrap' }}>{lot ? `Lot ${lot}` : 'No Lot'}</Box>{community && `, ${community}`}
    </Link>
  )
}
