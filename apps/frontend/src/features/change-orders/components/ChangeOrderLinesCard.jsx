import { useMemo, useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Checkbox,
  IconButton,
  InputAdornment,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'
import RestartAltRoundedIcon from '@mui/icons-material/RestartAltRounded'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'

import { useChangeOrderCoverage } from '../hooks/useChangeOrderCoverage.js'
import { EVENT_STATUS, groupLotsByRecord, isCalendarEvent } from '../utils/calendarEvents.js'
import { eventLine } from '../utils/eventText.js'
import { filterCoverageRows, listCoverageLots } from '../utils/coverage.js'
import {
  clearLineOverrides,
  dropAmountsEqualToDefault,
  sanitizePriceInput,
  setLineOverride,
  settleLineAmounts,
  settlePriceText,
} from '../utils/pricing.js'
import Field from './ChangeOrderField.jsx'
import ChangeOrderPlaceLines from './ChangeOrderPlaceLines.jsx'
import ChangeOrderPlanRules from './ChangeOrderPlanRules.jsx'
import { EventSelect, RecordDates } from './ChangeOrderEventParts.jsx'
import PriceField from './ChangeOrderPriceField.jsx'

// A value the Lot has of its own, not the default one.
const ownValueSx = { '& .MuiOutlinedInput-root': { bgcolor: 'primary.light' } }

// Prices read right-aligned, with digits of one width, so they line up.
const amountSx = { '& input': { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }

const dollarAdornment = { startAdornment: <InputAdornment position="start">$</InputAdornment> }

const plural = (count, singular) => `${count} ${singular}${count === 1 ? '' : 's'}`

// The color of what the Calendar says about a Lot's event (the words say it too).
const EVENT_TEXT_COLORS = {
  [EVENT_STATUS.AVAILABLE]: 'success.main',
  [EVENT_STATUS.TOO_CLOSE]: 'warning.main',
  [EVENT_STATUS.PASSED]: 'error.main',
}

/**
 * Every Lot the coverage reaches is a line of the order. The default Scope of
 * Work and Amount go to all of them (with Specific Plan Types, the Scope and
 * Amount of each Plan go to its Lots); a line can be given its own, one by one
 * or for the Lots ticked in the table. Work that is not on a Lot (the Sales
 * Office) is added below as a line without a Lot.
 *
 * With `calendar` (`{ plans, evaluations, events, summary, loading, error, onPlan, onLots }`, as the
 * Calendar event card takes them) it is also where each Lot's event is chosen: the lines go by Phase /
 * Building, with the dates of its EXT, DM and HW, and each Lot has its event next to its Scope and Amount.
 * With `calendar.placeEvaluations` (`evaluatePlaces`) the lines without a Lot choose theirs too: EXT, DM or HW
 * (kept with the line: the event of the Lot it names, once the Sequence Sheet has it), or an event of their own.
 */
export default function ChangeOrderLinesCard({ values, onChange, calendar = null, showPastLots = false }) {
  const { job, lines } = useChangeOrderCoverage(values)
  const [search, setSearch] = useState('')
  const [checked, setChecked] = useState(() => new Set())
  const [bulk, setBulk] = useState({ amount: '', scope: '', event: '' })
  const byPlan = values.coverageMode === 'plans'
  // Every Lot the Job has, and the ones this order already charges, to warn about a place named like one.
  const jobLots = useMemo(() => (job ? listCoverageLots(job) : []), [job])
  // The Plans a line without a Lot can say its Lot has: the active ones of the Job.
  const jobPlans = useMemo(
    () => (job?.sequenceSheet?.plans ?? []).filter((plan) => plan.isActive !== false),
    [job],
  )
  const coveredLotIds = useMemo(() => new Set(lines.map((line) => line.lotId)), [lines])

  // The Plans chosen, in the Job's order, with how many Lots each reaches today.
  const plans = useMemo(() => {
    if (!byPlan) return []
    return (job?.sequenceSheet?.plans ?? [])
      .filter((plan) => values.planIds.has(String(plan.id)))
      .map((plan) => ({
        id: String(plan.id),
        code: plan.code,
        name: plan.name ?? '',
        lots: lines.filter((line) => line.planId === String(plan.id)).length,
        // Lines without a Lot of this Plan: Lots of the PO not on the Sequence Sheet yet, charged here already.
        others: (values.placeLines ?? []).filter((place) => String(place.planId ?? '') === String(plan.id)).length,
      }))
  }, [byPlan, job, values.planIds, values.placeLines, lines])

  const visible = filterCoverageRows(lines, search)
  const selectedIds = lines.filter((line) => checked.has(line.lotId)).map((line) => line.lotId)
  const visibleChecked = visible.filter((line) => checked.has(line.lotId)).length

  // What a Lot follows when it has nothing of its own: the defaults, or its Plan's.
  const planOfLot = new Map(lines.map((line) => [line.lotId, line.planId]))
  const defaultsFor = (planRules) => (byPlan
    ? (lotId) => planRules[planOfLot.get(lotId)] ?? { scope: '', amount: '' }
    : { scope: values.defaultScope, amount: values.defaultAmount })
  const amountFor = (planRules) => (byPlan
    ? (lotId) => planRules[planOfLot.get(lotId)]?.amount ?? ''
    : values.defaultAmount)

  const setOverrides = (lineOverrides) => onChange({ lineOverrides })
  const setOwn = (lotIds, field, value) => (
    setOverrides(setLineOverride(values.lineOverrides, lotIds, field, value, defaultsFor(values.planRules)))
  )
  // "1689.6" becomes "1689.60", and typed over a default of "1689.60" it is the same price, not a value of its own.
  const settleAmounts = () => {
    const settled = settleLineAmounts(values.lineOverrides, amountFor(values.planRules))
    if (JSON.stringify(settled) !== JSON.stringify(values.lineOverrides)) setOverrides(settled)
  }

  const changePlanRule = (planId, changes) => onChange({
    planRules: {
      ...values.planRules,
      [planId]: { scope: '', amount: '', ...values.planRules[planId], ...changes },
    },
  })
  // Leaving a Plan's Amount: it is settled into cents, and a Lot whose own amount is now that same price
  // goes back to following its Plan.
  const settlePlanAmount = (planId, amount) => {
    const planRules = {
      ...values.planRules,
      [planId]: { scope: '', ...values.planRules[planId], amount },
    }
    const lineOverrides = settleLineAmounts(values.lineOverrides, amountFor(planRules))
    onChange({ planRules, lineOverrides })
  }

  const toggleLot = (lotId) => setChecked((current) => {
    const next = new Set(current)
    if (!next.delete(lotId)) next.add(lotId)
    return next
  })
  const toggleVisible = () => setChecked((current) => {
    const next = new Set(current)
    const allChecked = visible.length > 0 && visibleChecked === visible.length
    visible.forEach((line) => (allChecked ? next.delete(line.lotId) : next.add(line.lotId)))
    return next
  })

  // A line without a Lot that was a Lot of the Job after all: the Lot joins the order and keeps the Scope
  // of Work and Amount that were typed on the line, which is then taken off.
  const makeLotLine = (placeId, lotId) => {
    const place = values.placeLines.find((item) => item.id === placeId)
    if (!place) return
    const defaults = defaultsFor(values.planRules)
    let lineOverrides = values.lineOverrides
    if (place.scope.trim() !== '') {
      lineOverrides = setLineOverride(lineOverrides, [lotId], 'scope', place.scope, defaults)
    }
    if (place.amount !== '') {
      lineOverrides = setLineOverride(lineOverrides, [lotId], 'amount', settlePriceText(place.amount), defaults)
    }
    onChange({
      lotIds: new Set(values.lotIds).add(lotId),
      lineOverrides: dropAmountsEqualToDefault(lineOverrides, amountFor(values.planRules)),
      placeLines: values.placeLines.filter((item) => item.id !== placeId),
    })
    // The event chosen for the line goes with it: the Lot has that event of its own on the Calendar.
    if (calendar && isCalendarEvent(place.event)) calendar.onLots([lotId], place.event)
  }

  const removeLot = (lotId) => {
    const next = new Set(values.lotIds)
    next.delete(lotId)
    onChange({ lotIds: next })
  }

  const applyToSelected = () => {
    const defaults = defaultsFor(values.planRules)
    let next = values.lineOverrides
    if (bulk.amount !== '') {
      next = setLineOverride(next, selectedIds, 'amount', settlePriceText(bulk.amount), defaults)
    }
    if (bulk.scope.trim() !== '') {
      next = setLineOverride(next, selectedIds, 'scope', bulk.scope, defaults)
    }
    if (next !== values.lineOverrides) setOverrides(dropAmountsEqualToDefault(next, amountFor(values.planRules)))
    if (calendar && bulk.event) calendar.onLots(selectedIds, bulk.event)
    setBulk({ amount: '', scope: '', event: '' })
  }

  // With the Calendar: the lines by Phase / Building, as the Calendar groups them.
  const groups = calendar ? groupLotsByRecord(calendar.evaluations, calendar.events) : []
  const evaluationOf = new Map((calendar?.evaluations ?? []).map((item) => [item.row.lotId, item]))
  const visibleIds = new Set(visible.map((line) => line.lotId))
  const lineOf = new Map(lines.filter((line) => visibleIds.has(line.lotId)).map((line) => [line.lotId, line]))
  const columns = 5

  const renderLine = (line) => (
                  <TableRow key={line.lotId} hover selected={checked.has(line.lotId)}>
                    <TableCell padding="checkbox">
                      <Checkbox
                        size="small"
                        checked={checked.has(line.lotId)}
                        onChange={() => toggleLot(line.lotId)}
                        slotProps={{ input: { 'aria-label': `Select lot ${line.lot}` } }}
                      />
                    </TableCell>
                    <TableCell sx={{ py: 1 }}>
                      <Typography variant="body2" sx={{ fontWeight: 700 }}>Lot {line.lot}</Typography>
                      <Typography variant="caption" color="textSecondary" component="div">
                        {(calendar
                          ? [line.plan && `Plan ${line.plan}`]
                          : [line.phase, line.building, line.plan && `Plan ${line.plan}`]
                        ).filter(Boolean).join(', ') || (calendar ? '' : 'No phase')}
                      </Typography>
                      {calendar && (
                        <Box sx={{ mt: 0.75 }}>
                          <LineEvent item={evaluationOf.get(line.lotId)} calendar={calendar} lot={line.lot} />
                        </Box>
                      )}
                    </TableCell>
                    <TableCell sx={{ py: 1 }}>
                      <TextField
                        fullWidth
                        multiline
                        minRows={1}
                        maxRows={4}
                        size="small"
                        placeholder="Scope of Work"
                        value={line.scope}
                        onChange={(event) => setOwn([line.lotId], 'scope', event.target.value)}
                        sx={line.ownScope ? ownValueSx : undefined}
                        slotProps={{ htmlInput: { 'aria-label': `Scope of Work, lot ${line.lot}` } }}
                      />
                    </TableCell>
                    <TableCell sx={{ py: 1 }}>
                      <PriceField
                        fullWidth
                        size="small"
                        placeholder="0.00"
                        value={line.amountText}
                        onChange={(event) => setOwn(
                          [line.lotId],
                          'amount',
                          sanitizePriceInput(event.target.value),
                        )}
                        onBlur={settleAmounts}
                        sx={line.ownAmount ? { ...amountSx, ...ownValueSx } : amountSx}
                        slotProps={{
                          input: dollarAdornment,
                          htmlInput: { 'aria-label': `Amount, lot ${line.lot}` },
                        }}
                      />
                    </TableCell>
                    <TableCell padding="checkbox" sx={{ whiteSpace: 'nowrap' }}>
                      {(line.ownScope || line.ownAmount) && (
                        <Tooltip title={byPlan ? "Use its Plan's values" : 'Use the default values'}>
                          <IconButton
                            size="small"
                            aria-label={`Use the default values for lot ${line.lot}`}
                            onClick={() => setOverrides(clearLineOverrides(values.lineOverrides, [line.lotId]))}
                          >
                            <RestartAltRoundedIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      )}
                      {values.coverageMode === 'lots' && (
                        <Tooltip title="Take the lot off the order">
                          <IconButton
                            size="small"
                            aria-label={`Remove lot ${line.lot}`}
                            onClick={() => removeLot(line.lotId)}
                          >
                            <DeleteOutlineRoundedIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      )}
                    </TableCell>
                  </TableRow>
  )

  return (
    <Box>
      {byPlan ? (
        <ChangeOrderPlanRules
          plans={plans}
          planRules={values.planRules}
          onChange={changePlanRule}
          onAmountSettled={settlePlanAmount}
        />
      ) : (
        <Box
          sx={{
            display: 'grid',
            gap: 2,
            gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) 200px' },
            alignItems: 'start',
            mb: 2.5,
            p: 2,
            borderRadius: 1.5,
            bgcolor: 'action.hover',
          }}
        >
          <Field label="Scope of Work (every lot)">
            <TextField
              fullWidth
              multiline
              minRows={2}
              size="small"
              placeholder="What is done, and why"
              value={values.defaultScope}
              onChange={(event) => onChange({ defaultScope: event.target.value })}
              slotProps={{ htmlInput: { 'aria-label': 'Scope of Work for every lot' } }}
            />
          </Field>
          <Field label="Amount per Lot">
            <PriceField
              fullWidth
              size="small"
              placeholder="0.00"
              value={values.defaultAmount}
              onChange={(event) => onChange({ defaultAmount: sanitizePriceInput(event.target.value) })}
              onBlur={() => {
                const settled = settlePriceText(values.defaultAmount)
                if (settled !== values.defaultAmount) onChange({ defaultAmount: settled })
              }}
              slotProps={{
                input: dollarAdornment,
                htmlInput: { 'aria-label': 'Amount per Lot' },
              }}
            />
          </Field>
        </Box>
      )}

      {calendar && byPlan && calendar.plans.length > 0 && (
        <Box sx={{ mb: 2.5 }}>
          <Typography variant="subtitle2" sx={{ mb: 0.5 }}>Calendar event of each Plan</Typography>
          <Typography variant="body2" color="textSecondary" sx={{ mb: 1 }}>
            The Lots of a Plan added later follow its event too.
          </Typography>
          <Stack direction="row" useFlexGap spacing={1.5} sx={{ flexWrap: 'wrap' }}>
            {calendar.plans.map((plan) => (
              <Stack key={plan.id} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <Typography variant="body2" sx={{ fontWeight: 700 }}>Plan {plan.code}</Typography>
                <EventSelect
                  value={plan.event}
                  onChange={(value) => calendar.onPlan(plan.id, value)}
                  label={`Event of Plan ${plan.code}`}
                />
              </Stack>
            ))}
          </Stack>
        </Box>
      )}

      {lines.length === 0 ? (
        <Typography variant="body2" color="textSecondary">
          Choose the Job and its coverage above: each lot it reaches shows up here as a line.
        </Typography>
      ) : (
        <>
          {calendar && <CalendarStatus calendar={calendar} />}
          <Stack
            direction={{ xs: 'column', md: 'row' }}
            spacing={1.5}
            sx={{ alignItems: { md: 'center' }, mb: 1.5 }}
          >
            <TextField
              size="small"
              placeholder="Search phase, building, lot or plan type..."
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              sx={{ flex: { md: '0 1 360px' } }}
              slotProps={{
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <SearchRoundedIcon fontSize="small" />
                    </InputAdornment>
                  ),
                },
                htmlInput: { 'aria-label': 'Search lines' },
              }}
            />
            <Typography variant="caption" color="textSecondary" sx={{ ml: { md: 'auto' } }}>
              Highlighted values belong to that lot only.
            </Typography>
          </Stack>

          {selectedIds.length > 0 && (
            <Stack
              direction={{ xs: 'column', lg: 'row' }}
              spacing={1.5}
              sx={{
                alignItems: { lg: 'center' },
                p: 1.5,
                mb: 1.5,
                borderRadius: 1.5,
                bgcolor: 'action.selected',
              }}
            >
              <Typography variant="body2" sx={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
                {plural(selectedIds.length, 'lot')} selected
              </Typography>
              <PriceField
                size="small"
                placeholder="Amount"
                value={bulk.amount}
                onChange={(event) => setBulk((current) => ({
                  ...current,
                  amount: sanitizePriceInput(event.target.value),
                }))}
                sx={{ width: { lg: 130 } }}
                slotProps={{
                  input: dollarAdornment,
                  htmlInput: { 'aria-label': 'Amount for the selected lots' },
                }}
              />
              {calendar && (
                <EventSelect
                  value={bulk.event}
                  placeholder="Event"
                  minWidth={130}
                  onChange={(value) => setBulk((current) => ({ ...current, event: value }))}
                  label="Calendar event for the selected lots"
                />
              )}
              <TextField
                size="small"
                placeholder="Scope of Work"
                value={bulk.scope}
                onChange={(event) => setBulk((current) => ({ ...current, scope: event.target.value }))}
                sx={{ flex: 1 }}
                slotProps={{ htmlInput: { 'aria-label': 'Scope of Work for the selected lots' } }}
              />
              <Button
                variant="contained"
                size="small"
                disableElevation
                disabled={bulk.amount === '' && bulk.scope.trim() === '' && !bulk.event}
                onClick={applyToSelected}
              >
                Apply to selected
              </Button>
              <Button
                variant="outlined"
                color="inherit"
                size="small"
                onClick={() => setOverrides(clearLineOverrides(values.lineOverrides, selectedIds))}
              >
                Use defaults
              </Button>
              <Button color="inherit" size="small" onClick={() => setChecked(new Set())}>
                Clear selection
              </Button>
            </Stack>
          )}

          <Box
            sx={{
              maxHeight: 520,
              overflow: 'auto',
              border: 1,
              borderColor: 'divider',
              borderRadius: 1.5,
            }}
          >
            <Table size="small" stickyHeader aria-label="Order lines" sx={{ minWidth: 700 }}>
              <TableHead>
                <TableRow>
                  <TableCell padding="checkbox">
                    <Checkbox
                      size="small"
                      checked={visible.length > 0 && visibleChecked === visible.length}
                      indeterminate={visibleChecked > 0 && visibleChecked < visible.length}
                      onChange={toggleVisible}
                      slotProps={{ input: { 'aria-label': 'Select all lines' } }}
                    />
                  </TableCell>
                  <TableCell sx={{ width: calendar ? 190 : 240 }}>{calendar ? 'Lot and Calendar event' : 'Lot'}</TableCell>
                  <TableCell sx={{ minWidth: calendar ? 220 : 300 }}>Scope of Work</TableCell>
                  <TableCell sx={{ width: 190 }}>Amount</TableCell>
                  <TableCell padding="checkbox" />
                </TableRow>
              </TableHead>
              <TableBody>
                {visible.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={columns}>
                      <Typography variant="body2" color="textSecondary">
                        Nothing matches the search.
                      </Typography>
                    </TableCell>
                  </TableRow>
                )}
                {calendar ? groups.map((group) => {
                  const shown = group.items.map((item) => lineOf.get(item.row.lotId)).filter(Boolean)
                  if (shown.length === 0) return null
                  return [
                    <GroupRow key={`group-${group.key}`} group={group} columns={columns} loading={calendar.loading || Boolean(calendar.error)} onEvent={(value) => calendar.onLots(group.items.map((item) => item.row.lotId), value)} />,
                    ...shown.map(renderLine),
                  ]
                }) : visible.map(renderLine)}
              </TableBody>
            </Table>
          </Box>
        </>
      )}

      <ChangeOrderPlaceLines
        places={values.placeLines}
        canAdd={Boolean(job)}
        onChange={(placeLines) => onChange({ placeLines })}
        jobLots={jobLots}
        plans={jobPlans}
        coveredLotIds={coveredLotIds}
        canUseLot={values.coverageMode === 'lots'}
        onUseLot={makeLotLine}
        calendar={calendar ? { evaluations: calendar.placeEvaluations ?? [] } : null}
        showPastLots={showPastLots}
      />

    </Box>
  )
}

/** "8 of 12 lots charged with a Calendar event", or that the Calendar is being read or could not be. */
function CalendarStatus({ calendar }) {
  if (calendar.loading) {
    return <Typography variant="body2" color="textSecondary" role="status" sx={{ mb: 1.5 }}>Reading the Calendar…</Typography>
  }
  if (calendar.error) {
    return (
      <Alert severity="warning" sx={{ mb: 1.5 }}>
        {calendar.error} Reload the page to try again, or set the Lots to Own CO event to go on without the Calendar.
      </Alert>
    )
  }
  const { linked, total, own } = calendar.summary
  return (
    <Typography variant="body2" role="status" aria-live="polite" sx={{ fontWeight: 600, mb: 1.5 }}>
      {linked} of {total} {total === 1 ? 'lot' : 'lots'} charged with a Calendar event
      {own > 0 && (
        <Typography component="span" variant="body2" color="textSecondary" sx={{ fontWeight: 400 }}>
          {' '}· {own} will need an event of {own === 1 ? 'its' : 'their'} own
        </Typography>
      )}
    </Typography>
  )
}

/** The header of a Phase / Building: its name, when its three events are, and the event of all its Lots. */
function GroupRow({ group, columns, loading, onEvent }) {
  return (
    <TableRow>
      <TableCell colSpan={columns} sx={{ bgcolor: 'action.hover', py: 1 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="subtitle2">{group.label || 'No phase'}</Typography>
            {!loading && <RecordDates dates={group.dates} allPassed={group.allPassed} />}
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Typography variant="caption" color="textSecondary">
              Event of all {group.items.length} {group.items.length === 1 ? 'lot' : 'lots'}
            </Typography>
            <EventSelect value={group.event} mixed onChange={onEvent} label={`Event of every Lot of ${group.label}`} />
          </Box>
        </Box>
      </TableCell>
    </TableRow>
  )
}

/** The event of one Lot and, under it, what the Calendar says about it. */
function LineEvent({ item, calendar, lot }) {
  if (!item) return null
  const color = item.kept ? 'info.main' : EVENT_TEXT_COLORS[item.status] ?? 'text.secondary'
  return (
    <Box>
      <EventSelect
        value={item.event}
        minWidth={150}
        onChange={(value) => calendar.onLots([item.row.lotId], value)}
        label={`Event of Lot ${lot}`}
      />
      {!calendar.loading && !calendar.error && (
        <Typography variant="caption" component="p" sx={{ m: 0, mt: 0.5, color }}>
          {item.status === EVENT_STATUS.OWN
            ? 'Its own event, scheduled once approved'
            : item.kept ? `${eventLine(item)} · kept, it was saved with it` : eventLine(item)}
        </Typography>
      )}
    </Box>
  )
}
