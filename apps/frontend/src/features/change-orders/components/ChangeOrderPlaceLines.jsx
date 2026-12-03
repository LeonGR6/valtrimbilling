import { memo, useCallback, useEffect, useRef, useState } from 'react'
import {
  Alert,
  Box,
  Button,
  IconButton,
  InputAdornment,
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
import { maxPlaceLength } from '../data/changeOrders.js'
import { EVENT_STATUS, OWN_EVENT, isCalendarEvent } from '../utils/calendarEvents.js'
import { placeLotHint } from '../utils/coverage.js'
import { phaseOptions, placeEventLine } from '../utils/eventText.js'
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
import { EventSelect, PhaseSelect } from './ChangeOrderEventParts.jsx'
import PriceField from './ChangeOrderPriceField.jsx'

// The color of what the Calendar says about a line's event (the words say it too), as on a Lot.
const EVENT_TEXT_COLORS = {
  [EVENT_STATUS.AVAILABLE]: 'success.main',
  [EVENT_STATUS.TOO_CLOSE]: 'warning.main',
  [EVENT_STATUS.PASSED]: 'error.main',
  [EVENT_STATUS.NO_PHASE]: 'error.main',
}

const dollarAdornment = { startAdornment: <InputAdornment position="start">$</InputAdornment> }

/**
 * One line; it only draws again when its own place, Scope, Amount or event changes, so a long list stays
 * quick. `eventInfo` is what its Calendar event cell shows, as text ('' when the event is not chosen here).
 */
const PlaceRow = memo(function PlaceRow({
  place, index, autoFocus, warning, covered, targets: targetsText, eventInfo, onChange, onRemove, onUseLot, onEvent,
}) {
  const targets = JSON.parse(targetsText)
  const event = eventInfo ? JSON.parse(eventInfo) : null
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
              ) : undefined}
              slotProps={{
                formHelperText: { component: 'div', sx: { color: 'warning.dark', mx: 0 } },
                htmlInput: {
                  maxLength: maxPlaceLength,
                  'aria-label': `Place, line without a lot ${index + 1}`,
                },
              }}
            />
          </TableCell>
          {event && (
            <TableCell sx={{ py: 1 }}>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
                <EventSelect
                  value={event.event}
                  minWidth={150}
                  onChange={(value) => onEvent(place.id, value)}
                  label={`Calendar event, line without a lot ${index + 1}`}
                />
                {event.event !== OWN_EVENT && (
                  <PhaseSelect
                    value={event.phaseId}
                    options={event.options}
                    minWidth={150}
                    onChange={(phaseId) => onChange(place.id, { phaseId })}
                    label={`Phase / Building of the event, line without a lot ${index + 1}`}
                  />
                )}
              </Box>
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

const NO_RECORDS = []

/**
 * What choosing `event` changes on a line without a Lot: EXT, DM or HW keeps the Phase / Building the line
 * had, or takes the only one the Job has (`records`); an event of its own has no Phase.
 */
function eventChange(place, event, records) {
  if (!isCalendarEvent(event)) return { event: OWN_EVENT, phaseId: '' }
  return { event, phaseId: place.phaseId || (records.length === 1 ? records[0].id : '') }
}

/**
 * Lines that are not on a Lot of the Job yet: a place (the Sales Office, a restroom, the Design Center) or
 * Lots that are not in a Sequence Sheet yet. Each one says where in words and has a Scope of Work and Amount
 * of its own; the defaults of the order are only for Lots. Several can be added at once: a number of empty
 * lines, or a range of Lots ("12-20") that makes one line "Lot 12" ... "Lot 20".
 *
 * With `calendar` (`{ records, evaluations, events, loading, error }`: the Phases / Buildings of the Job as
 * `listEventRecords`, each line as `evaluatePlaces` and the events the database read) each line also chooses
 * its Calendar event, like a Lot: EXT, DM or HW of a Phase / Building of the Job, or an event of its own.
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
  const records = calendar?.records ?? NO_RECORDS
  const latest = useRef({ places, onChange, onUseLot, records })
  useEffect(() => {
    latest.current = { places, onChange, onUseLot, records }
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
  // EXT, DM or HW keeps the Phase / Building the line had, or takes the only one the Job has; an event of
  // its own has no Phase.
  const handleEvent = useCallback((id, event) => {
    const current = latest.current
    current.onChange(current.places.map((place) => (
      place.id === id ? { ...place, ...eventChange(place, event, current.records) } : place
    )))
  }, [])

  // What each line's Calendar event cell shows. It travels as text, like the hints, so a row only draws again
  // when its own event changes. The Phases / Buildings are listed once per event (EXT, DM, HW).
  const eventReady = Boolean(calendar) && !calendar.loading && !calendar.error
  const optionsByEvent = new Map()
  const optionsFor = (event) => {
    if (!optionsByEvent.has(event)) {
      optionsByEvent.set(event, eventReady
        ? phaseOptions(records, event, calendar.events ?? [])
        : records.map((record) => ({ id: record.id, label: record.label, note: '' })))
    }
    return optionsByEvent.get(event)
  }
  const evaluationOf = new Map((calendar?.evaluations ?? []).map((item) => [item.place.id, item]))
  const eventInfoOf = (place) => {
    if (!calendar) return ''
    const item = evaluationOf.get(place.id)
    const event = item?.event ?? OWN_EVENT
    const options = event === OWN_EVENT ? [] : [...optionsFor(event)]
    // A tie saved with a Phase that is no longer on the Sequence Sheet still shows what it is tied to.
    if (item?.kept && item.phaseId && !options.some((option) => option.id === item.phaseId)) {
      options.push({ id: item.phaseId, label: 'A Phase no longer on the Sequence Sheet', note: '' })
    }
    return JSON.stringify({
      event,
      phaseId: item?.phaseId ?? '',
      options,
      text: item && (eventReady || item.status === EVENT_STATUS.OWN || item.status === EVENT_STATUS.NO_PHASE)
        ? placeEventLine(item)
        : '',
      color: item?.kept ? 'info.main' : EVENT_TEXT_COLORS[item?.status] ?? 'text.secondary',
    })
  }

  // Every line at once: the event they all share ('' when they differ) and, with EXT, DM or HW, their Phase.
  const chosen = (calendar?.evaluations ?? []).map((item) => item.event)
  const sharedEvent = chosen.length > 0 && chosen.every((event) => event === chosen[0]) ? chosen[0] : ''
  const phases = (calendar?.evaluations ?? []).map((item) => item.phaseId)
  const sharedPhase = phases.length > 0 && phases.every((phaseId) => phaseId === phases[0]) ? phases[0] : ''
  const setEveryEvent = (event) => onChange(places.map((place) => ({ ...place, ...eventChange(place, event, records) })))
  const setEveryPhase = (phaseId) => onChange(places.map((place) => (
    isCalendarEvent(place.event) ? { ...place, phaseId } : place
  )))
  const linkedCount = (calendar?.evaluations ?? []).filter((item) => item.linked).length
  const choosing = chosen.some((event) => event !== OWN_EVENT)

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
            {calendar.loading && choosing ? 'Reading the Calendar…'
              : calendar.error && choosing ? 'The Calendar could not be read: set these lines to Own CO event to go on without it.'
                : choosing
                  ? `${linkedCount} of ${places.length} ${places.length === 1 ? 'line' : 'lines'} charged with a Calendar event`
                  : 'Each line gets an event of its own, unless you choose EXT, DM or HW of a Phase / Building.'}
            {!calendar.loading && !calendar.error && choosing && places.length - linkedCount > 0 && (
              <Typography component="span" variant="body2" color="text.secondary" fontWeight={400}>
                {' '}· {places.length - linkedCount} will need an event of {places.length - linkedCount === 1 ? 'its' : 'their'} own
              </Typography>
            )}
          </Typography>
          {places.length > 1 && (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
              <Typography variant="caption" color="text.secondary">Event of all {places.length} lines</Typography>
              <EventSelect value={sharedEvent} mixed onChange={setEveryEvent} label="Calendar event of every line without a lot" />
              {isCalendarEvent(sharedEvent) && (
                <PhaseSelect
                  value={sharedPhase}
                  options={optionsFor(sharedEvent)}
                  mixed={!sharedPhase && phases.some(Boolean)}
                  onChange={setEveryPhase}
                  label="Phase / Building of the event of every line without a lot"
                />
              )}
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
          <Table size="small" aria-label="Lines without a lot" sx={{ minWidth: calendar ? 900 : 680 }}>
            <TableHead>
              <TableRow>
                <TableCell sx={{ width: calendar ? 190 : 220 }}>Place</TableCell>
                {calendar && <TableCell sx={{ width: 330 }}>Calendar event</TableCell>}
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
                  onChange={handleChange}
                  onRemove={handleRemove}
                  onUseLot={handleUseLot}
                  onEvent={handleEvent}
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
