import { Link as RouterLink } from 'react-router-dom'
import { Box, Checkbox, Link, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography } from '@mui/material'

import { focusRingSx } from '../../../components/common/CatalogPage'
import { visuallyHiddenSx } from '../../../components/common/CatalogPage/catalogStyles.js'
import { formatMoney } from '../../../utils/format.js'
import { choiceOf, isReady, lotsInSheet } from '../services/hyphenApprovals.js'
import { SheetMark, StateChip } from './HyphenBits.jsx'
import { JobPicker, LotPicker } from './HyphenPlacePicker.jsx'
import { listTableSx } from './hyphenListStyles.js'

const list = (keys) => `Lot${keys.length === 1 ? '' : 's'} ${keys.join(', ')}`
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`

/** What tying a community to a Job does, once it is chosen. */
function JobAnswer({ item, job }) {
  const { inSheet, missing } = lotsInSheet(job, item.lots)
  return (
    <>
      {inSheet.length > 0 && <SheetMark sheet={{ in: true, label: `${list(inSheet)}: in the Sequence Sheet of Job ${job.code}. Their addresses are saved.` }} />}
      {missing.length > 0 && <SheetMark sheet={{ in: false, label: `${list(missing)}: not in the Sequence Sheet. You add ${missing.length === 1 ? 'it' : 'them'} next, here.` }} />}
    </>
  )
}

/** A community without a Job: it is chosen once, above its orders. */
function JobChoice({ item, choice, jobs, busy, onChoose }) {
  const job = jobs.find((candidate) => candidate.id === choice.jobId)
  return (
    <Box sx={{ px: 2, py: 1.5, borderTop: 1, borderColor: 'divider' }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ alignItems: { sm: 'center' }, mb: job ? 1 : 0 }}>
        <Typography variant="body2" color="warning" sx={{ fontWeight: 600 }}>{job ? `Approve ties these orders to Job ${job.code}` : 'It has no Job in Valtrim. Choose its Job'}</Typography>
        <Box sx={{ width: { xs: '100%', sm: 300 } }}><JobPicker jobs={jobs} builderId={item.save.builderId} jobId={choice.jobId} disabled={busy} onChange={onChoose} /></Box>
        <Link component={RouterLink} to={item.link.to} variant="body2" sx={focusRingSx}>{item.link.label}</Link>
      </Stack>
      {job && <JobAnswer item={item} job={job} />}
    </Box>
  )
}

/** What Valtrim has of the order, and what approving does when it is more than marking it as seen. */
function InValtrim({ item, row, choice, jobs, busy, onChoose, onSkip }) {
  return (
    <>
      {row.sheet && <SheetMark sheet={row.sheet} />}
      {row.address?.in === false && <SheetMark sheet={row.address} />}
      {item.needs === 'lot' ? <LotPicker jobs={jobs} address={item.save.address} builderId={item.save.builderId} choice={choice} disabled={busy} onChange={onChoose} /> : !item.onlySeen && (
        <>
          {item.changed && <Typography variant="body2">{item.name}</Typography>}
          <Typography variant="body2" color={item.tone === 'default' ? 'textSecondary' : item.tone} sx={{ fontWeight: item.tone === 'default' ? 400 : 600 }}>{item.effect}</Typography>
        </>
      )}
      {item.link && <Link component={RouterLink} to={item.link.to} variant="body2" sx={{ ...focusRingSx, display: 'block', width: 'fit-content' }}>{item.link.label}</Link>}
      {item.skip && (
        <Link component="button" type="button" variant="body2" color="textSecondary" disabled={busy} onClick={() => onSkip([item])} sx={{ ...focusRingSx, display: 'block', mt: 0.25 }}>{item.skip}</Link>
      )}
    </>
  )
}

/**
 * The orders of one community (or of the houses with only an address), one row each: PO, Lot, Plan, address, what the
 * builder did and how much. A community without a Job is approved whole, so its rows have no tick of their own.
 */
export default function HyphenOrderTable({ group, isTicked, choices, jobs, busy, onTick, onChoose, onSkip, onOpenHouse }) {
  const entries = group.rows.flatMap((row) => row.items.flatMap((item) => item.lines.map((line, index) => ({ row, item, line, first: index === 0, span: item.lines.length }))))
  const community = entries.find(({ item }) => item.needs === 'job')?.item ?? null
  const named = entries.some(({ line }) => line.lot)
  const items = group.rows.flatMap((row) => row.items).filter((item) => item.tick !== null && isReady(item, choices))
  const ticked = items.filter(isTicked).length
  // The tick of the Job takes what is clear; what asks for a decision is ticked one by one.
  const clear = items.filter((item) => item.clear)
  const all = clear.length > 0 ? clear : items
  const known = entries.every(({ line }) => line.total !== null)
  const total = entries.reduce((sum, { line }) => sum + (line.total ?? 0), 0)

  return (
    <Paper variant="outlined" component="section" aria-label={`${group.title} ${group.place ?? ''}`} sx={{ borderRadius: 1, overflow: 'hidden' }}>
      <Stack direction="row" spacing={1} useFlexGap sx={{ px: 2, py: 1, alignItems: 'center', flexWrap: 'wrap' }}>
        {items.length > 0 && (
          <Checkbox
            size="small" checked={ticked === items.length} indeterminate={ticked > 0 && ticked < items.length} disabled={busy}
            onChange={() => (all.every(isTicked) ? onTick(items, false) : onTick(all, true))} slotProps={{ input: { 'aria-label': `Approve all of ${group.title}` } }} sx={{ p: 0, width: 24 }}
          />
        )}
        <Typography component="h2" variant="body1" sx={{ fontWeight: 700 }}>{group.title}</Typography>
        <Typography variant="body2" color="textSecondary">{group.place}</Typography>
        <Typography variant="body2" sx={{ ml: 'auto', fontVariantNumeric: 'tabular-nums' }}>{[plural(entries.length, 'order'), known && formatMoney(total)].filter(Boolean).join(', ')}</Typography>
      </Stack>
      {community && <JobChoice item={community} choice={choiceOf(community, choices)} jobs={jobs} busy={busy} onChoose={(choice) => onChoose(community, choice)} />}
      <TableContainer sx={{ borderTop: 1, borderColor: 'divider' }}>
        <Table size="small" aria-label={`Orders of ${group.title}`} sx={{ ...listTableSx, tableLayout: 'fixed', minWidth: community ? 780 : 1040, '& .MuiTableBody-root .MuiTableCell-root': { ...listTableSx['& .MuiTableBody-root .MuiTableCell-root'], verticalAlign: 'top' } }}>
          <TableHead>
            <TableRow>
              {!community && <TableCell sx={{ width: 56 }}><Box component="span" sx={visuallyHiddenSx}>Approve</Box></TableCell>}
              <TableCell sx={{ width: community ? 230 : 200 }}>PO</TableCell>
              {named && <TableCell sx={{ width: 96 }}>Lot</TableCell>}
              {named && <TableCell sx={{ width: community ? 160 : 130 }}>Plan</TableCell>}
              <TableCell sx={{ width: community ? 'auto' : 200 }}>Address</TableCell>
              <TableCell sx={{ width: 150 }}>Status</TableCell>
              <TableCell align="right" sx={{ width: 120 }}>Total</TableCell>
              {!community && <TableCell>In Valtrim</TableCell>}
            </TableRow>
          </TableHead>
          <TableBody>
            {entries.map(({ row, item, line, first, span }) => {
              const open = (label) => (
                <Link component="button" type="button" underline="hover" variant="body2" onClick={() => onOpenHouse(line.house)} sx={{ ...focusRingSx, fontWeight: 700, textAlign: 'left' }}>{label}</Link>
              )
              return (
                <TableRow key={line.orderId}>
                  {!community && first && (
                    <TableCell rowSpan={span}>
                      {item.tick !== null && (
                        <Checkbox
                          size="small" checked={isTicked(item)} disabled={busy || !isReady(item, choices)} onChange={() => onTick([item], !isTicked(item))}
                          slotProps={{ input: { 'aria-label': `Approve ${line.lot ? `Lot ${line.lot}` : line.street}, PO ${line.poNumber || line.orderId}` } }} sx={{ p: 0, width: 24, height: 22 }}
                        />
                      )}
                    </TableCell>
                  )}
                  <TableCell sx={{ overflowWrap: 'anywhere' }}>
                    <Typography variant="body2">{line.poNumber || `Order ${line.orderId}`}</Typography>
                    {line.task && <Typography variant="body2" color="textSecondary">{line.task}</Typography>}
                  </TableCell>
                  {named && <TableCell sx={{ overflowWrap: 'anywhere' }}>{line.lot ? open(line.lot) : '—'}</TableCell>}
                  {named && <TableCell>{line.plan.replace('Elev. ', 'Elev.\u00a0') || '—'}</TableCell>}
                  <TableCell>
                    {!line.street ? '—' : line.lot ? line.street : open(line.street)}
                    {!line.lot && line.city && <Typography variant="body2" color="textSecondary">{line.city}</Typography>}
                  </TableCell>
                  <TableCell>
                    <StateChip state={line.state} />
                    {line.when && <Typography variant="body2" color="textSecondary">{line.when}</Typography>}
                    {line.late > 0 && <Typography variant="body2" color="warning" sx={{ fontWeight: 600 }}>{plural(line.late, 'day')} past its date</Typography>}
                    {line.onlyReceipt && <Typography variant="body2" color="textSecondary">Receipt only</Typography>}
                  </TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap', color: (line.total ?? 0) < 0 ? 'error.main' : undefined }}>{line.total === null ? '—' : formatMoney(line.total)}</TableCell>
                  {!community && first && (
                    <TableCell rowSpan={span}>
                      <InValtrim item={item} row={row} choice={choiceOf(item, choices)} jobs={jobs} busy={busy} onChoose={(choice) => onChoose(item, choice)} onSkip={onSkip} />
                    </TableCell>
                  )}
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </TableContainer>
    </Paper>
  )
}
