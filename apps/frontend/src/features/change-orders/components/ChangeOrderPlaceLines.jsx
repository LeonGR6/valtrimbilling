import { memo, useCallback, useEffect, useRef, useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Checkbox,
  IconButton,
  InputAdornment,
  MenuItem,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'

import { parseLotRange } from '../../sequence-sheets/utils/lotRange.js'
import { formatPhaseBuilding } from '../../sequence-sheets/utils/phaseBuildingCodes.js'
import { maxPlaceLength } from '../data/changeOrders.js'
import { EVENT_STATUS, OWN_EVENT, isCalendarEvent } from '../utils/calendarEvents.js'
import { placeLotHint } from '../utils/coverage.js'
import { placeEventLine } from '../utils/eventText.js'
import {
  MAX_BULK_PLACE_LINES,
  addPlaceLine,
  addPlaceLines,
  addPlaceLinesForLots,
  removePlaceLine,
  sanitizePriceInput,
  settlePriceText,
  updatePlaceLine,
} from '../utils/pricing.js'
import { EventSelect } from './ChangeOrderEventParts.jsx'
import PriceField from './ChangeOrderPriceField.jsx'

const NO_PLANS = []

// The color of what a line's event means (the words say it too).
const EVENT_TEXT_COLORS = {
  [EVENT_STATUS.SAVED]: 'info.main',
}

const dollarAdornment = { startAdornment: <InputAdornment position="start">$</InputAdornment> }

/**
 * One line; it only draws again when its own place, Scope, Amount or event changes, so a long list stays
 * quick. `eventInfo` is what its Calendar event cell shows, as text ('' when the event is not chosen here).
 */
const PlaceRow = memo(function PlaceRow({
  place, index, autoFocus, warning, covered, targets: targetsText, eventInfo, plans, onChange, onRemove, onUseLot, onEvent,
  onPastLot, canMarkPastLots,
}) {
  const targets = JSON.parse(targetsText)
  const event = eventInfo ? JSON.parse(eventInfo) : null
  // The Phase and Building the builder's PO prints for the Lot the line names.
  const where = formatPhaseBuilding(place.phase ?? '', place.building ?? '')
  // The Plan: one of the Job, or the code as the PO printed it when the Job has none like it.
  const printedOnly = !place.planId && Boolean(place.plan)
  const planValue = place.planId ? String(place.planId) : printedOnly ? PRINTED_PLAN : ''
  return (
        <TableRow hover>
          <TableCell sx={{ py: 1 }}>
            <TextField
              fullWidth
              size="small"
              placeholder="Sales Office"
              value={place.location}
              autoFocus={autoFocus}
              onChange={(event) => onChange(place.id, { location: event.target.value })}
              helperText={warning ? (
                <>
                  {where && <Box component="span" sx={{ display: 'block', color: 'text.secondary' }}>{where}</Box>}
                  {warning}
                  {(targets.length > 0 || covered) && (
                    <Box component="span" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mt: 0.5 }}>
                      {targets.map((target) => (
                        <Button
                          key={target.lotId}
                          size="small"
                          variant="outlined"
                          color="warning"
                          sx={{ py: 0, textTransform: 'none' }}
                          onClick={() => onUseLot(place.id, target.lotId)}
                        >
                          {`Make it a line of ${target.label}`}
                        </Button>
                      ))}
                      {covered && (
                        <Button
                          size="small"
                          variant="outlined"
                          color="warning"
                          sx={{ py: 0, textTransform: 'none' }}
                          onClick={() => onRemove(place.id)}
                        >
                          Remove this line
                        </Button>
                      )}
                    </Box>
                  )}
                </>
              ) : (where || undefined)}
              slotProps={{
                formHelperText: { component: 'div', sx: { color: warning ? 'warning.dark' : 'text.secondary', mx: 0 } },
                htmlInput: {
                  maxLength: maxPlaceLength,
                  'aria-label': `Place, line without a lot ${index + 1}`,
                },
              }}
            />
          </TableCell>
          <TableCell sx={{ py: 1 }}>
            <TextField
              select
              fullWidth
              size="small"
              value={planValue}
              onChange={(change) => {
                const chosen = plans.find((plan) => String(plan.id) === change.target.value)
                if (chosen) onChange(place.id, { planId: String(chosen.id), plan: chosen.code })
                else if (change.target.value === '') onChange(place.id, { planId: '', plan: '' })
              }}
              slotProps={{
                select: { displayEmpty: true },
                htmlInput: { 'aria-label': `Plan, line without a lot ${index + 1}` },
              }}
            >
              <MenuItem value=""><Box component="span" sx={{ color: 'text.secondary' }}>No Plan</Box></MenuItem>
              {printedOnly && (
                <MenuItem value={PRINTED_PLAN}>{`${place.plan} (as printed)`}</MenuItem>
              )}
              {plans.map((plan) => (
                <MenuItem key={plan.id} value={String(plan.id)}>{`Plan ${plan.code}`}</MenuItem>
              ))}
            </TextField>
          </TableCell>
          {canMarkPastLots && (
          <TableCell padding="checkbox" align="center">
            <Tooltip title={PAST_LOT_HINT}>
              <Checkbox
                size="small"
                color="secondary"
                checked={Boolean(place.pastLot)}
                onChange={(change) => onPastLot(place.id, change.target.checked)}
                slotProps={{ input: { 'aria-label': `Past Lot, line without a lot ${index + 1}` } }}
              />
            </Tooltip>
          </TableCell>
          )}
          {event && (
            <TableCell sx={{ py: 1 }}>
              {place.pastLot ? (
                <Typography variant="body2" fontWeight={700} color="secondary.main">Past Lot · no event</Typography>
              ) : (
                <EventSelect
                  value={event.event}
                  minWidth={150}
                  onChange={(value) => onEvent(place.id, value)}
                  label={`Calendar event, line without a lot ${index + 1}`}
                />
              )}
              {event.text && (
                <Typography variant="caption" component="p" sx={{ m: 0, mt: 0.5, color: event.color }}>
                  {event.text}
                </Typography>
              )}
            </TableCell>
          )}
          <TableCell sx={{ py: 1 }}>
            <TextField
              fullWidth
              multiline
              maxRows={4}
              size="small"
              placeholder="Scope of Work"
              value={place.scope}
              onChange={(event) => onChange(place.id, { scope: event.target.value })}
              slotProps={{
                htmlInput: { 'aria-label': `Scope of Work, line without a lot ${index + 1}` },
              }}
            />
          </TableCell>
          <TableCell sx={{ py: 1 }}>
            <PriceField
              fullWidth
              size="small"
              placeholder="0.00"
              value={place.amount}
              onChange={(event) => onChange(place.id, {
                amount: sanitizePriceInput(event.target.value),
              })}
              onBlur={() => {
                const settled = settlePriceText(place.amount)
                if (settled !== place.amount) onChange(place.id, { amount: settled })
              }}
              slotProps={{
                input: dollarAdornment,
                htmlInput: { 'aria-label': `Amount, line without a lot ${index + 1}` },
              }}
            />
          </TableCell>
          <TableCell padding="checkbox">
            <Tooltip title="Take the line off the order">
              <IconButton
                size="small"
                aria-label={`Remove line without a lot ${index + 1}`}
                onClick={() => onRemove(place.id)}
              >
                <DeleteOutlineRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </TableCell>
        </TableRow>

  )
})

// What a Past Lot is, on its box.
const PAST_LOT_HINT = 'Past Lot: a Lot built in the past that no Package will bill. It needs no event, and once the '
  + 'Extra / CO is approved Draw & Invoice suggests invoicing it.'

// The value of the Plan box when the line keeps a Plan the Job does not have, as the PO printed it.
const PRINTED_PLAN = '__printed'

/** What choosing `event` changes on a line without a Lot: EXT, DM or HW, or an event of its own. */
function eventChange(event) {
  return { event: isCalendarEvent(event) ? event : OWN_EVENT }
}

/**
 * Lines that are not on a Lot of the Job yet: a place (the Sales Office, a restroom, the Design Center) or
 * Lots that are not in a Sequence Sheet yet. Each one says where in words and has a Scope of Work and Amount
 * of its own; the defaults of the order are only for Lots. Several can be added at once: a number of empty
 * lines, or a range of Lots ("12-20") that makes one line "Lot 12" ... "Lot 20".
 *
 * With `calendar` (`{ evaluations }`: each line as `evaluatePlaces`) each line also chooses its event: EXT, DM or
 * HW, kept with the line (which event of the Lot it names the work goes with), or an event of its own.
 *
 * Each line can say the Plan of the Lot it names (`plans`: the active Plans of the Job); a line filled from the
 * builder's PO comes with it, and with the Phase and Building the PO prints, shown under its place.
 *
 * A line can be a Past Lot (`place.pastLot`): a Lot built in the past that no Package will bill. It goes with no
 * event (the one chosen stays, unused, in case it is unmarked) and Draw & Invoice suggests invoicing it. It is only
 * marked while the Extra / CO is created (`canMarkPastLots`); editing one keeps what it was saved with.
 */
export default function ChangeOrderPlaceLines({
  places,
  canAdd,
  onChange,
  jobLots = [],
  coveredLotIds = new Set(),
  canUseLot = false,
  onUseLot = () => {},
  calendar = null,
  plans = NO_PLANS,
  canMarkPastLots = false,
}) {
  // The line just added takes the cursor so the person can type its place right away.
  const [addedId, setAddedId] = useState(null)

  const handleAdd = () => {
    const next = addPlaceLine(places)
    setAddedId(next[next.length - 1].id)
    onChange(next)
  }
  const [bulk, setBulk] = useState(null) // null | 'count' | 'range'
  const [typed, setTyped] = useState('')
  const [bulkMessage, setBulkMessage] = useState({ severity: 'error', text: '' })

  const closeBulk = () => {
    setBulk(null)
    setTyped('')
    setBulkMessage({ severity: 'error', text: '' })
  }
  const applyBulk = () => {
    if (bulk === 'count') {
      const count = Number(typed)
      if (!Number.isInteger(count) || count < 1 || count > MAX_BULK_PLACE_LINES) {
        setBulkMessage({ severity: 'error', text: `Enter a number from 1 to ${MAX_BULK_PLACE_LINES}.` })
        return
      }
      const next = addPlaceLines(places, count)
      setAddedId(next[places.length].id)
      onChange(next)
      closeBulk()
      return
    }
    const parsed = parseLotRange(typed, MAX_BULK_PLACE_LINES * 5)
    if (!parsed.success) {
      setBulkMessage({ severity: 'error', text: parsed.error })
      return
    }
    const result = addPlaceLinesForLots(places, parsed.lotNumbers)
    if (result.added === 0) {
      setBulkMessage({ severity: 'error', text: 'Those Lots already have a line.' })
      return
    }
    setAddedId(result.places[places.length].id)
    onChange(result.places)
    if (result.skipped.length > 0 || result.tooMany) {
      setTyped('')
      setBulk(null)
      setBulkMessage({
        severity: 'info',
        text: [
          result.skipped.length > 0 && `Lot ${result.skipped.join(', ')} already had a line.`,
          result.tooMany && `Only the first ${MAX_BULK_PLACE_LINES} were added.`,
        ].filter(Boolean).join(' '),
      })
      return
    }
    closeBulk()
  }

  // Stable handlers (reading the latest lines from a ref) so the rows that did not change are not drawn again.
  const latest = useRef({ places, onChange, onUseLot })
  useEffect(() => {
    latest.current = { places, onChange, onUseLot }
  })
  const handleChange = useCallback(
    (id, changes) => latest.current.onChange(updatePlaceLine(latest.current.places, id, changes)),
    [],
  )
  const handleUseLot = useCallback((id, lotId) => latest.current.onUseLot(id, lotId), [])
  const handleRemove = useCallback(
    (id) => latest.current.onChange(removePlaceLine(latest.current.places, id)),
    [],
  )
  const handlePastLot = useCallback(
    (id, pastLot) => latest.current.onChange(updatePlaceLine(latest.current.places, id, { pastLot })),
    [],
  )
  const handleEvent = useCallback((id, event) => {
    const current = latest.current
    current.onChange(current.places.map((place) => (
      place.id === id ? { ...place, ...eventChange(event) } : place
    )))
  }, [])

  // What each line's event cell shows. It travels as text, like the hints, so a row only draws again when its
  // own event changes.
  const evaluationOf = new Map((calendar?.evaluations ?? []).map((item) => [item.place.id, item]))
  const eventInfoOf = (place) => {
    if (!calendar) return ''
    const item = evaluationOf.get(place.id)
    return JSON.stringify({
      event: item?.event ?? OWN_EVENT,
      text: item ? placeEventLine(item) : '',
      color: EVENT_TEXT_COLORS[item?.status] ?? 'text.secondary',
    })
  }

  // Every line at once: the event they all share ('' when they differ). A Past Lot has none, so it is left out.
  const scheduled = (calendar?.evaluations ?? []).filter((item) => !item.pastLot)
  const chosen = scheduled.map((item) => item.event)
  const sharedEvent = chosen.length > 0 && chosen.every((event) => event === chosen[0]) ? chosen[0] : ''
  const setEveryEvent = (event) => onChange(places.map((place) => (
    place.pastLot ? place : { ...place, ...eventChange(event) }
  )))
  const linkedCount = scheduled.filter((item) => item.linked).length
  const choosing = chosen.some((event) => event !== OWN_EVENT)
  const pastCount = places.filter((place) => place.pastLot).length
  const eventLines = places.length - pastCount
  const setEveryPastLot = (pastLot) => onChange(places.map((place) => ({ ...place, pastLot })))

  // A place named like a Lot of the Job. The targets travel as text so a row only draws again when its own hint changes.
  const hints = new Map()
  for (const place of places) {
    const hint = placeLotHint(place.location, jobLots, coveredLotIds, { canAdd: canUseLot })
    if (hint) hints.set(place.id, hint)
  }

  return (
    <Box sx={{ mt: 3, pt: 3, borderTop: 1, borderColor: 'divider' }}>
      <Typography variant="subtitle2" component="h3" fontWeight={700} sx={{ mb: 0.5 }}>
        Other lines (not on a lot of the Job yet)
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5, maxWidth: 720 }}>
        For work that is not on a lot of the Job, such as the Sales Office or a restroom, or for Lots that are
        not in a Sequence Sheet yet.
        {canMarkPastLots && ' Tick Past Lot for a Lot built in the past that no Package will bill: Draw & Invoice suggests invoicing it.'}
      </Typography>
      {bulkMessage.text && bulk === null && (
        <Alert severity={bulkMessage.severity} onClose={closeBulk} sx={{ mb: 1.5 }}>{bulkMessage.text}</Alert>
      )}

      {calendar && places.length > 0 && (
        <Box
          sx={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 1,
            mb: 1.5,
          }}
        >
          <Typography variant="body2" fontWeight={600} role="status" aria-live="polite" sx={{ minWidth: 0 }}>
            {eventLines === 0
              ? `Every line is a Past Lot: none needs an event.`
              : choosing
                ? `${linkedCount} of ${eventLines} ${eventLines === 1 ? 'line goes' : 'lines go'} with EXT, DM or HW`
                : 'Each line gets an event of its own, unless you choose EXT, DM or HW.'}
            {choosing && eventLines - linkedCount > 0 && (
              <Typography component="span" variant="body2" color="text.secondary" fontWeight={400}>
                {' '}· {eventLines - linkedCount} will need an event of {eventLines - linkedCount === 1 ? 'its' : 'their'} own
              </Typography>
            )}
            {pastCount > 0 && eventLines > 0 && (
              <Typography component="span" variant="body2" color="secondary.main" fontWeight={600}>
                {' '}· {pastCount} Past {pastCount === 1 ? 'Lot' : 'Lots'}, no event
              </Typography>
            )}
          </Typography>
          {eventLines > 1 && (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
              <Typography variant="caption" color="text.secondary">
                Event of all {eventLines} lines{pastCount > 0 ? ' that are not Past Lots' : ''}
              </Typography>
              <EventSelect value={sharedEvent} mixed onChange={setEveryEvent} label="Calendar event of every line without a lot" />
            </Box>
          )}
        </Box>
      )}

      {places.length > 0 && (
        <Box
          sx={{
            overflow: 'auto',
            border: 1,
            borderColor: 'divider',
            borderRadius: 1.5,
            mb: 1.5,
          }}
        >
          <Table
            size="small"
            aria-label="Lines without a lot"
            sx={{ minWidth: (calendar ? 1050 : 830) + (canMarkPastLots ? 80 : 0) }}
          >
            <TableHead>
              <TableRow>
                <TableCell sx={{ width: calendar ? 190 : 220 }}>Place</TableCell>
                <TableCell sx={{ width: 150 }}>Plan</TableCell>
                {canMarkPastLots && (
                <TableCell padding="checkbox" align="center" sx={{ whiteSpace: 'nowrap', px: 1 }}>
                  <Tooltip title={PAST_LOT_HINT}>
                    <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center' }}>
                      <Checkbox
                        size="small"
                        color="secondary"
                        checked={pastCount > 0 && pastCount === places.length}
                        indeterminate={pastCount > 0 && pastCount < places.length}
                        onChange={(change) => setEveryPastLot(change.target.checked)}
                        slotProps={{ input: { 'aria-label': 'Every line without a lot is a Past Lot' } }}
                      />
                      Past Lot
                    </Box>
                  </Tooltip>
                </TableCell>
                )}
                {calendar && <TableCell sx={{ width: 300 }}>Calendar event</TableCell>}
                <TableCell sx={{ minWidth: calendar ? 220 : 260 }}>Scope of Work</TableCell>
                <TableCell sx={{ width: 140 }}>Amount</TableCell>
                <TableCell padding="checkbox" />
              </TableRow>
            </TableHead>
            <TableBody>
              {places.map((place, index) => (
                <PlaceRow
                  key={place.id}
                  place={place}
                  index={index}
                  autoFocus={place.id === addedId}
                  warning={hints.get(place.id)?.message ?? ''}
                  covered={Boolean(hints.get(place.id)?.covered)}
                  targets={hints.has(place.id) ? JSON.stringify(hints.get(place.id).targets) : '[]'}
                  eventInfo={eventInfoOf(place)}
                  plans={plans}
                  onChange={handleChange}
                  onRemove={handleRemove}
                  onUseLot={handleUseLot}
                  onEvent={handleEvent}
                  onPastLot={handlePastLot}
                  canMarkPastLots={canMarkPastLots}
                />
              ))}
            </TableBody>
          </Table>
        </Box>
      )}

      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
        <Tooltip title={canAdd ? '' : 'Choose the Job first'}>
          <span>
            <Button
              size="small"
              variant="outlined"
              startIcon={<AddRoundedIcon />}
              disabled={!canAdd}
              onClick={handleAdd}
              sx={{ borderStyle: 'dashed' }}
            >
              {places.length === 0 ? 'Add a line' : 'Add another line'}
            </Button>
          </span>
        </Tooltip>
        <Button
          size="small"
          variant="outlined"
          disabled={!canAdd}
          onClick={() => { setBulk('count'); setTyped(''); setBulkMessage({ severity: 'error', text: '' }) }}
          sx={{ borderStyle: 'dashed' }}
        >
          Add several lines
        </Button>
        <Button
          size="small"
          variant="outlined"
          disabled={!canAdd}
          onClick={() => { setBulk('range'); setTyped(''); setBulkMessage({ severity: 'error', text: '' }) }}
          sx={{ borderStyle: 'dashed' }}
        >
          Add a range of lots
        </Button>
      </Box>

      {bulk && (
        <Box
          component="form"
          onSubmit={(event) => { event.preventDefault(); applyBulk() }}
          noValidate
          sx={{ mt: 1.5, display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'flex-start' }}
        >
          <TextField
            autoFocus
            size="small"
            label={bulk === 'count' ? 'How many lines' : 'Lots'}
            placeholder={bulk === 'count' ? '5' : '12-20, 25'}
            value={typed}
            onChange={(event) => { setTyped(event.target.value); setBulkMessage({ severity: 'error', text: '' }) }}
            error={Boolean(bulkMessage.text)}
            helperText={bulkMessage.text || (bulk === 'count'
              ? 'That many empty lines to fill in.'
              : 'A lot such as 12 or 12A, or a range such as 12-20. One line "Lot 12" ... "Lot 20" each.')}
            sx={{ width: { xs: '100%', sm: 320 } }}
            slotProps={{ htmlInput: { inputMode: bulk === 'count' ? 'numeric' : 'text', 'aria-label': bulk === 'count' ? 'Number of lines to add' : 'Lots to add as lines' } }}
          />
          <Button type="submit" variant="contained" disableElevation sx={{ mt: 0.25 }}>Add</Button>
          <Button color="inherit" onClick={closeBulk} sx={{ mt: 0.25 }}>Cancel</Button>
        </Box>
      )}
    </Box>
  )
}
