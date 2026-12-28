import { Fragment, memo, useCallback, useMemo, useState } from 'react'
import {
  Box,
  Checkbox,
  InputAdornment,
  MenuItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import { catalogTableSx, focusRingSx, visuallyHiddenSx } from '../../../components/common/CatalogPage/catalogStyles.js'
import { formatMoney, formatSignedMoney } from '../../../utils/format.js'
import { KbFilter } from '../../kb-orders/components/KbBits.jsx'
import {
  matchesView,
  planGroups,
  priceDifference,
  reviewEntries,
  rowChanges,
  shortSource,
  visibleRows,
} from '../utils/priceListReviewLines.js'

const LEVEL_COLORS = { error: 'error.main', warning: 'warning.main', info: 'text.secondary' }
// The price columns already say it.
const SHOWN_BY_PRICE = /^\$0 in the documents; the Job charges /

function money(value) {
  if (value === null || value === undefined || value === '') return '—'
  const number = Number(value)
  return Number.isFinite(number) ? formatMoney(number) : String(value)
}

/** The elevations of each Plan side by side. Pressing one leaves its price out, or puts it back. */
function PlanPicker({ rows, excluded, onToggle }) {
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
      {planGroups(rows).map((group) => (
        <Box
          key={group[0].plan}
          sx={{ display: 'inline-flex', border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden', maxWidth: '100%' }}
        >
          {group.map((row) => {
            const kept = !row.blocked && !excluded.has(row.index)
            return (
              <Box
                key={row.index}
                component="button"
                type="button"
                aria-pressed={kept}
                aria-label={`Plan ${row.plan}`}
                title={row.blocked ? 'This price has an error and cannot be applied' : kept ? `Leave Plan ${row.plan} out` : `Apply it to Plan ${row.plan} too`}
                disabled={row.blocked}
                onClick={() => onToggle([row], !kept)}
                sx={{
                  ...focusRingSx,
                  '&:focus-visible': { ...focusRingSx['&:focus-visible'], outlineOffset: -2 },
                  font: 'inherit', fontSize: 13, lineHeight: 1.2, fontWeight: kept ? 600 : 400,
                  px: 1, py: { xs: 1, md: 0.5 }, minWidth: 36, border: 0, cursor: 'pointer',
                  '& + button': { borderLeft: 1, borderColor: 'divider' },
                  bgcolor: kept ? 'primary.light' : 'transparent',
                  color: kept ? 'text.primary' : 'text.secondary',
                  textDecoration: kept ? 'none' : 'line-through',
                  '&:hover': { bgcolor: 'action.hover' },
                  '&:disabled': { cursor: 'not-allowed' },
                }}
              >
                {row.plan}
              </Box>
            )
          })}
        </Box>
      ))}
    </Box>
  )
}

function Notes({ row }) {
  const flags = row.flags.filter((flag) => !SHOWN_BY_PRICE.test(flag.message))
  if (flags.length === 0 && !row.check && !row.note && !row.rename) return null
  return (
    <Box sx={{ mt: 0.75, display: 'grid', gap: 0.25 }}>
      {flags.map((flag) => (
        <Typography key={flag.message} variant="caption" sx={{ color: LEVEL_COLORS[flag.level] ?? 'text.primary' }}>{flag.message}</Typography>
      ))}
      {row.check && <Typography variant="caption" color="textSecondary">Reader: {row.check}</Typography>}
      {row.rename && <Typography variant="caption" color="textSecondary">The Plan name is filled in</Typography>}
      {row.note && <Typography variant="caption" color="textSecondary">{row.note}</Typography>}
    </Box>
  )
}

function Difference({ row }) {
  if (row.action === 'new') return <Box component="span" sx={{ color: 'success.main', fontWeight: 700 }}>New</Box>
  if (row.action === 'same') return <Box component="span" sx={{ color: 'text.secondary' }}>Same</Box>
  const value = priceDifference(row)
  if (value === null) return '—'
  if (value === 0) return <Box component="span" sx={{ color: 'text.secondary' }}>Hardware</Box>
  return <Box component="span" sx={{ color: value > 0 ? 'success.main' : 'error.main', fontWeight: 600 }}>{formatSignedMoney(value)}</Box>
}

function HardwareLine({ value }) {
  if (value === null || value === undefined) return null
  return <Typography component="span" variant="caption" color="textSecondary" sx={{ display: 'block', whiteSpace: 'nowrap' }}>+ {money(value)} hardware</Typography>
}

/** On a phone each line is a small block, and its cells say what they are. */
const cellLabel = (label) => ({
  '&::before': { content: { xs: `"${label}"`, md: 'none' }, display: 'block', typography: 'caption', color: 'text.secondary', textDecoration: 'none' },
})

// `keptKey` says which of the entry's rows are applied: only the entries it changes for are drawn again.
const EntryLines = memo(function EntryLines({ entry, excluded, onToggle, files }) {
  const isPlan = entry.kind !== 'option'
  return entry.lines.map(({ key, rows }, at) => {
    const [row] = rows
    const open = rows.filter((own) => !own.blocked)
    const kept = open.filter((own) => !excluded.has(own.index)).length
    const changes = rowChanges(row)
    const last = at === entry.lines.length - 1
    const source = shortSource(rows, files)
    const name = isPlan ? `Plan ${row.plan}` : `OPT ${entry.option}`
    return (
      <TableRow
        key={key}
        sx={{
          display: { xs: 'grid', md: 'table-row' },
          gridTemplateColumns: { xs: 'auto 1fr 1fr 1fr' },
          borderBottom: '0 solid',
          borderBottomWidth: { xs: last ? '1px' : 0, md: 0 },
          borderColor: 'divider',
          py: { xs: 1, md: 0 },
          // One rule under each Option: its prices belong together.
          '& > td.MuiTableCell-root': {
            verticalAlign: 'top',
            borderBottom: '0 solid',
            borderBottomWidth: { xs: 0, md: last ? '1px' : 0 },
            borderColor: 'divider',
            pt: { xs: 0.5, md: at === 0 ? 1.25 : 0.25 },
            pb: { xs: 0.25, md: last ? 1.25 : 0.5 },
          },
          '& > td[data-dim]': { opacity: kept > 0 ? 1 : 0.55 },
        }}
      >
        <TableCell padding="checkbox" sx={{ gridRow: { xs: '1 / span 4' } }}>
          <Checkbox
            size="small"
            checked={kept > 0 && kept === open.length}
            indeterminate={kept > 0 && kept < open.length}
            disabled={open.length === 0}
            onChange={() => onToggle(open, kept < open.length)}
            sx={{ p: 0.5, my: -0.25 }}
            slotProps={{ input: { 'aria-label': `Apply ${name}, ${money(row.price)}` } }}
          />
        </TableCell>
        <TableCell data-dim sx={{ gridColumn: { xs: '2 / -1' }, minWidth: { md: 240 } }}>
          {at === 0 ? (
            <Fragment>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>
                {isPlan ? `${entry.kind === 'utility' ? '' : 'Plan '}${row.plan}` : entry.option}
              </Typography>
              <Typography variant="body2" color="textSecondary">
                {isPlan ? (entry.planName || (entry.kind === 'utility' ? 'Utility' : 'Base price')) : entry.description}
              </Typography>
            </Fragment>
          ) : (
            <Box component="span" sx={visuallyHiddenSx}>{entry.option}</Box>
          )}
        </TableCell>
        <TableCell sx={{ gridColumn: { xs: '2 / -1' }, width: { md: '30%' } }}>
          {!isPlan && <PlanPicker rows={rows} excluded={excluded} onToggle={onToggle} />}
          <Notes row={row} />
        </TableCell>
        <TableCell data-dim align="right" sx={{ ...cellLabel('In the Job'), textAlign: { xs: 'left', md: 'right' }, whiteSpace: 'nowrap', color: 'text.secondary' }}>
          <Box component="span" sx={{ textDecoration: row.action === 'price_change' && !row.currentNotApplicable && priceDifference(row) !== 0 ? 'line-through' : 'none' }}>
            {row.action === 'new' || row.action === null ? '—' : row.currentNotApplicable ? 'NA' : money(row.currentPrice)}
          </Box>
          {isPlan && row.action !== 'new' && <HardwareLine value={row.currentHardwarePrice} />}
        </TableCell>
        <TableCell
          data-dim
          align="right"
          sx={{ ...cellLabel('Documents'), textAlign: { xs: 'left', md: 'right' }, whiteSpace: 'nowrap', fontWeight: changes ? 700 : 400 }}
        >
          {money(row.price)}
          {isPlan && <HardwareLine value={row.hardwarePrice} />}
        </TableCell>
        <TableCell data-dim align="right" sx={{ ...cellLabel('Difference'), textAlign: { xs: 'left', md: 'right' }, whiteSpace: 'nowrap' }}>
          {kept === 0 ? <Box component="span" sx={{ color: 'text.secondary' }}>Left out</Box> : <Difference row={row} />}
        </TableCell>
        <TableCell sx={{ gridColumn: { xs: '2 / -1' }, maxWidth: { md: 180 }, minWidth: { md: 88 } }}>
          <Typography
            variant="caption"
            color="textSecondary"
            title={[...new Set(rows.map((own) => own.source))].join('\n')}
            sx={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {source}
          </Typography>
        </TableCell>
      </TableRow>
    )
  })
}, (before, after) => before.entry === after.entry && before.files === after.files && before.onToggle === after.onToggle && before.keptKey === after.keptKey)

const EMPTY = {
  changes: 'Nothing changes: the Job already has these prices.',
  same: 'No price is the same as in the Job.',
  review: 'The checks found nothing to review in these prices.',
  all: 'The read has no prices.',
}

/** The prices of a read next to the Job's. `compared`: the comparison is known. */
export default function PriceListRows({ rows, files, compared, excluded, setExcluded }) {
  const [chosen, setChosen] = useState(null)
  const [plan, setPlan] = useState('')
  const [search, setSearch] = useState('')

  const counts = useMemo(
    () => Object.fromEntries(['changes', 'same', 'review', 'all'].map((view) => [view, rows.filter((row) => matchesView(row, view)).length])),
    [rows],
  )
  // It opens on what the person decides: the changes, when there are any.
  const view = chosen ?? (compared && counts.changes > 0 ? 'changes' : 'all')
  const plans = useMemo(() => [...new Set(rows.map((row) => row.plan))], [rows])
  const shown = useMemo(() => visibleRows(rows, { view, plan, search }), [rows, view, plan, search])
  const entries = useMemo(() => reviewEntries(shown), [shown])

  const toggle = useCallback((own, keep) => setExcluded((current) => {
    const next = new Set(current)
    for (const row of own) {
      if (keep && !row.blocked) next.delete(row.index)
      else next.add(row.index)
    }
    return next
  }), [setExcluded])

  const open = shown.filter((row) => !row.blocked)
  const kept = open.filter((row) => !excluded.has(row.index)).length
  const optionCount = entries.filter((entry) => entry.kind === 'option').length
  const keptKey = (entry) => entry.lines.map((line) => line.rows.map((row) => (excluded.has(row.index) ? 0 : 1)).join('')).join()

  return (
    <Stack spacing={1.5} sx={{ minHeight: 0, flex: { md: 1 } }}>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} sx={{ alignItems: { md: 'center' }, flexShrink: 0 }}>
        <KbFilter
          label="Prices to show"
          value={view}
          onChange={setChosen}
          options={[
            ...(compared ? [
              { value: 'changes', label: 'Changes', count: counts.changes },
              { value: 'same', label: 'Same', count: counts.same },
            ] : []),
            { value: 'review', label: 'To review', count: counts.review },
            { value: 'all', label: 'All', count: counts.all },
          ]}
        />
        <Typography variant="body2" color="textSecondary" sx={{ flex: 1 }} aria-live="polite">
          {/* The Plans' own prices are not in any Option. */}
          {optionCount > 0 && optionCount === entries.length
            && `${shown.length} ${shown.length === 1 ? 'price' : 'prices'} in ${optionCount} ${optionCount === 1 ? 'Option' : 'Options'}`}
        </Typography>
        <Stack direction="row" spacing={1}>
          <TextField
            size="small"
            placeholder="OPT # or description"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            sx={{ width: { xs: '100%', md: 230 } }}
            slotProps={{
              input: { startAdornment: <InputAdornment position="start"><SearchRoundedIcon fontSize="small" /></InputAdornment> },
              htmlInput: { 'aria-label': 'Search OPT # or description' },
            }}
          />
          <TextField
            select
            size="small"
            value={plan}
            onChange={(event) => setPlan(event.target.value)}
            sx={{ minWidth: 120 }}
            slotProps={{ select: { displayEmpty: true, inputProps: { 'aria-label': 'Plan' } } }}
          >
            <MenuItem value="">All Plans</MenuItem>
            {plans.map((code) => <MenuItem key={code} value={code}>{code}</MenuItem>)}
          </TextField>
        </Stack>
      </Stack>

      {entries.length === 0 ? (
        <Typography variant="body2" color="textSecondary" sx={{ py: 4, textAlign: 'center' }}>
          {search || plan ? 'No price matches the search and the Plan.' : EMPTY[view]}
        </Typography>
      ) : (
        <TableContainer sx={{ flex: { md: 1 }, minHeight: { md: 160 }, border: 1, borderColor: 'divider', borderRadius: 1 }}>
          <Table
            size="small"
            stickyHeader
            sx={{
              ...catalogTableSx,
              display: { xs: 'block', md: 'table' },
              // The head stays over the rows, so it cannot be see-through.
              '& .MuiTableHead-root .MuiTableCell-head': {
                ...catalogTableSx['& .MuiTableHead-root .MuiTableCell-head'],
                bgcolor: 'background.default',
              },
            }}
          >
            <TableHead sx={{ display: { xs: 'none', md: 'table-header-group' } }}>
              <TableRow>
                <TableCell padding="checkbox">
                  <Checkbox
                    size="small"
                    checked={kept > 0 && kept === open.length}
                    indeterminate={kept > 0 && kept < open.length}
                    disabled={open.length === 0}
                    onChange={() => toggle(open, kept < open.length)}
                    slotProps={{ input: { 'aria-label': 'Apply every price shown' } }}
                  />
                </TableCell>
                <TableCell>Option</TableCell>
                <TableCell>Plans</TableCell>
                <TableCell align="right">In the Job</TableCell>
                <TableCell align="right">Documents</TableCell>
                <TableCell align="right">Difference</TableCell>
                <TableCell>Source</TableCell>
              </TableRow>
            </TableHead>
            <TableBody sx={{ display: { xs: 'block', md: 'table-row-group' } }}>
              {entries.map((entry) => (
                <EntryLines key={entry.key} entry={entry} excluded={excluded} keptKey={keptKey(entry)} onToggle={toggle} files={files} />
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </Stack>
  )
}
