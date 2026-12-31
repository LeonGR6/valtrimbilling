import { useMemo, useState } from 'react'
import { Link as RouterLink, useNavigate } from 'react-router-dom'
import {
  Box, Chip, InputAdornment, Link, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, ToggleButton,
  ToggleButtonGroup, Tooltip,
} from '@mui/material'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'

import { CatalogEmptyState, CatalogSkeletonRows } from '../../../components/common/CatalogPage'
import { catalogTableSx } from '../../../components/common/CatalogPage/catalogStyles.js'
import { formatDay, formatMoney } from '../../../utils/format.js'
import { checkState, checkTotals } from '../services/arRecord.js'
import { toDollars } from '../utils/arLedger.js'

const VIEWS = [{ value: 'DRAFT', label: 'To review' }, { value: 'APPLIED', label: 'Applied' }, { value: 'VOIDED', label: 'Voided' }, { value: 'ALL', label: 'All' }]

/** The jobs a check pays, by their code. */
function paysText(ledger, check) {
  const codes = [...new Set(check.lines.map((line) => ledger?.jobById.get(line.jobId)).filter(Boolean).map((job) => `${job.code} ${job.community}`))]
  return codes.length > 2 ? `${codes.slice(0, 2).join(', ')} +${codes.length - 2}` : codes.join(', ')
}

export default function ArChecks({ ledger, checks }) {
  const [picked, setPicked] = useState(null)
  const [search, setSearch] = useState('')
  const navigate = useNavigate()
  const count = (value) => (checks ?? []).filter((check) => value === 'ALL' || check.status === value).length
  // With nothing to review, what was received last.
  const view = picked ?? (checks && count('DRAFT') === 0 ? 'ALL' : 'DRAFT')
  const builders = useMemo(() => new Map((ledger?.jobs ?? []).map((job) => [job.builderId, job.builder])), [ledger])
  const text = search.trim().toLowerCase()
  const visible = (checks ?? []).filter((check) => (view === 'ALL' || check.status === view)
    && (!text || [check.checkNumber, check.payer, builders.get(check.builderId), check.amount, paysText(ledger, check)].join(' ').toLowerCase().includes(text)))

  return (
    <>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} sx={{ mb: 2, justifyContent: 'space-between' }}>
        <ToggleButtonGroup exclusive size="small" value={view} onChange={(event, value) => value && setPicked(value)} aria-label="Checks to show">
          {VIEWS.map(({ value, label }) => <ToggleButton key={value} value={value} sx={{ px: 1.5, textTransform: 'none', whiteSpace: 'nowrap' }}>{label} ({count(value)})</ToggleButton>)}
        </ToggleButtonGroup>
        <TextField
          size="small" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Check number, Builder, Job, amount…" sx={{ width: { md: 340 } }}
          slotProps={{ htmlInput: { 'aria-label': 'Search checks' }, input: { startAdornment: <InputAdornment position="start"><SearchRoundedIcon fontSize="small" /></InputAdornment> } }}
        />
      </Stack>
      <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
        <Table size="small" sx={catalogTableSx}>
          <TableHead>
            <TableRow>
              <TableCell>Check</TableCell><TableCell>Builder</TableCell><TableCell>Received</TableCell>
              <TableCell>Pays</TableCell><TableCell align="right">Amount</TableCell><TableCell align="right">No place</TableCell><TableCell>Status</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {checks === null && <CatalogSkeletonRows columns={7} />}
            {checks !== null && visible.length === 0 && (
              <TableRow><TableCell colSpan={7}><CatalogEmptyState title={checks.length === 0 ? 'No checks yet' : 'Nothing matches'} description={checks.length === 0 ? 'Press Receive check to upload the first one.' : 'Try another search or filter.'} /></TableCell></TableRow>
            )}
            {visible.map((check) => {
              const state = checkState(check)
              const rest = check.lines.length > 0 && check.amount !== null ? checkTotals(check.amount, check.lines).rest : null
              return (
                <TableRow key={check.id} hover sx={{ cursor: 'pointer' }} onClick={() => navigate(`/ar/checks/${check.id}`)}>
                  <TableCell><Link component={RouterLink} to={`/ar/checks/${check.id}`} onClick={(event) => event.stopPropagation()} underline="hover" sx={{ fontWeight: 600 }}>{check.checkNumber ? `#${check.checkNumber}` : 'No number'}</Link></TableCell>
                  <TableCell>{builders.get(check.builderId) ?? (check.payer || '—')}</TableCell>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{formatDay(check.receivedOn, { empty: '—' })}</TableCell>
                  <TableCell>{paysText(ledger, check) || '—'}</TableCell>
                  <TableCell align="right">{formatMoney(check.amount)}</TableCell>
                  <TableCell align="right">{rest ? <Box component="span" sx={{ color: 'warning.dark', fontWeight: 700 }}>{formatMoney(toDollars(rest))}</Box> : '—'}</TableCell>
                  <TableCell>
                    <Tooltip title={check.readError && state.value === 'FAILED' ? check.readError : check.voidReason ?? ''}><Chip size="small" label={state.label} color={state.color} /></Tooltip>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </TableContainer>
    </>
  )
}
