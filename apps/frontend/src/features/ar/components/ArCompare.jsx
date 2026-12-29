import { useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import { Box, Button, Collapse, IconButton, Link, Stack, TextField, Tooltip, Typography } from '@mui/material'
import CheckRoundedIcon from '@mui/icons-material/CheckRounded'
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'
import HelpOutlineRoundedIcon from '@mui/icons-material/HelpOutlineRounded'

import { formatDay, formatUsd } from '../../../utils/format.js'
import { plural } from '../../../utils/plural.js'
import { focusRingSx } from '../../../components/common/CatalogPage/catalogStyles.js'
import { jobDrawInvoicePath } from '../../jobs/utils/jobRoutes.js'
import { describeTarget, parseAmount } from '../services/arRecord.js'
import { ROUNDING, compareCheck, splitRows } from '../utils/arCompare.js'
import ArCheckLines from './ArCheckLines.jsx'

const WIDE = '@container (min-width: 520px)'
const columns = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 68px minmax(0, 1fr)', [WIDE]: { gridTemplateColumns: 'minmax(0, 1fr) 148px minmax(0, 1fr)' } }
// The side of the check keeps its own ground from top to bottom, so the eye never loses which one it is.
const checkSide = { bgcolor: 'action.hover', px: 1.25, [WIDE]: { px: 2 } }
const otherSide = { px: 1.25, [WIDE]: { px: 2 } }
const figure = { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }

const toneOf = (cents) => (Math.abs(cents) <= ROUNDING ? 'success' : cents < 0 ? 'error' : 'warning')
const inWords = (cents) => (cents === 0 ? 'Same amount' : `${formatUsd(Math.abs(cents) / 100)} ${cents < 0 ? 'less' : 'more'}`)

/** What is between the two amounts: the same, less or more. */
function Balance({ cents }) {
  const tone = cents === null ? null : toneOf(cents)
  return (
    <Box sx={{ position: 'relative', display: 'grid', placeItems: 'center', alignSelf: 'stretch', '&::before': { content: '""', position: 'absolute', insetInline: 0, top: '50%', borderTop: 1, borderColor: tone ? `${tone}.main` : 'divider', borderStyle: tone ? 'solid' : 'dashed' } }}>
      <Box sx={{ position: 'relative', bgcolor: 'background.paper', color: tone ? `${tone}.main` : 'text.secondary', border: 1, borderColor: tone ? `${tone}.main` : 'divider', borderRadius: 5, px: 0.75, py: 0.375, fontSize: 12, [WIDE]: { px: 1.25, fontSize: 13 }, fontWeight: 700, lineHeight: 1.35, textAlign: 'center', ...figure, whiteSpace: 'normal' }}>
        {cents === null ? 'Nothing to compare' : inWords(cents)}
      </Box>
    </Box>
  )
}

function Side({ label, amount, children }) {
  return (
    <Box sx={{ minWidth: 0, py: 2 }}>
      <Typography variant="body2" color="textSecondary" component="div">{label}</Typography>
      <Box sx={{ fontSize: 17, [WIDE]: { fontSize: 26 }, fontWeight: 700, lineHeight: 1.25, letterSpacing: '-0.01em', ...figure }}>{amount}</Box>
      <Typography variant="body2" color="textSecondary" component="div" sx={{ overflowWrap: 'anywhere' }}>{children}</Typography>
    </Box>
  )
}

function Item({ item, detail, missing }) {
  if (!item) return <Typography variant="body2" color="textDisabled" sx={{ py: 1 }}>{missing}</Typography>
  return (
    <Box sx={{ py: 1, minWidth: 0, [WIDE]: { display: 'flex', gap: 1.5, justifyContent: 'space-between', alignItems: 'baseline' } }}>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{item.label}</Typography>
        {detail && <Typography variant="caption" color="textSecondary" component="div">{detail}</Typography>}
      </Box>
      <Typography variant="body2" sx={{ ...figure, fontWeight: 600 }}>{formatUsd(item.cents / 100)}</Typography>
    </Box>
  )
}

function Row({ row }) {
  const near = row.diff !== null && Math.abs(row.diff) <= ROUNDING
  return (
    <Box role="row" sx={{ ...columns, borderTop: 1, borderColor: 'divider' }}>
      <Box role="cell" sx={checkSide}><Item item={row.left} missing="Not on the check" detail={row.left?.orders.length > 0 ? `PO ${row.left.orders.join(', ')}` : row.left?.lines > 1 ? `${row.left.lines} lines` : null} /></Box>
      <Box role="cell" sx={{ display: 'grid', placeItems: 'center', color: near ? 'text.secondary' : row.left && row.right ? `${toneOf(row.diff)}.main` : 'text.secondary', fontSize: 13, fontWeight: near ? 400 : 700, ...figure }}>
        {row.diff === 0 ? <CheckRoundedIcon fontSize="small" color="success" titleAccess="Same amount" /> : `${row.diff > 0 ? '+' : '−'}${formatUsd(Math.abs(row.diff) / 100)}`}
      </Box>
      <Box role="cell" sx={otherSide}><Item item={row.right} missing="Not on the invoice" /></Box>
    </Box>
  )
}

/** The houses of the check against the Lots of the invoice: what is different, then what is the same. */
function Houses({ group }) {
  const [open, setOpen] = useState(false)
  const { same, other } = splitRows(group.rows)
  const pairs = group.rows.filter((row) => row.left && row.right).length
  const alone = group.rows.length - pairs
  const text = [
    `${same.length} of ${plural(pairs, 'Lot')} ${same.length === 1 ? 'matches' : 'match'}`,
    alone > 0 && `${plural(alone, 'line')} ${alone === 1 ? 'is' : 'are'} only on one side`,
  ].filter(Boolean).join(', and ')
  return (
    <Box role="table" aria-label="The check and the invoice, line by line">
      <Box sx={{ borderTop: 1, borderColor: 'divider', px: { xs: 1.5, sm: 2 }, py: 1.25 }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>{text}.{group.diff === 0 && other.length > 0 ? ' In all, the differences cancel out.' : ''}</Typography>
        {group.byAmount > 0 && <Typography variant="caption" color="textSecondary" component="div">The check does not name {group.byAmount === pairs ? 'the Lots' : 'every Lot'}, so each house is next to the Lot with the closest amount.</Typography>}
      </Box>
      {other.map((row, index) => <Row key={`other-${index}`} row={row} />)}
      {same.length > 0 && (
        <>
          <Collapse in={open || other.length === 0 && same.length <= 4} unmountOnExit>{same.map((row, index) => <Row key={`same-${index}`} row={row} />)}</Collapse>
          {(other.length > 0 || same.length > 4) && <More open={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'} the {plural(same.length, 'Lot')} that {same.length === 1 ? 'matches' : 'match'}</More>}
        </>
      )}
    </Box>
  )
}

function ShowButton({ open, onClick, children }) {
  return <Button size="small" onClick={onClick} aria-expanded={open} endIcon={<ExpandMoreRoundedIcon sx={{ transform: open ? 'rotate(180deg)' : 'none' }} />}>{children}</Button>
}

function More({ open, onClick, children }) {
  return (
    <Box sx={{ borderTop: 1, borderColor: 'divider', px: 1, py: 0.5 }}>
      <ShowButton open={open} onClick={onClick}>{children}</ShowButton>
    </Box>
  )
}

/** One side by side: what the check says it pays, and the invoice or the Lots it was matched with. */
function Match({ ledger, group, all, editable, showAfter, check, inQuickbooks, onChange, onPick, onInQuickbooks }) {
  const [open, setOpen] = useState(false)
  const { lines, invoice, other } = group
  const [first] = lines
  const target = describeTarget(ledger, first)
  const none = first.kind === 'UNASSIGNED'
  const lots = [...new Set(lines.map((line) => ledger.lotById.get(line.lotId)?.number).filter(Boolean))]
  const parts = [...new Set(lines.map((line) => describeTarget(ledger, line).title.split(' · ').slice(1).join(' · ')).filter(Boolean))]
  const title = invoice || lots.length < 2 ? (lines.length > 1 && lots.length === 1 ? `Lot ${lots[0]} · ${parts.join(' + ')}` : target.title) : `${lots.length} Lots · ${parts.join(' + ')}`
  const path = invoice && jobDrawInvoicePath(ledger.jobById.get(invoice.jobId)?.builderId, invoice.jobId, invoice.phaseId ?? invoice.sources.find(({ part }) => part.phaseId)?.part.phaseId, invoice.id)
  const only = lines.length === 1 ? first : null
  const update = (amount) => onChange(all.map((line) => (line.key === only.key ? { ...line, amount } : line)))
  const takeOff = () => onChange(all.filter((line) => !lines.some((own) => own.key === line.key)))
  const { check: printed } = group
  const askPaid = group.paidAlready && editable && !inQuickbooks
  const compared = Boolean(invoice) && printed.items.length > 1
  const hasDetail = invoice ? !compared && group.rows.length > 0 : lines.length > 1
  const phase = first.kind === 'PHASE' ? ledger.phaseById.get(first.phaseId) : null
  const basis = other?.basis === 'LEFT' ? `Still owed${invoice ? ` of ${formatUsd(invoice.total / 100)}` : ''}` : invoice ? 'Invoice total' : group.paidAlready ? 'Price in Valtrim, already paid' : 'Price in Valtrim'

  return (
    <Box component="section" aria-label={title} sx={{ containerType: 'inline-size', border: 1, borderColor: none ? 'warning.main' : 'divider', borderRadius: 1, overflow: 'hidden', bgcolor: 'background.paper' }}>
      <Box sx={columns}>
        <Box sx={checkSide}>
          <Side label={check.checkNumber ? `Check #${check.checkNumber}` : 'On the check'} amount={formatUsd((printed.printedCents ?? printed.cents) / 100)}>
            {printed.lines > 1 ? `${printed.lines} lines printed` : first.printed ? `“${first.printed.replace(/\s*[.…_]{4,}\s*/g, ' ').trim()}”` : 'Typed by hand'}
          </Side>
        </Box>
        <Balance cents={group.diff} />
        <Box sx={otherSide}>
          <Side
            label={path
              ? <Link component={RouterLink} to={path} underline="hover" sx={{ fontWeight: 600, ...focusRingSx }}>{title}</Link>
              : <Box component="span" sx={{ fontWeight: 600, color: none ? 'warning.main' : 'text.primary' }}>{title}</Box>}
            amount={other ? formatUsd(other.cents / 100) : <Box component="span" sx={{ color: 'text.disabled' }}>—</Box>}
          >
            {other && <Box>{basis}{invoice?.invoiceDate ? ` · ${formatDay(invoice.invoiceDate)}` : ''}</Box>}
            <Box>{phase ? `Phase ${phase.code} still owes ${formatUsd(phase.left / 100)}` : target.detail}</Box>
            {lots.length > 1 && <Box>Lots {lots.join(', ')}</Box>}
          </Side>
        </Box>
      </Box>

      {(askPaid || (inQuickbooks && invoice)) && (
        <Stack direction="row" useFlexGap sx={{ gap: 1, borderTop: 1, borderColor: 'divider', px: { xs: 1.25, sm: 2 }, py: 1.25, alignItems: 'center', flexWrap: 'wrap' }}>
          {inQuickbooks ? <CheckRoundedIcon color="success" fontSize="small" /> : <HelpOutlineRoundedIcon color="warning" fontSize="small" />}
          <Typography variant="body2" sx={{ flex: '1 1 220px' }}>
            {inQuickbooks
              ? 'QuickBooks already has this payment. It counts only once.'
              : <><b>{invoice ? 'QuickBooks has this invoice as paid.' : 'This was already paid.'}</b> Is this check that payment?</>}
          </Typography>
          {askPaid && (
            <Stack direction="row" useFlexGap sx={{ gap: 1, flexWrap: 'wrap' }}>
              <Button size="small" variant="outlined" onClick={() => onInQuickbooks(true)}>Yes, same payment</Button>
              <Button size="small" onClick={() => onPick(only)}>No, choose another</Button>
            </Stack>
          )}
          {inQuickbooks && editable && <Button size="small" onClick={() => onInQuickbooks(false)}>Undo</Button>}
        </Stack>
      )}
      {!askPaid && !none && first.level === 'CHECK' && first.reason && !/than it owes$/.test(first.reason) && !(inQuickbooks && invoice) && (
        <Stack direction="row" spacing={1} sx={{ borderTop: 1, borderColor: 'divider', px: { xs: 1.5, sm: 2 }, py: 1.25, alignItems: 'flex-start' }}>
          <HelpOutlineRoundedIcon color="warning" fontSize="small" />
          <Typography variant="body2"><b>Check it.</b> {first.reason}.</Typography>
        </Stack>
      )}

      {compared && <Houses group={group} />}
      {hasDetail && (
        <Collapse in={open} unmountOnExit>
          {invoice
            ? group.rows.map((row) => (
              <Box key={row.right.key} sx={{ ...columns, borderTop: 1, borderColor: 'divider' }}><Box sx={checkSide} /><Box /><Box sx={otherSide}><Item item={row.right} /></Box></Box>
            ))
            : <Box sx={{ borderTop: 1, borderColor: 'divider', overflowX: 'auto' }}><ArCheckLines ledger={ledger} all={all} lines={lines} editable={editable} showAfter={showAfter} onChange={onChange} onPick={onPick} /></Box>}
        </Collapse>
      )}

      {(editable || hasDetail) && (
        <Stack direction="row" useFlexGap sx={{ gap: 1, borderTop: 1, borderColor: 'divider', px: { xs: 1, sm: 1.5 }, py: 0.75, alignItems: 'center', flexWrap: 'wrap' }}>
          {hasDetail && <ShowButton open={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'} {invoice ? 'what the invoice bills' : `the ${lines.length} amounts by Lot`}</ShowButton>}
          {printed.printedCents !== null && printed.printedCents !== printed.cents && <Typography variant="body2" sx={{ color: 'warning.main' }}>{formatUsd(printed.cents / 100)} has a place here</Typography>}
          <Box sx={{ flex: 1 }} />
          {editable && only && !none && (
            <>
              <Typography variant="body2" color="textSecondary">Pays</Typography>
              <TextField
                size="small" value={only.amount} onChange={(event) => update(event.target.value)} error={!parseAmount(only.amount)}
                slotProps={{ htmlInput: { 'aria-label': `Amount for ${title}`, inputMode: 'decimal', style: { textAlign: 'right', paddingBlock: 6 } } }} sx={{ width: 116 }}
              />
            </>
          )}
          {editable && only && !askPaid && <Button size="small" variant={none ? 'contained' : 'text'} onClick={() => onPick(only)}>{none ? 'Choose what it pays' : 'Change'}</Button>}
          {editable && <Tooltip title="Take it off this check"><IconButton size="small" aria-label={`Take off ${title}`} onClick={takeOff}><DeleteOutlineRoundedIcon fontSize="small" /></IconButton></Tooltip>}
        </Stack>
      )}
    </Box>
  )
}

/** Many printed lines that nobody could match: one short list, not a card for each. */
function Unplaced({ lines, all, builderId, editable, onChange, onPick }) {
  const [open, setOpen] = useState(false)
  const shown = open ? lines : lines.slice(0, 6)
  const cents = lines.reduce((sum, line) => sum + Math.round((parseAmount(line.amount) ?? 0) * 100), 0)
  return (
    <Box component="section" aria-label="Lines without a place" sx={{ border: 1, borderColor: 'warning.main', borderRadius: 1, overflow: 'hidden', bgcolor: 'background.paper' }}>
      <Box sx={{ px: 2, py: 1.5 }}>
        <Typography sx={{ fontWeight: 700 }}>{plural(lines.length, 'line')} without a place · {formatUsd(cents / 100)}</Typography>
        <Typography variant="body2" color="textSecondary">{builderId ? 'Nothing in Valtrim matches them. Choose what each one pays.' : 'Choose the Builder above, and its invoices and Lots are looked for again.'}</Typography>
      </Box>
      {shown.map((line) => (
        <Stack key={line.key} direction="row" spacing={1} sx={{ borderTop: 1, borderColor: 'divider', px: 2, py: 0.5, alignItems: 'center' }}>
          <Typography variant="body2" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{line.printed || 'Typed by hand'}</Typography>
          <Typography variant="body2" sx={{ ...figure, fontWeight: 600 }}>{formatUsd(parseAmount(line.amount) ?? 0)}</Typography>
          {editable && builderId && <Button size="small" onClick={() => onPick(line)}>Choose</Button>}
          {editable && <Tooltip title="Take it off this check"><IconButton size="small" aria-label={`Take off ${line.printed || 'this line'}`} onClick={() => onChange(all.filter((item) => item.key !== line.key))}><DeleteOutlineRoundedIcon fontSize="small" /></IconButton></Tooltip>}
        </Stack>
      ))}
      {lines.length > 6 && <More open={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : `Show all ${lines.length} lines`}</More>}
    </Box>
  )
}

/** Everything a check pays, each thing next to the invoice or the Lots it was matched with. */
export default function ArCompare({ ledger, check, form, lines, editable, showAfter, onChange, onPick, onInQuickbooks }) {
  const groups = compareCheck({
    ledger, reading: check.reading, settled: check.status !== 'DRAFT' || form.inQuickbooks,
    lines: lines.map((line) => ({ ...line, amount: parseAmount(line.amount) ?? 0 })),
  })
  const typed = new Map(lines.map((line) => [line.key, line]))
  const unplaced = lines.filter((line) => line.kind === 'UNASSIGNED')
  const asList = unplaced.length > 2
  return (
    <Stack spacing={2}>
      {groups.length === 0 && <Box sx={{ border: 1, borderStyle: 'dashed', borderColor: 'divider', borderRadius: 1, p: 3, textAlign: 'center' }}><Typography variant="body2" color="textSecondary">Nothing yet. Add what this check pays.</Typography></Box>}
      {groups.filter((group) => !asList || group.lines[0].kind !== 'UNASSIGNED').map((group) => (
        <Match
          key={group.key} ledger={ledger} group={{ ...group, lines: group.lines.map((line) => typed.get(line.key)) }} all={lines} editable={editable} showAfter={showAfter}
          check={form} inQuickbooks={form.inQuickbooks} onChange={onChange} onPick={onPick} onInQuickbooks={onInQuickbooks}
        />
      ))}
      {asList && <Unplaced lines={unplaced} all={lines} builderId={form.builderId} editable={editable} onChange={onChange} onPick={onPick} />}
      {editable && <Box><Button size="small" onClick={() => onPick(null)}>Add what it pays</Button></Box>}
    </Stack>
  )
}
