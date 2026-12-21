import { useEffect, useMemo, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Link,
  MenuItem,
  Skeleton,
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
import { alpha } from '@mui/material/styles'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'

import { useBuilderDrawSchedules } from '../../builder-draw-schedules/context/useBuilderDrawSchedules.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { jobSequenceSheetPath } from '../../jobs/utils/jobRoutes.js'
import { createPhaseByLotSchema } from '../../sequence-sheets/schemas/phaseByLotSchema.js'
import { describeOptionDetail } from '../../sequence-sheets/utils/optionDetails.js'
import { formatPhaseBuilding } from '../../sequence-sheets/utils/phaseBuildingCodes.js'
import {
  FIELD_STATE,
  attentionOf,
  communitiesOf,
  confirmedForms,
  lotWork,
  optionsToWrite,
  proposeCommunity,
  suggestPhase,
} from '../services/hyphenSheetProposal.js'
import { listSheetOrders, relinkSheetOrders } from '../services/hyphenOrdersRepository.js'

const NEW_PHASE = 'new'

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`
const joined = (parts) => parts.filter(Boolean).join(' and ')
const planLabel = (plan) => [plan.code, plan.name].filter(Boolean).join(' · ')

/** "4 new Lots and 8 Options" for the Lots that would be saved. */
function summaryOf(lots, planIds = {}) {
  const added = lots.filter((lot) => lot.isNew).length
  const options = lots.reduce((total, lot) => total + optionsToWrite(lot, planIds[lot.key] ?? null).length, 0)
  return joined([added > 0 && plural(added, 'new Lot'), options > 0 && plural(options, 'Option')])
}

/** A value Hyphen fills in is tinted; what the Sheet already had is plain. */
function Filled({ on, children }) {
  return (
    <Box
      component="span"
      sx={on ? {
        px: 0.75, py: 0.25, borderRadius: 1, boxDecorationBreak: 'clone', WebkitBoxDecorationBreak: 'clone',
        bgcolor: (theme) => alpha(theme.palette.success.main, 0.16),
      } : undefined}
    >
      {children}
    </Box>
  )
}

function OptionList({ lot, writing }) {
  // What the order says, plus what only the Sheet has, so the person sees the Lot as it will be.
  const rows = lot.options.rows.filter((row) => row.description)
  if (rows.length === 0) {
    return <Typography variant="body2" color="text.secondary">{lot.options.listed ? '—' : 'Not in this order'}</Typography>
  }
  return (
    <Stack spacing={0.75}>
      {rows.map((row) => {
        const fills = writing.has(row.key)
        // Options that are left alone show what the Sheet has.
        const shown = !fills && row.state === FIELD_STATE.CHANGE ? row.today : row
        const detail = describeOptionDetail(shown)
        return (
          <Typography key={row.key} variant="body2" component="div" sx={{ lineHeight: 1.7 }}>
            <Filled on={fills}><strong>{row.code}</strong> {row.description}{detail ? ` · ${detail}` : ''}</Filled>
            {fills && row.state === FIELD_STATE.CHANGE && (
              <Typography variant="caption" color="text.secondary"> was {describeOptionDetail(row.today) ?? '×1'}</Typography>
            )}
          </Typography>
        )
      })}
    </Stack>
  )
}

function LotRow({ lot, plans, included, onInclude, planId, onPlan, reversed, onReverse }) {
  const work = lotWork(lot)
  const writing = new Set((included ? optionsToWrite(lot, planId ?? null) : []).map((row) => row.key))
  const plan = lot.isNew ? lot.plan.proposed : lot.plan.today
  const notes = attentionOf(lot)

  return (
    <TableRow sx={{ '& > td': { verticalAlign: 'top' }, opacity: work !== 'DONE' && !included ? 0.5 : 1 }}>
      <TableCell padding="checkbox">
        {work !== 'DONE' && (
          <Checkbox
            size="small"
            checked={included}
            onChange={onInclude}
            slotProps={{ input: { 'aria-label': `Save Lot ${lot.lotNumber}` } }}
            sx={{ py: 0 }}
          />
        )}
      </TableCell>
      <TableCell sx={{ whiteSpace: 'nowrap' }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>{lot.lotNumber}</Typography>
          {lot.isNew && <Chip size="small" color="success" variant="outlined" label="New" sx={{ height: 20 }} />}
        </Stack>
      </TableCell>
      <TableCell sx={{ minWidth: 130 }}>
        {plan ? <Typography variant="body2"><Filled on={lot.isNew && included}>{planLabel(plan)}</Filled></Typography> : (
          <TextField
            select
            required
            size="small"
            label="Choose the Plan"
            value={planId ?? ''}
            onChange={(event) => onPlan(Number(event.target.value))}
            helperText={`Hyphen says ${lot.plan.hyphen ?? 'nothing'}`}
            sx={{ minWidth: 170 }}
          >
            {(lot.plan.candidates.length > 0 ? lot.plan.candidates : plans).map((candidate) => (
              <MenuItem key={candidate.id} value={candidate.id}>{planLabel(candidate)}</MenuItem>
            ))}
          </TextField>
        )}
      </TableCell>
      <TableCell>
        <OptionList lot={lot} writing={writing} />
        {notes.map((note) => (
          <Typography key={note} variant="caption" color="warning.main" component="div" sx={{ mt: 0.5 }}>{note}</Typography>
        ))}
      </TableCell>
      <TableCell sx={{ minWidth: 150 }}>
        <Typography variant="body2">
          <Filled on={lot.isNew && included && Boolean(lot.address.proposed)}>
            {(lot.isNew ? lot.address.proposed : lot.address.today) ?? '—'}
          </Filled>
        </Typography>
      </TableCell>
      <TableCell>
        {lot.isNew ? (
          <Checkbox
            size="small"
            checked={reversed}
            disabled={!included}
            onChange={onReverse}
            slotProps={{ input: { 'aria-label': `Lot ${lot.lotNumber} is Reverse` } }}
            sx={{ mt: -0.75, ml: -1 }}
          />
        ) : <Typography variant="body2">{lot.reverse.today ? 'Yes' : 'No'}</Typography>}
      </TableCell>
    </TableRow>
  )
}

function PhaseField({ phases, suggestion, value, onChange }) {
  const helper = {
    batch: 'Suggested: the other Lots Hyphen sent with them are here.',
    hyphen: 'Suggested by Hyphen.',
  }[suggestion.reason] ?? 'Hyphen does not say the Phase. Choose it.'

  return (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
      <TextField
        select
        required
        size="small"
        label="Phase of the new Lots"
        value={value.target}
        onChange={(event) => onChange({ ...value, target: event.target.value })}
        helperText={helper}
        sx={{ minWidth: 300 }}
      >
        {phases.map((phase) => (
          <MenuItem key={phase.id} value={String(phase.id)}>{formatPhaseBuilding(phase.name, phase.building)}</MenuItem>
        ))}
        <MenuItem value={NEW_PHASE}>Create a new Phase</MenuItem>
      </TextField>
      {value.target === NEW_PHASE && (
        <>
          <TextField size="small" required label="New Phase" value={value.name} onChange={(event) => onChange({ ...value, name: event.target.value })} />
          <TextField size="small" label="Building (optional)" value={value.building} onChange={(event) => onChange({ ...value, building: event.target.value })} />
        </>
      )}
    </Stack>
  )
}

/** One community, already filled in: the person looks at it and confirms. */
function CommunityReview({ community, onSaved }) {
  const { saveSequenceSheetPhase, refreshJob } = useJobs()
  const { jobBillingSetupVersions } = useBuilderDrawSchedules()
  const { job, proposal: { lots } } = community
  const plans = job.sequenceSheet?.plans ?? []
  const phases = job.sequenceSheet?.phases ?? []
  const pending = lots.filter((lot) => lotWork(lot) !== 'DONE')
  const done = lots.filter((lot) => lotWork(lot) === 'DONE')
  const suggestion = suggestPhase(lots, phases)

  const [included, setIncluded] = useState(() => new Set(pending.map((lot) => lot.key)))
  const [reversed, setReversed] = useState(() => new Set())
  const [planIds, setPlanIds] = useState({})
  const [phase, setPhase] = useState({
    target: suggestion.phaseId ? String(suggestion.phaseId) : suggestion.name || phases.length === 0 ? NEW_PHASE : '',
    name: suggestion.name,
    building: '',
  })
  const [showDone, setShowDone] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  const toggle = (setter, key) => setter((current) => {
    const next = new Set(current)
    if (!next.delete(key)) next.add(key)
    return next
  })

  const chosen = pending.filter((lot) => included.has(lot.key))
  const addsLots = chosen.some((lot) => lot.isNew)
  const missing = [
    addsLots && (!phase.target || (phase.target === NEW_PHASE && !phase.name.trim())) && 'the Phase',
    chosen.some((lot) => lot.isNew && !lot.plan.proposed && !planIds[lot.key]) && 'the Plan of every Lot',
  ].filter(Boolean)

  const confirm = async () => {
    setSaving(true)
    setError(null)
    const forms = confirmedForms({
      phases,
      lots,
      included,
      planIds,
      reversed,
      target: phase.target === NEW_PHASE
        ? { phaseId: null, name: phase.name, building: phase.building }
        : { phaseId: Number(phase.target) || null },
    })
    const utilityRequired = Boolean(jobBillingSetupVersions
      .find((version) => String(version.id) === String(job.billingSetupVersionId))?.utilityBuilding)
    let savedPhases = 0
    try {
      // Every Phase is checked before the first one is saved, with the rules of the Phase form.
      const checked = forms.map(({ phase: current, form }) => {
        const result = createPhaseByLotSchema(job, current?.id, utilityRequired).safeParse(form)
        if (!result.success) throw new Error(result.error.issues[0].message)
        return { phaseId: current?.id ?? null, form: result.data }
      })
      for (const { phaseId, form } of checked) {
        await saveSequenceSheetPhase(job.id, phaseId, form)
        savedPhases += 1
      }
      // Ties the orders to the new Lots, which also fills their addresses.
      await relinkSheetOrders(job.id)
      await refreshJob(job.id)
      onSaved({ job, text: `Saved in Job ${job.code}: ${summaryOf(chosen, planIds)}.` })
    } catch (saveError) {
      setSaving(false)
      setError(savedPhases > 0 && savedPhases < forms.length
        ? `${saveError.message} ${savedPhases} of ${forms.length} Phases were saved.`
        : saveError.message)
    }
  }

  return (
    <Stack spacing={2}>
      <Box>
        <Typography sx={{ fontWeight: 600 }}>
          Hyphen filled in {summaryOf(pending)}. Check that it is right and confirm.
        </Typography>
        <Typography variant="body2" color="text.secondary">
          <Filled on>Green</Filled> is what will be added.
          {pending.some((lot) => lot.isNew) && ' Mark the new Lots that are Reverse: Hyphen does not say it.'}
        </Typography>
      </Box>

      {addsLots && <PhaseField phases={phases} suggestion={suggestion} value={phase} onChange={setPhase} />}

      <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1 }}>
        <Table size="small" aria-label={`Sequence Sheet of ${community.name}, filled in by Hyphen`}>
          <TableHead>
            <TableRow>
              <TableCell padding="checkbox" />
              <TableCell>Lot</TableCell>
              <TableCell>Plan</TableCell>
              <TableCell>Options</TableCell>
              <TableCell>Address</TableCell>
              <TableCell>Reverse</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {(showDone ? lots : pending).map((lot) => (
              <LotRow
                key={lot.key}
                lot={lot}
                plans={plans}
                included={included.has(lot.key)}
                onInclude={() => toggle(setIncluded, lot.key)}
                planId={planIds[lot.key]}
                onPlan={(id) => setPlanIds((current) => ({ ...current, [lot.key]: id }))}
                reversed={reversed.has(lot.key)}
                onReverse={() => toggle(setReversed, lot.key)}
              />
            ))}
          </TableBody>
        </Table>
      </TableContainer>

      {done.length > 0 && (
        <Link component="button" type="button" variant="body2" onClick={() => setShowDone((current) => !current)} sx={{ alignSelf: 'flex-start' }}>
          {showDone ? 'Hide' : 'Show'} {plural(done.length, 'Lot')} with nothing to add
        </Link>
      )}
      {error && <Alert severity="error">{error}</Alert>}
      <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }}>
        <Button variant="contained" size="large" disabled={saving || chosen.length === 0 || missing.length > 0} onClick={confirm}>
          {saving ? 'Saving…' : 'Confirm and save'}
        </Button>
        <Typography variant="body2" color="text.secondary">
          {missing.length > 0 ? `Choose ${missing.join(' and ')} to continue.` : 'Nothing is saved until you confirm.'}
        </Typography>
      </Stack>
    </Stack>
  )
}

function Section({ title, children }) {
  return (
    <Box component="section">
      <Typography component="h2" variant="subtitle1" sx={{ fontWeight: 700, mb: 1 }}>{title}</Typography>
      {children}
    </Box>
  )
}

/**
 * Sequence Sheets filled in from the Hyphen orders. Only what needs a person is open: the rest is one line.
 * A new `version` reads the orders again.
 */
export default function HyphenSheets({ version = 0, onSaved }) {
  const { jobs } = useJobs()
  const [orders, setOrders] = useState(null)
  const [error, setError] = useState(null)
  const [openKey, setOpenKey] = useState(undefined)
  const [notice, setNotice] = useState(null)

  useEffect(() => {
    let active = true
    // First looks for the Job of the orders that had none: it may have been created since.
    relinkSheetOrders()
      .then(() => listSheetOrders())
      .then((loaded) => { if (active) { setOrders(loaded); setError(null) } })
      .catch((loadError) => { if (active) setError(loadError.message) })
    return () => { active = false }
  }, [version])

  const groups = useMemo(() => {
    if (!orders || jobs.length === 0) return null
    const found = { ready: [], waiting: [], check: [], done: [] }
    for (const community of communitiesOf(orders, jobs)) {
      const proposal = proposeCommunity({ orders, mine: community.orders, job: community.job, jobs })
      const item = { ...community, proposal }
      if (proposal.lots.length === 0) continue // Orders of a whole building fill no Lot.
      if (!community.job || (community.job.sequenceSheet?.plans ?? []).length === 0) found.waiting.push(item)
      else if (community.job.isActive && proposal.lots.some((lot) => lotWork(lot) !== 'DONE')) found.ready.push(item)
      else if (proposal.lots.some((lot) => attentionOf(lot).length > 0)) found.check.push(item)
      else found.done.push(item)
    }
    return found
  }, [orders, jobs])

  if (error) return <Alert severity="error">{error}</Alert>
  if (!groups) {
    return (
      <Stack spacing={1} role="status" aria-label="Loading the Sequence Sheets">
        {[1, 2, 3].map((key) => <Skeleton key={key} variant="rounded" height={64} />)}
      </Stack>
    )
  }

  // The first one opens by itself; after that it is the person's choice.
  const expanded = openKey === undefined ? groups.ready[0]?.key : openKey

  return (
    <Stack spacing={3}>
      {notice && (
        <Alert
          severity="success"
          onClose={() => setNotice(null)}
        >
          {notice.text}{' '}
          <Link component={RouterLink} to={jobSequenceSheetPath(notice.job.builderId, notice.job.id)} color="inherit">Open the Sequence Sheet</Link>
        </Alert>
      )}

      <Section title={groups.ready.length > 0 ? `Ready to confirm (${groups.ready.length})` : 'Nothing to confirm'}>
        {groups.ready.length === 0 && (
          <Typography variant="body2" color="text.secondary">
            The Sequence Sheets already have everything Hyphen sent. New Lots and Options will show up here.
          </Typography>
        )}
        <Stack spacing={1.25}>
          {groups.ready.map((community) => (
            <Accordion
              key={community.key}
              expanded={expanded === community.key}
              onChange={(_, open) => setOpenKey(open ? community.key : null)}
              disableGutters
              elevation={0}
              slotProps={{ transition: { unmountOnExit: true } }}
              sx={{ border: 1, borderColor: 'divider', borderRadius: '8px !important', '&::before': { display: 'none' } }}
            >
              <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
                <Box>
                  <Typography sx={{ fontWeight: 700 }}>Job {community.job.code} · {community.job.community}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {summaryOf(community.proposal.lots)} from Hyphen
                  </Typography>
                </Box>
              </AccordionSummary>
              <AccordionDetails sx={{ borderTop: 1, borderColor: 'divider', p: 2 }}>
                <CommunityReview
                  key={community.proposal.lots.map((lot) => `${lot.key}${lotWork(lot)}${optionsToWrite(lot).length}`).join()}
                  community={community}
                  onSaved={(saved) => { setNotice(saved); setOpenKey(undefined); onSaved() }}
                />
              </AccordionDetails>
            </Accordion>
          ))}
        </Stack>
      </Section>

      {groups.check.length > 0 && (
        <Section title="Look at these Lots">
          <Stack spacing={1}>
            {groups.check.flatMap((community) => community.proposal.lots
              .filter((lot) => attentionOf(lot).length > 0)
              .map((lot) => (
                <Alert key={`${community.key}${lot.key}`} severity="warning">
                  <strong>Job {community.job.code} · {community.job.community}, Lot {lot.lotNumber}.</strong> {attentionOf(lot).join(' ')}
                </Alert>
              )))}
          </Stack>
        </Section>
      )}

      {groups.waiting.length > 0 && (
        <Section title="Waiting for a Job or its prices">
          <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>
            When the Job and its price list are in Valtrim, these Lots will show up above, filled in.
          </Typography>
          {groups.waiting.map((community) => (
            <Typography key={community.key} variant="body2">
              <strong>{community.name}</strong> · {plural(community.proposal.lots.length, 'Lot')} ·{' '}
              {community.job ? `Job ${community.job.code} needs its price list` : 'needs its Job'}
            </Typography>
          ))}
        </Section>
      )}

      {groups.done.length > 0 && (
        <Section title="Up to date">
          <Typography variant="body2" color="text.secondary">
            {groups.done.map((community) => `Job ${community.job.code} · ${community.job.community}`).join(', ')}
          </Typography>
        </Section>
      )}
    </Stack>
  )
}
