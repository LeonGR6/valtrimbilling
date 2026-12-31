import { Link as RouterLink } from 'react-router-dom'
import { Box, Button, Checkbox, Link, Paper, Stack, Typography } from '@mui/material'

import { focusRingSx, visuallyHiddenSx } from '../../../components/common/CatalogPage'
import { HyphenIcon, KbIcon } from '../../../components/layout/Sidebar/brandIcons.jsx'
import { SIGN } from '../../hyphen-orders/services/hyphenActivity.js'
import { SignMark } from '../../hyphen-orders/components/HyphenLedger.jsx'
import { formatMoment, formatMoney, formatSignedMoney } from '../../../utils/format.js'
import { SOURCE, SOURCE_LABEL, TYPE } from '../services/optionReview.js'

// The list follows its own width, not the one of the screen: the menu can be open or closed.
const WIDE = '@container options (min-width: 820px)'
const FIGURES = 'minmax(84px, 100px) minmax(84px, 100px) minmax(84px, 100px)'
const LINE = {
  display: 'grid', columnGap: 1.25, rowGap: 0.25, alignItems: 'start', gridTemplateColumns: '24px 22px minmax(0, 1fr)',
  [WIDE]: { gridTemplateColumns: `24px 22px minmax(0, 1fr) ${FIGURES} minmax(190px, 230px)` },
}
const LOT = { display: 'grid', columnGap: 2, gridTemplateColumns: 'minmax(0, 1fr)', [WIDE]: { gridTemplateColumns: '150px minmax(0, 1fr)' } }
const figureSx = { [WIDE]: { textAlign: 'right' }, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }
const SIGN_OF = { [TYPE.NEW]: SIGN.ADDED, [TYPE.CANCELLED]: SIGN.CANCELLED, [TYPE.DIFFERENT]: SIGN.CHANGED, [TYPE.SAME]: SIGN.KEPT }

export function SourceMark({ source }) {
  const Icon = source === SOURCE.KB ? KbIcon : HyphenIcon
  return (
    <Stack direction="row" component="span" spacing={0.5} sx={{ alignItems: 'center', color: 'text.secondary', typography: 'body2', whiteSpace: 'nowrap' }}>
      <Icon sx={{ fontSize: 16 }} aria-hidden /><span>{SOURCE_LABEL[source]}</span>
    </Stack>
  )
}

/** One of the three amounts. On a narrow list each one says its name; on a wide one the head of the list does. */
function Figure({ label, children, color = 'textPrimary', strong = false }) {
  return (
    <Typography variant="body2" component="div" color={color} sx={{ ...figureSx, fontWeight: strong ? 700 : 400 }}>
      <Box component="span" sx={{ color: 'text.secondary', fontWeight: 400, mr: 0.5, [WIDE]: visuallyHiddenSx }}>{label}</Box>
      {children}
    </Typography>
  )
}

const amountOf = (side) => (side.amount === null ? 'No price' : formatMoney(side.amount))

function Row({ row, ticked, busy, onTick, onAskAgain }) {
  const gone = row.type === TYPE.CANCELLED
  const quiet = Boolean(row.seen) || row.tone === 'default'
  const label = `${row.code} ${row.name}, Lot ${row.lotNumber}`
  return (
    <Box component="li" sx={{ ...LINE, py: 0.75 }}>
      {row.seen ? <span /> : (
        <Checkbox size="small" checked={ticked} disabled={busy} onChange={onTick} slotProps={{ input: { 'aria-label': `Approve ${label}` } }} sx={{ p: 0, width: 24 }} />
      )}
      <SignMark sign={SIGN_OF[row.type]} />
      <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
        <Typography variant="body2" component="span" sx={{ fontWeight: 600 }}>{row.code}</Typography>{' '}
        <Typography variant="body2" component="span">{row.name}</Typography>
        {row.detail && <Typography variant="body2" color="textSecondary">{row.detail}</Typography>}
      </Box>
      <Box sx={{ gridColumn: '3 / -1', display: 'flex', flexWrap: 'wrap', columnGap: 2, [WIDE]: { display: 'contents' } }}>
        <Figure label="Builder">
          {row.builder ? amountOf(row.builder) : gone ? (
            <>
              <Box component="span" sx={{ color: 'error.main', fontWeight: 600 }}>Cancelled</Box>
              {row.was ? <Box component="span" sx={{ display: 'block', color: 'text.secondary', textDecoration: 'line-through' }}>{formatMoney(row.was)}</Box> : null}
            </>
          ) : 'Not there'}
        </Figure>
        <Figure label="Valtrim">
          {row.valtrim ? amountOf(row.valtrim) : 'Not there'}
          {row.valtrim?.code && <Box component="span" sx={{ display: 'block', color: 'text.secondary', whiteSpace: 'normal' }}>{row.valtrim.code}</Box>}
        </Figure>
        <Figure label="Difference" strong={row.delta !== 0} color={row.delta < 0 ? 'error' : row.delta > 0 ? 'success' : 'textSecondary'}>
          {formatSignedMoney(row.delta)}
        </Figure>
      </Box>
      <Box sx={{ gridColumn: '3 / -1', [WIDE]: { gridColumn: 'auto', pl: 1.5 } }}>
        <Typography variant="body2" color={quiet ? 'textSecondary' : row.tone} sx={{ fontWeight: quiet ? 400 : 600 }}>
          {row.seen ? (typeof row.seen === 'string' ? row.seen : `Left as it is ${formatMoment(row.seen.at)}${row.seen.by ? ` by ${row.seen.by}` : ''}`) : row.effect}
        </Typography>
        {row.link && <Link component={RouterLink} to={row.link.to} variant="body2" sx={{ ...focusRingSx, display: 'block', width: 'fit-content' }}>{row.link.label}</Link>}
        {row.seen && row.target && <Button size="small" disabled={busy} onClick={() => onAskAgain(row)} sx={{ ml: -0.75 }}>Put back on the list</Button>}
      </Box>
    </Box>
  )
}

function Lot({ lot, isTicked, busy, onTick, onLeave, onOpenHouse, onOpenPdf, onAskAgain }) {
  const linkSx = { ...focusRingSx, display: 'block', width: 'fit-content', textAlign: 'left' }
  const open = lot.rows.filter((row) => !row.seen)
  return (
    <Box sx={{ ...LOT, px: 2, py: 1, borderTop: 1, borderColor: 'divider' }}>
      <Box sx={{ py: 0.75 }}>
        <Typography variant="body1" component="h3" sx={{ fontWeight: 700, lineHeight: 1.35 }}>Lot {lot.lotNumber}</Typography>
        <Typography variant="body2" color="textSecondary">{[lot.phase && `Phase ${lot.phase}`, lot.plan && `Plan ${lot.plan}`].filter(Boolean).join(', ')}</Typography>
        {lot.house && <Link component="button" type="button" variant="body2" onClick={() => onOpenHouse(lot.house)} sx={linkSx}>See what was sent</Link>}
        {lot.orders.map((number) => (
          <Link key={number} component="button" type="button" variant="body2" onClick={() => onOpenPdf(number)} sx={linkSx}>Order {number}</Link>
        ))}
        {open.length > 0 && (
          <Link component="button" type="button" variant="body2" color="textSecondary" disabled={busy} onClick={() => onLeave(lot)} sx={linkSx}>Leave as it is</Link>
        )}
      </Box>
      <Stack component="ul" sx={{ listStyle: 'none', m: 0, p: 0, minWidth: 0 }}>
        {lot.rows.map((row) => <Row key={row.id} row={row} ticked={isTicked(row)} busy={busy} onTick={() => onTick([row], !isTicked(row))} onAskAgain={onAskAgain} />)}
      </Stack>
    </Box>
  )
}

/** What each column is. Only when they are columns. */
function Heads({ seen }) {
  return (
    <Box aria-hidden sx={{ display: 'none', [WIDE]: { ...LOT[WIDE], display: 'grid' }, columnGap: 2, px: 2, py: 0.75, borderTop: 1, borderColor: 'divider' }}>
      <span />
      <Box sx={{ ...LINE, typography: 'caption', color: 'text.secondary', fontWeight: 600 }}>
        <span /><span /><span>Option</span>
        {['Builder', 'Valtrim', 'Difference'].map((label) => <Box key={label} component="span" sx={{ textAlign: 'right' }}>{label}</Box>)}
        <Box component="span" sx={{ pl: 1.5 }}>{seen ? 'Decision' : 'If you approve'}</Box>
      </Box>
    </Box>
  )
}

/** The Options of one Job, Lot by Lot: both sides, and what approving each one does. */
export default function OptionJob({ job, isTicked, busy, onTick, ...lotProps }) {
  const open = job.rows.filter((row) => !row.seen)
  const ticked = open.filter(isTicked).length
  // The tick of the Job takes what is clear; what asks for a decision is ticked one by one.
  const clear = open.filter((row) => row.clear)
  return (
    <Paper variant="outlined" component="section" aria-label={`${job.community}, Job ${job.jobCode}`} sx={{ borderRadius: 1, overflow: 'hidden', containerType: 'inline-size', containerName: 'options' }}>
      <Stack direction="row" spacing={1.25} useFlexGap sx={{ px: 2, py: 1, alignItems: 'center', flexWrap: 'wrap', rowGap: 0.25, bgcolor: 'action.hover' }}>
        {clear.length > 0 && (
          <Checkbox
            size="small" checked={ticked === open.length} indeterminate={ticked > 0 && ticked < open.length} disabled={busy}
            onChange={() => (clear.every(isTicked) ? onTick(open, false) : onTick(clear, true))}
            slotProps={{ input: { 'aria-label': `Approve what is clear in ${job.community}` } }} sx={{ p: 0, width: 24 }}
          />
        )}
        <Typography component="h2" variant="body1" sx={{ fontWeight: 700 }}>{job.community}</Typography>
        <Typography variant="body2" color="textSecondary">{[`Job ${job.jobCode}`, job.builderName].filter(Boolean).join(', ')}</Typography>
        <Box sx={{ ml: 'auto' }}><SourceMark source={job.source} /></Box>
      </Stack>
      <Heads seen={job.rows.every((row) => row.seen)} />
      {job.lots.map((lot) => <Lot key={lot.key} lot={lot} isTicked={isTicked} busy={busy} onTick={onTick} {...lotProps} />)}
    </Paper>
  )
}
