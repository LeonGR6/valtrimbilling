import { useMemo, useState } from 'react'
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Autocomplete, Box, Button, FormControlLabel, LinearProgress, Link, MenuItem, Stack,
  Switch, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography,
} from '@mui/material'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'

import { CatalogEmptyState, CatalogSkeletonRows } from '../../../components/common/CatalogPage'
import { catalogTableSx, focusRingSx } from '../../../components/common/CatalogPage/catalogStyles.js'
import { addMoney, moneyState } from '../utils/arLedger.js'
import { builderOptions } from '../utils/arMatch.js'
import { Difference, Figure, Money, StateChip } from './ArBits.jsx'
import ArJobOrders from './ArJobOrders.jsx'

const COLUMNS = ['Worth', 'Received', 'Short', 'Invoiced, not paid', 'Not invoiced', 'Still missing']
const medium = { display: { xs: 'none', md: 'table-cell' } }

function MoneyCells({ row }) {
  return (
    <>
      <TableCell align="right" sx={medium}><Money cents={row.expected} /></TableCell>
      <TableCell align="right"><Money cents={row.received} color="success.dark" /></TableCell>
      <TableCell align="right"><Difference cents={row.difference} /></TableCell>
      <TableCell align="right" sx={medium}><Money cents={row.open} /></TableCell>
      <TableCell align="right" sx={medium}><Money cents={row.toBill} /></TableCell>
      <TableCell align="right"><Money cents={row.left} strong /></TableCell>
    </>
  )
}

function MoneyHead({ first, last }) {
  return (
    <TableHead>
      <TableRow>
        <TableCell>{first}</TableCell>
        {COLUMNS.map((label) => <TableCell key={label} align="right" sx={['Received', 'Short', 'Still missing'].includes(label) ? undefined : medium}>{label}</TableCell>)}
        {last && <TableCell sx={medium}>{last}</TableCell>}
      </TableRow>
    </TableHead>
  )
}

function Totals({ row }) {
  return (
    <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', columnGap: 4, rowGap: 1.5 }}>
      <Figure label="Worth"><Money cents={row.expected} /></Figure>
      <Figure label="Received"><Money cents={row.received} color="success.dark" /></Figure>
      <Figure label="Short"><Difference cents={row.difference} /></Figure>
      <Figure label="Invoiced, not paid"><Money cents={row.open} /></Figure>
      <Figure label="Not invoiced"><Money cents={row.toBill} /></Figure>
      <Figure label="Still missing"><Money cents={row.left} strong /></Figure>
    </Stack>
  )
}

function JobTable({ jobs, onOpen }) {
  return (
    <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
      <Table size="small" sx={catalogTableSx}>
        <MoneyHead first="Job" />
        <TableBody>
          {jobs === null && <CatalogSkeletonRows columns={7} />}
          {jobs?.length === 0 && <TableRow><TableCell colSpan={7}><CatalogEmptyState title="Nothing matches" description="Try another Builder, or show the paid ones too." /></TableCell></TableRow>}
          {jobs?.map((job) => (
            <TableRow key={job.id} hover sx={{ cursor: 'pointer' }} onClick={() => onOpen(job.id)}>
              <TableCell>
                <Link component="button" type="button" underline="hover" onClick={(event) => { event.stopPropagation(); onOpen(job.id) }} sx={{ fontWeight: 600, textAlign: 'left', ...focusRingSx }}>{job.code} {job.community}</Link>
                <Typography variant="body2" color="textSecondary">{job.builder}</Typography>
              </TableCell>
              <MoneyCells row={job} />
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  )
}

function PhaseSection({ phase, open, onToggle, hidePaid, canWork, onOpenLot, onRemove }) {
  const paid = phase.expected > 0 ? Math.min(100, Math.max(0, (phase.received / phase.expected) * 100)) : 0
  const lots = hidePaid ? phase.lots.filter((lot) => lot.left !== 0 || lot.difference !== 0) : phase.lots
  const loose = addMoney(phase.parts)
  return (
    <Accordion expanded={open} onChange={onToggle} disableGutters variant="outlined" slotProps={{ transition: { unmountOnExit: true } }}>
      <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0.5, sm: 2 }} sx={{ width: 1, pr: 2, alignItems: { sm: 'center' } }}>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography sx={{ fontWeight: 700 }}>Phase {phase.code}{phase.building ? `, Building ${phase.building}` : ''}</Typography>
            <Typography variant="body2" color="textSecondary">{phase.lots.length} {phase.lots.length === 1 ? 'Lot' : 'Lots'}</Typography>
          </Box>
          <Box sx={{ width: { xs: 1, sm: 160 } }}>
            <LinearProgress variant="determinate" value={paid} color="success" aria-label={`${Math.round(paid)}% received`} sx={{ height: 6, borderRadius: 3 }} />
            <Typography variant="caption" color="textSecondary">{Math.round(paid)}% received</Typography>
          </Box>
          <Typography variant="body2" sx={{ minWidth: { sm: 130 } }}>{phase.difference !== 0 && <>Short <Difference cents={phase.difference} /></>}</Typography>
          <Typography variant="body2" sx={{ minWidth: 190, textAlign: { sm: 'right' } }}>
            {phase.left === 0 ? 'Nothing missing' : <>Still missing <Money cents={phase.left} strong /></>}
          </Typography>
        </Stack>
      </AccordionSummary>
      <AccordionDetails sx={{ p: 0, borderTop: 1, borderColor: 'divider' }}>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ px: 2, py: 1.5, alignItems: { md: 'center' }, justifyContent: 'space-between' }}>
          <Totals row={phase} />
          {canWork && phase.difference !== 0 && <Button size="small" onClick={() => onRemove(phase)} sx={{ flexShrink: 0 }}>Remove the difference…</Button>}
        </Stack>
        <TableContainer>
          <Table size="small" sx={catalogTableSx}>
            <MoneyHead first="Lot" last="Status" />
            <TableBody>
              {lots.length === 0 && <TableRow><TableCell colSpan={8}><Typography variant="body2" color="textSecondary">Every Lot is paid.</Typography></TableCell></TableRow>}
              {lots.map((lot) => (
                <TableRow key={lot.id} hover sx={{ cursor: 'pointer' }} onClick={() => onOpenLot(lot.id)}>
                  <TableCell>
                    <Link component="button" type="button" underline="hover" onClick={(event) => { event.stopPropagation(); onOpenLot(lot.id) }} sx={{ fontWeight: 600, ...focusRingSx }}>Lot {lot.number}</Link>
                    {lot.plan && <Typography variant="body2" color="textSecondary">{lot.plan}</Typography>}
                  </TableCell>
                  <MoneyCells row={lot} />
                  <TableCell sx={medium}><StateChip state={lot.state} /></TableCell>
                </TableRow>
              ))}
              {phase.parts.length > 0 && (
                <TableRow>
                  <TableCell>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>On the Phase</Typography>
                    <Typography variant="body2" color="textSecondary">{phase.parts.map((part) => part.label).join(', ')}</Typography>
                  </TableCell>
                  <MoneyCells row={loose} />
                  <TableCell sx={medium}><StateChip state={moneyState(loose)} /></TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>
      </AccordionDetails>
    </Accordion>
  )
}

/** What every Lot and Phase is worth, what was received and what is still missing. */
export default function ArLedger({ ledger, jobId, canWork, onOpenJob, onOpenLot, onRemove, onChanged }) {
  const [builderId, setBuilderId] = useState('ALL')
  const [hidePaid, setHidePaid] = useState(true)
  const [openPhases, setOpenPhases] = useState({})
  const job = jobId ? ledger?.jobById.get(jobId) : null
  const builders = useMemo(() => (ledger ? builderOptions(ledger) : []), [ledger])
  const jobs = useMemo(() => (ledger?.jobs ?? [])
    .filter((item) => builderId === 'ALL' || item.builderId === builderId)
    .filter((item) => (item.expected !== 0 || item.received !== 0) && (!hidePaid || item.left !== 0 || item.difference !== 0)), [ledger, builderId, hidePaid])
  const phases = job?.phases.filter((phase) => !hidePaid || phase.left !== 0 || phase.difference !== 0) ?? []
  const unpriced = job?.phases.flatMap((phase) => phase.lots).filter((lot) => lot.unpriced) ?? []

  return (
    <>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} sx={{ mb: 2, alignItems: { md: 'center' } }}>
        <TextField
          select size="small" label="Builder" value={job ? job.builderId : builderId} sx={{ minWidth: 220 }}
          onChange={(event) => { setBuilderId(event.target.value); onOpenJob(null) }}
        >
          <MenuItem value="ALL">All Builders</MenuItem>
          {builders.map(({ id, name }) => <MenuItem key={id} value={id}>{name}</MenuItem>)}
        </TextField>
        <Autocomplete
          size="small" sx={{ minWidth: { md: 320 } }} options={(ledger?.jobs ?? []).filter((item) => (job ? item.builderId === job.builderId : builderId === 'ALL' || item.builderId === builderId))}
          value={job ?? null} onChange={(event, next) => onOpenJob(next?.id ?? null)}
          getOptionLabel={(item) => `${item.code} ${item.community}`} isOptionEqualToValue={(item, value) => item.id === value.id}
          renderInput={(params) => <TextField {...params} label="Job" placeholder="All Jobs" />}
        />
        <FormControlLabel sx={{ ml: { md: 'auto !important' }, mr: 0 }} control={<Switch checked={hidePaid} onChange={(event) => setHidePaid(event.target.checked)} />} label="Only with money missing" slotProps={{ typography: { variant: 'body2' } }} />
      </Stack>

      {!job && (
        <>
          {jobs.length > 1 && <Box sx={{ mb: 2 }}><Totals row={addMoney(jobs)} /></Box>}
          <JobTable jobs={ledger ? jobs : null} onOpen={onOpenJob} />
        </>
      )}
      {job && (
        <Stack spacing={2}>
          <Totals row={job} />
          {unpriced.length > 0 && <Alert severity="warning">{unpriced.length === 1 ? `Lot ${unpriced[0].number} has` : `${unpriced.length} Lots have`} no price yet, so what is not invoiced is missing from the totals.</Alert>}
          <Box>
            {phases.map((phase, index) => (
              <PhaseSection
                key={phase.id} phase={phase} hidePaid={hidePaid} canWork={canWork} onOpenLot={onOpenLot} onRemove={onRemove}
                open={openPhases[phase.id] ?? index === 0} onToggle={(event, open) => setOpenPhases((current) => ({ ...current, [phase.id]: open }))}
              />
            ))}
            {phases.length === 0 && <CatalogEmptyState title="Nothing missing" description="Every Phase of this Job is paid. Turn off the filter to see them." />}
          </Box>
          <ArJobOrders ledger={ledger} job={job} canWork={canWork} onChanged={onChanged} />
        </Stack>
      )}
    </>
  )
}
