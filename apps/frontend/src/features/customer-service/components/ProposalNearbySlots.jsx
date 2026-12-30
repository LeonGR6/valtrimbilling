import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Box, Button, Chip, CircularProgress, Fade, Paper, Stack, Typography } from '@mui/material'
import {
  customerDaysNote, deadlineLabel, nearbySlotSuggestions, recommendSlot, secondOptionSlot, suggestionLegsToCheck,
} from '../utils/nearbySlotSuggestions.js'
import {
  addCalculatedTravel, currentTravel, isLatestCalculation, noCalculatedTravel, travelLegsToEstimate,
} from '../utils/travelEstimates.js'
import { travelLegKey } from '../utils/customerServiceScheduling.js'
import { formatTime, formatWeekdayDate } from '../utils/dates.js'
import {
  delayMarginHint, delayMarginLabel, delayMarginSentence, fitStatus, fitStatusLabels, proposalSuggestionLeadBusinessDays,
  proposalSuggestionSearchBusinessDays, validatePrototypeProposalDraft,
} from '../utils/proposalDraft.js'
import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import { labelColor } from '../utils/labelColor.js'
import Pill from './Pill.jsx'

// The travel Edge Function takes at most this many legs per call.
const maxLegsPerCall = 8
const attemptKey = (leg) => `${leg.fromRequestId}>${leg.toRequestId}@${leg.departureAt ?? ''}`
const emptyTraffic = { ...noCalculatedTravel, results: {}, attempted: [], error: '' }
// Opening a request shows "Finding the best slot" this long before the recommended slot
// (decided 25 Nov 2026): the slot is worked out at once, the pause lets the coordinator
// see it was checked.
const slotCheckDelayMs = 1200

function slotDetail(slot) {
  return [
    formatWeekdayDate(slot.date),
    `${slot.windowLabel} window`,
    `work ${formatTime(slot.internalStart)}–${formatTime(slot.internalEnd)}`,
    slot.technicianNames.join(', '),
  ].join(' · ')
}

// How late the visit can start without it or a later visit leaving its window. Shown as
// information: no minimum is required (decision of 17 Nov 2026).
function MarginChip({ margin }) {
  if (!Number.isInteger(margin)) return null
  return <Chip size="small" variant="outlined" label={delayMarginLabel(Math.max(0, margin))} title={delayMarginHint} />
}

// Warnings under a slot: a second technician added, or less notice than usual.
const slotWarning = (slot) => [
  slot.warning,
  slot.shortNotice && `Short notice: the due date is sooner than ${proposalSuggestionLeadBusinessDays} business days, so call the customer to confirm.`,
].filter(Boolean).join(' ') || null

const secondDayTitles = { ASKED: 'Asked for by the customer', FINAL_DAYS: 'Final days', EARLIEST: 'Earliest available' }

const statusColors = { FITS: 'success', TRAVEL_PENDING: 'warning', DOESNT_FIT: 'neutral' }

// The same three states as the planner's check: Fits, Fits once travel is calculated, Doesn't fit.
function StatusPill({ status }) {
  return <Pill dense color={statusColors[status]} label={fitStatusLabels[status]} />
}

function SlotRow({ title, detail, deadline, chips, warning, onUse }) {
  return (
    <Paper variant="outlined"
      sx={{ p: 1.25, display: 'flex', gap: 1, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
      <Box sx={{ minWidth: 0, flex: '1 1 220px' }}>
        <Typography variant="body2" sx={{ fontWeight: 700 }}>{title}</Typography>
        <Typography variant="caption" sx={{ color: 'text.secondary' }} component="div">{detail}</Typography>
        {deadline && <Typography variant="caption" sx={{ color: 'text.secondary' }} component="div">{deadline}</Typography>}
        {warning && <Typography variant="caption" sx={{ color: (theme) => labelColor(theme, 'warning') }} component="div">{warning}</Typography>}
      </Box>
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        {chips}
        {onUse && <Button size="small" variant="outlined" onClick={onUse}>Use this slot</Button>}
      </Stack>
    </Paper>
  )
}

// The first thing the coordinator reads: one slot, why it was chosen and one button.
function RecommendedSlot({ children }) {
  return (
    <Paper variant="outlined" sx={{ p: 2, borderColor: 'primary.main', borderWidth: 2 }}>
      <Typography variant="overline" color="primary" sx={{ fontWeight: 800 }} component="div">Recommended slot</Typography>
      {children}
    </Paper>
  )
}

// Slots next to the nearest Near or Medium visits, with the minutes of driving each
// adds, then the final days and the earliest slot (fit plan, block R4). The first one
// that fits is shown as the recommended slot; the rest stay below as other options.
// Traffic minutes are asked only for the legs of those slots and the direct drives they
// replace, through the same travel Edge Function the planner uses (saved minutes are
// reused there).
// A proposal offers a second day with the slot in the form (formDate, once the form is
// complete; formFits when it can be offered), or with the recommended slot until then.
// onSecondChange receives the second day the send dialog offers with the form's slot.
export default function ProposalNearbySlots({
  request, requests, technicians, candidates, hasCoordinates = true, distanceBands = null, drivingById, drivingLoading,
  formDate = null, formFits = false, onUseSlot, onRecommendedChange, onSecondChange,
  // A proposal offers a second day; moving a visit does not (Reschedule block, P1).
  showSecondDay = true,
}) {
  const {
    estimateTravel, storedTravelMinutes, storedRoutesMinutes, storedTravelDetails, travelTrafficMode,
  } = useCustomerServicePrototype()
  const [traffic, setTraffic] = useState(emptyTraffic)
  // Suggestions are worked out for this moment; a slot that has passed when it is used
  // moves the moment forward and the suggestions are worked out again.
  const [now, setNow] = useState(() => new Date())
  const [expired, setExpired] = useState(false)
  const [checkedRequestId, setCheckedRequestId] = useState(null)
  useEffect(() => {
    const timer = setTimeout(() => setCheckedRequestId(request.id), slotCheckDelayMs)
    return () => clearTimeout(timer)
  }, [request.id])
  const findingSlot = drivingLoading || checkedRequestId !== request.id
  const travel = useMemo(() => currentTravel({
    saved: { minutes: storedTravelMinutes, routes: storedRoutesMinutes, details: storedTravelDetails }, calculated: traffic,
  }), [storedTravelMinutes, storedRoutesMinutes, storedTravelDetails, traffic])
  const travelMinutes = travel.minutes
  // What is saved when Google answers, without asking again each time the schedule reloads.
  const savedMinutes = useRef(storedTravelMinutes)
  useEffect(() => { savedMinutes.current = storedTravelMinutes }, [storedTravelMinutes])
  const plan = useMemo(
    () => nearbySlotSuggestions({ request, requests, technicians, candidates, drivingById, travelMinutes, now }),
    [request, requests, technicians, candidates, drivingById, travelMinutes, now],
  )
  const groupingMiles = distanceBands?.distanceYellowMaxMiles ?? null
  const recommended = useMemo(() => recommendSlot({ plan, hasCoordinates, groupingMiles }), [plan, hasCoordinates, groupingMiles])
  // A form that does not fit cannot be offered, so it gets no second day.
  const firstOption = formDate
    ? (formFits ? { date: formDate, label: 'the slot in the form' } : null)
    : recommended && { date: recommended.slot.date, label: 'the recommended slot' }
  const firstDate = findingSlot ? null : firstOption?.date ?? null
  const second = useMemo(
    () => (firstDate ? secondOptionSlot({ request, requests, technicians, firstDate, drivingById, travelMinutes, now }) : null),
    [request, requests, technicians, firstDate, drivingById, travelMinutes, now],
  )

  // Legs of the suggested slots, the direct drives they replace, the earliest slot and the
  // second day, still without minutes or saved without the current traffic setting or
  // departure slot; each is asked once.
  const unchecked = travelLegsToEstimate(
    suggestionLegsToCheck({ ...plan, second: second?.slot }), travel.routes, travel.details, travelTrafficMode,
  ).filter((leg) => !traffic.attempted.includes(attemptKey(leg)))
  const toFetch = unchecked.slice(0, maxLegsPerCall)
  // A row whose legs are still being checked with traffic is not "Fits" yet.
  const uncheckedKeys = new Set(unchecked.map((leg) => travelLegKey(leg.fromRequestId, leg.toRequestId)))
  const fetchKey = toFetch.length ? JSON.stringify(toFetch) : ''

  useEffect(() => {
    if (!fetchKey) return undefined
    const legs = JSON.parse(fetchKey)
    let active = true
    const attempted = (current) => [...current.attempted, ...legs.map(attemptKey)]
    estimateTravel(legs)
      .then((results) => {
        if (!active) return
        setTraffic((current) => ({
          ...addCalculatedTravel(current, results, savedMinutes.current),
          results: {
            ...current.results,
            ...Object.fromEntries(results.map((result) => [travelLegKey(result.fromRequestId, result.toRequestId), result])),
          },
          attempted: attempted(current),
        }))
      })
      .catch((error) => {
        if (active) setTraffic((current) => ({ ...current, attempted: attempted(current), error: error.message }))
      })
    return () => { active = false }
  }, [fetchKey, estimateTravel])

  // The planner previews the recommended slot in its day agenda until a slot is chosen. Only
  // plain values travel up; the key keeps the parent from updating on every render.
  const previewKey = !findingSlot && recommended
    ? JSON.stringify({
      date: recommended.slot.date, windowStart: recommended.slot.windowStart,
      internalStart: recommended.slot.internalStart, internalEnd: recommended.slot.internalEnd,
      pickupEnd: recommended.slot.pickupEnd, technicianIds: recommended.slot.technicianIds,
      technicianNames: recommended.slot.technicianNames, margin: recommended.slot.margin ?? null,
    })
    : ''
  useEffect(() => {
    onRecommendedChange?.(previewKey ? JSON.parse(previewKey) : null)
  }, [previewKey, onRecommendedChange])

  // The second day travels up only for the slot in the form, the one a proposal sends; its
  // travel minutes go with it. Still pending while its legs are checked with traffic.
  const secondKey = !drivingLoading && formDate && formFits && second
    ? JSON.stringify(second.slot
      ? {
        date: second.slot.date, windowStart: second.slot.windowStart, internalStart: second.slot.internalStart,
        technicianIds: second.slot.technicianIds, technicianNames: second.slot.technicianNames,
        travelMinutes: Object.fromEntries((second.slot.travelLegs ?? [])
          .filter((leg) => Number.isInteger(leg.minutes)).map((leg) => [leg.key, leg.minutes])),
        pending: Boolean(second.slot.travelPending) || [...(second.slot.travelLegs ?? []), ...(second.slot.baselineLegs ?? [])]
          .some((leg) => uncheckedKeys.has(leg.key)),
        firstDate: formDate, reason: second.reason,
      }
      : { firstDate: formDate, date: null, reason: second.reason })
    : ''
  useEffect(() => {
    onSecondChange?.(secondKey ? JSON.parse(secondKey) : null)
  }, [secondKey, onSecondChange])

  // Checked again at the moment it is used: a slot from a screen left open may be in the past.
  const use = (slot) => () => {
    const values = { technicianIds: slot.technicianIds, date: slot.date, windowStart: slot.windowStart, internalStart: slot.internalStart }
    const check = validatePrototypeProposalDraft({
      requestId: request.id, values: { ...values, travelMinutes }, requests, technicians,
    })
    if (!check.isValid || check.pastDue) {
      setExpired(true)
      setNow(new Date())
      return
    }
    setExpired(false)
    // Minutes saved after Google answered here are newer than its answer, so that one stays out.
    onUseSlot(values, (slot.travelLegs ?? []).filter((leg) => isLatestCalculation(traffic, leg.key, storedTravelMinutes))
      .map((leg) => traffic.results[leg.key]).filter(Boolean))
  }
  const anchorTitle = (anchor) => `Next to ${[
    anchor.requestNumber, anchor.community,
    anchor.pickedByCustomer ? 'picked by its customer'
      : anchor.awaitingCustomer ? `awaiting customer (option ${anchor.optionNumber})` : '',
  ].filter(Boolean).join(' · ')}`
  const anchorKey = (anchor) => `${anchor.requestId}-${anchor.optionNumber ?? ''}`
  const deadline = (date) => deadlineLabel({ date, request })
  // Status, the driving it adds when it shares the day, and its margin.
  const fitChips = (slot, sharesDay = true) => {
    const legs = [...(slot.travelLegs ?? []), slot.baselineLeg, ...(slot.baselineLegs ?? [])].filter(Boolean)
    const pending = slot.travelPending || (sharesDay && slot.extraMinutes === null)
      || legs.some((leg) => uncheckedKeys.has(leg.key))
    return (
      <>
        <StatusPill status={fitStatus({ fits: true, travelPending: pending })} />
        {sharesDay && Number.isInteger(slot.extraMinutes) && (
          <Chip size="small" variant="outlined" label={`+${slot.extraMinutes} min driving`} />
        )}
        <MarginChip margin={slot.margin} />
      </>
    )
  }

  // The final days and the earliest time are often the same slot; it is shown only once.
  const isRecommended = (slot) => Boolean(recommended) && (recommended.slot === slot || (
    slot.date === recommended.slot.date && slot.internalStart === recommended.slot.internalStart
    && slot.technicianIds?.join() === recommended.slot.technicianIds.join()))
  const otherNextTo = plan.suggestions.filter((slot) => !isRecommended(slot))
  const otherFinalDays = plan.finalDays && !isRecommended(plan.finalDays) ? plan.finalDays : null
  const otherEarliest = plan.earliest && !isRecommended(plan.earliest) ? plan.earliest : null
  const hasOthers = otherNextTo.length > 0 || otherFinalDays || otherEarliest
  const customerDays = findingSlot ? '' : customerDaysNote(plan)
  const nothingFits = plan.declinedDates.length ? 'No other day has room' : 'No time fits'

  return (
    <Stack spacing={1.5}>
      <Box>
        <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>Suggested slots</Typography>
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>
          Using a slot fills the form below and calculates its travel; nothing is sent or reserved.
        </Typography>
      </Box>
      {expired && (
        <Alert severity="info" variant="outlined" onClose={() => setExpired(false)}>
          That slot is no longer available because its time has passed or the schedule changed. The suggestions were updated.
        </Alert>
      )}
      {customerDays && <Alert severity="info" variant="outlined">{customerDays}</Alert>}
      {findingSlot ? (
        <RecommendedSlot>
          <Stack direction="row" spacing={1.5} role="status" sx={{ alignItems: 'center', py: 1 }}>
            <CircularProgress size={22} aria-hidden />
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              {drivingLoading
                ? 'Finding the best slot: checking driving miles with Google Maps…'
                : 'Finding the best slot: comparing nearby visits, the final days and the earliest time…'}
            </Typography>
          </Stack>
        </RecommendedSlot>
      ) : recommended ? (
        <RecommendedSlot>
          <Fade in timeout={300}>
            <Stack spacing={1}>
              <Box>
                <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>
                  {formatWeekdayDate(recommended.slot.date)} · {recommended.slot.windowLabel} window
                </Typography>
                <Typography variant="body2">
                  Work {formatTime(recommended.slot.internalStart)}–{formatTime(recommended.slot.internalEnd)}
                  {' · '}{recommended.slot.technicianNames.join(', ')}
                </Typography>
                {deadline(recommended.slot.date) && (
                  <Typography variant="caption" sx={{ color: 'text.secondary' }} component="div">{deadline(recommended.slot.date)}</Typography>
                )}
              </Box>
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>{recommended.reason}</Typography>
              {slotWarning(recommended.slot) && <Typography variant="caption" sx={{ color: (theme) => labelColor(theme, 'warning') }}>{slotWarning(recommended.slot)}</Typography>}
              <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                {fitChips(recommended.slot, recommended.sharesDay)}
              </Stack>
              {Number.isInteger(recommended.slot.margin) && (
                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                  {delayMarginSentence(recommended.slot.margin)}
                </Typography>
              )}
              <Button variant="contained" onClick={use(recommended.slot)} sx={{ alignSelf: 'flex-start' }}>Use this slot</Button>
            </Stack>
          </Fade>
        </RecommendedSlot>
      ) : (
        <Alert severity="warning" variant="outlined">
          {plan.overdue
            ? `${nothingFits} in the next ${proposalSuggestionSearchBusinessDays} business days for the active technicians.`
            : `${nothingFits} before the due date${request.dueOn ? ` (${formatWeekdayDate(request.dueOn)})` : ''} for the active technicians.`}
          {' '}Check their agendas below or plan it by hand.
        </Alert>
      )}
      {showSecondDay && firstOption && second && (
        <Stack spacing={1}>
          <Box>
            <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>Second day for the customer</Typography>
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              A proposal offers two days so the customer can choose. This one goes with{' '}
              {formatWeekdayDate(firstOption.date)}, {firstOption.label}. {second.slot && second.reason}
            </Typography>
          </Box>
          {second.slot ? (
            <SlotRow title={secondDayTitles[second.kind]} detail={slotDetail(second.slot)}
              deadline={deadline(second.slot.date)} warning={slotWarning(second.slot)}
              chips={fitChips(second.slot, second.slot.sharesDay ?? false)} />
          ) : (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>{second.reason}</Typography>
          )}
        </Stack>
      )}
      {fetchKey && !findingSlot && <Typography variant="caption" sx={{ color: 'text.secondary' }}>Checking traffic for the suggested slots…</Typography>}
      {traffic.error && (
        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography variant="caption" sx={{ color: (theme) => labelColor(theme, 'warning') }}>Traffic could not be checked: {traffic.error}</Typography>
          {/* Each leg is asked once, so the ones that failed are asked again only from here. */}
          <Button size="small" onClick={() => setTraffic((current) => ({ ...current, attempted: [], error: '' }))}>Retry</Button>
        </Stack>
      )}
      {!findingSlot && hasOthers && (
        <Stack spacing={1}>
          <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 700 }}>Other options</Typography>
          {otherNextTo.map((slot) => (slot.fits ? (
            <SlotRow key={anchorKey(slot.anchor)} title={anchorTitle(slot.anchor)} detail={slotDetail(slot)}
              deadline={deadline(slot.date)} warning={slotWarning(slot)} chips={fitChips(slot)} onUse={use(slot)} />
          ) : (
            <SlotRow key={anchorKey(slot.anchor)} title={anchorTitle(slot.anchor)}
              detail={[formatWeekdayDate(slot.anchor.date), slot.anchor.technicianNames?.join(', ')].filter(Boolean).join(' · ')}
              warning="No time fits next to it with the same technician."
              chips={<StatusPill status="DOESNT_FIT" />} />
          )))}
          {otherFinalDays && (
            <SlotRow title="Final days" detail={slotDetail(otherFinalDays)} deadline={deadline(otherFinalDays.date)}
              warning={slotWarning(otherFinalDays)} chips={fitChips(otherFinalDays, otherFinalDays.sharesDay)} onUse={use(otherFinalDays)} />
          )}
          {otherEarliest && (
            <SlotRow title="Earliest available" detail={slotDetail(otherEarliest)} deadline={deadline(otherEarliest.date)}
              warning={slotWarning(otherEarliest)} chips={fitChips(otherEarliest, false)} onUse={use(otherEarliest)} />
          )}
        </Stack>
      )}
      <Typography variant="caption" sx={{ color: 'text.secondary' }}>
        Suggestions start {proposalSuggestionLeadBusinessDays} business days from today so the customer can answer, or on
        the due date when it is sooner. Order: a day the customer asked for, next to a nearby scheduled visit or a day held for a proposal
        before the due date, then the final days from the due date back, then the earliest time. Days the customer declined are left out. Margin is how late a visit can start and still finish inside its
        customer window.
      </Typography>
    </Stack>
  )
}
