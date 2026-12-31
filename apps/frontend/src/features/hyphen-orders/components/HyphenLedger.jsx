import { Box, Link, Stack, Tooltip, Typography } from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import CheckRoundedIcon from '@mui/icons-material/CheckRounded'
import EastRoundedIcon from '@mui/icons-material/EastRounded'
import RemoveRoundedIcon from '@mui/icons-material/RemoveRounded'

import { focusRingSx } from '../../../components/common/CatalogPage'
import { formatMoney } from '../../../utils/format.js'
import { SIGN, describeChangeOf } from '../services/hyphenActivity.js'
import { dayRange } from '../services/hyphenToDo.js'

// How the page writes down what a builder did: one line per thing, with its sign in the margin. A plus came in, a
// minus went out, an arrow changed. The sign is never only a color.

const MARKS = {
  [SIGN.ADDED]: { icon: AddRoundedIcon, color: 'success', label: 'Added by the builder' },
  [SIGN.CANCELLED]: { icon: RemoveRoundedIcon, color: 'error', label: 'Cancelled by the builder' },
  [SIGN.CHANGED]: { icon: EastRoundedIcon, color: 'warning', label: 'Changed by the builder' },
  [SIGN.KEPT]: { icon: CheckRoundedIcon, color: null, label: 'Still on the order' },
}

export function SignMark({ sign }) {
  const mark = MARKS[sign]
  if (!mark) return <Box aria-hidden sx={{ width: 22 }} />
  const Icon = mark.icon
  return (
    <Tooltip title={mark.label}>
      <Box
        component="span" role="img" aria-label={mark.label}
        sx={(theme) => ({
          width: 22, height: 22, display: 'grid', placeItems: 'center', borderRadius: 0.5, flexShrink: 0,
          color: mark.color ? `${mark.color}.main` : 'text.secondary',
          ...(mark.color && { backgroundColor: `color-mix(in srgb, ${(theme.vars ?? theme).palette[mark.color].main} 13%, transparent)` }),
        })}
      >
        <Icon sx={{ fontSize: 17 }} aria-hidden />
      </Box>
    </Tooltip>
  )
}

export function StateText({ state }) {
  if (!state?.text) return null
  const loud = state.tone === 'warning' || state.tone === 'error'
  return (
    <Typography variant="body2" component="span" color={loud ? state.tone : 'textSecondary'} sx={{ fontWeight: loud ? 600 : 400 }}>
      {state.text}
    </Typography>
  )
}

// What Valtrim has goes at the side when there is room for it in the list itself, whatever the screen is.
const WIDE = '@container ledger (min-width: 640px)'

const ROW = {
  display: 'grid', columnGap: 1.25, alignItems: 'baseline',
  gridTemplateColumns: '22px minmax(0, 1fr) auto',
  [WIDE]: { gridTemplateColumns: '22px minmax(0, 1fr) 92px 210px' },
}
const moneySx = { textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }
const stateSx = { gridColumn: '2 / -1', [WIDE]: { gridColumn: 'auto' } }
const headStateSx = { gridColumn: '1 / -1', [WIDE]: { gridColumn: 'auto' } }

function ItemRow({ item }) {
  const gone = item.sign === SIGN.CANCELLED
  const extra = [
    item.quantity !== 1 && `${item.quantity} units`, item.locations.length > 0 && [...new Set(item.locations)].join(', '), describeChangeOf(item),
  ].filter(Boolean).join('; ')
  return (
    <Box component="li" sx={{ ...ROW, py: 0.375 }}>
      <Box sx={{ alignSelf: 'start' }}><SignMark sign={item.sign} /></Box>
      <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
        <Typography variant="body2" component="span" color={gone ? 'textSecondary' : 'textPrimary'} sx={{ textDecoration: gone ? 'line-through' : 'none' }}>
          {item.option && <Box component="span" sx={{ fontWeight: 600 }}>{item.option.code} </Box>}{item.name}
        </Typography>
        {extra && <Typography variant="body2" component="span" color="textSecondary"> ({extra})</Typography>}
      </Box>
      <Typography variant="body2" color="textSecondary" sx={moneySx}>{formatMoney(gone && item.total !== 0 ? -item.total : item.total)}</Typography>
      <Box sx={stateSx}><StateText state={item.state} /></Box>
    </Box>
  )
}

/** One thing the builder did, with what it brought. Its name opens the order, for who can open it. */
export function EventBlock({ event, onOpenOrder }) {
  const when = event.dates && dayRange(event.dates.start, event.dates.end)
  return (
    <Box sx={{ py: 0.75 }}>
      <Box sx={ROW}>
        <Box sx={{ gridColumn: '1 / 3', minWidth: 0 }}>
          {onOpenOrder ? (
            <Link
              component="button" type="button" underline="hover" color="textPrimary" variant="body2" onClick={() => onOpenOrder(event.orderId)}
              sx={{ ...focusRingSx, fontWeight: 700, textAlign: 'left', verticalAlign: 'baseline' }}
            >
              {event.verb}{event.task && `: ${event.task}`}
            </Link>
          ) : <Typography variant="body2" component="span" sx={{ fontWeight: 700 }}>{event.verb}{event.task && `: ${event.task}`}</Typography>}
          {' '}
          <Typography variant="body2" component="span" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>
            {[event.poNumber && `PO\u00a0${event.poNumber}`, when && `for ${when}`].filter(Boolean).join(', ')}
          </Typography>
        </Box>
        <Typography variant="body2" color={(event.total ?? 0) < 0 ? 'error' : 'textPrimary'} sx={{ ...moneySx, fontWeight: 600 }}>
          {event.total === null ? '' : formatMoney(event.total)}
        </Typography>
        <Box sx={headStateSx}><StateText state={event.state} /></Box>
      </Box>
      {event.detail && <Typography variant="body2" sx={{ maxWidth: '75ch', overflowWrap: 'anywhere' }}>{event.detail}</Typography>}
      {event.items.length > 0 && (
        <Stack component="ul" sx={{ listStyle: 'none', m: 0, mt: 0.5, p: 0 }}>
          {event.items.map((item) => <ItemRow key={`${item.sign}|${item.key}`} item={item} />)}
        </Stack>
      )}
    </Box>
  )
}
