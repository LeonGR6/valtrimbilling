import { useMemo, useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Radio,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import EventRoundedIcon from '@mui/icons-material/EventRounded'
import EventRepeatRoundedIcon from '@mui/icons-material/EventRepeatRounded'

import DateField from '../../../components/common/DateField.jsx'
import {
  EVENT_MODES,
  OTHER_LINES_LABEL,
  describeEventLots,
  eachLineProblems,
  eventProblems,
  formatEventDay,
  isOtherLine,
  lineLabel,
  maxEventNoteLength,
  todayKey,
  confirmedChanged,
  toCreateEventRpc,
  toCreateEventsRpc,
  toUpdateEventRpc,
} from '../services/changeOrderEventRecord.js'
import {
  createChangeOrderEvent,
  createChangeOrderEvents,
  setChangeOrderEventConfirmed,
  updateChangeOrderEvent,
} from '../services/changeOrderRepository.js'
import { ConfirmedCheckbox } from '../../calendar/components/ProductionFormControls.jsx'

// The lines without a Lot are one group of their own, after the Phases / Buildings.
const placeLabel = (line) => (isOtherLine(line) ? OTHER_LINES_LABEL : [
  line.phase && `Phase ${line.phase}`,
  line.building && `Building ${line.building}`,
].filter(Boolean).join(', ') || 'Lots')

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** The date as the Calendar will show it: a calendar leaf with the month, the day and how far away it is. */
export function DateLeaf({ date, today }) {
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00`) : null
  const valid = parsed && !Number.isNaN(parsed.getTime())
  const days = valid ? Math.round((parsed - new Date(`${today}T00:00:00`)) / 86400000) : null
  const past = valid && days < 0
  const distance = !valid ? '' : days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days > 1 ? `In ${days} days` : 'Already passed'

  return (
    <Box
      role="status"
      aria-live="polite"
      sx={{ display: 'flex', alignItems: 'center', gap: 1.5, minWidth: 0 }}
    >
      <Box
        aria-hidden
        sx={{
          width: 64,
          flex: 'none',
          borderRadius: 1.5,
          overflow: 'hidden',
          border: 1,
          borderColor: valid ? (past ? 'error.main' : 'primary.main') : 'divider',
          borderStyle: valid ? 'solid' : 'dashed',
          textAlign: 'center',
          bgcolor: 'background.paper',
        }}
      >
        <Box
          sx={{
            py: 0.25,
            bgcolor: valid ? (past ? 'error.main' : 'primary.main') : 'action.hover',
            color: valid ? 'common.white' : 'text.disabled',
            fontSize: 11,
            fontWeight: 700,
            letterSpacing: 0.6,
          }}
        >
          {valid ? MONTHS[parsed.getMonth()] : '—'}
        </Box>
        <Box sx={{ py: 0.5, fontSize: 28, fontWeight: 700, lineHeight: 1.1, color: valid ? 'text.primary' : 'text.disabled' }}>
          {valid ? parsed.getDate() : '··'}
        </Box>
      </Box>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {valid ? WEEKDAYS[parsed.getDay()] : 'No date yet'}
        </Typography>
        <Typography variant="caption" color={past ? 'error' : 'textSecondary'}>
          {valid ? distance : 'It shows here once you pick it'}
        </Typography>
      </Box>
    </Box>
  )
}

/**
 * What can go in the event: the Lots, by Phase / Building, and the lines without a Lot ("Other lines"), each
 * group with a box for all of it.
 */
function LotPicker({ lines, chosen, onChange, error }) {
  const places = useMemo(() => {
    const byPlace = new Map()
    for (const line of [...lines.filter((item) => !isOtherLine(item)), ...lines.filter(isOtherLine)]) {
      const label = placeLabel(line)
      if (!byPlace.has(label)) byPlace.set(label, [])
      byPlace.get(label).push(line)
    }
    return [...byPlace.entries()]
  }, [lines])
  const hasOther = lines.some(isOtherLine)

  const toggle = (ids, on) => {
    const next = new Set(chosen)
    for (const id of ids) {
      if (on) next.add(id)
      else next.delete(id)
    }
    onChange(next)
  }

  return (
    <Box component="fieldset" sx={{ m: 0, p: 0, border: 0, minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1, mb: 0.75 }}>
        <Typography component="legend" variant="subtitle2" sx={{ p: 0 }}>
          {hasOther ? 'Lots and other lines in this event' : 'Lots in this event'}
        </Typography>
        <Typography variant="caption" color={chosen.size === 0 ? 'error' : 'textSecondary'} aria-live="polite">
          {chosen.size} of {lines.length} chosen
        </Typography>
      </Box>
      {error && <Typography variant="caption" color="error" component="p" sx={{ m: 0, mb: 0.5 }}>{error}</Typography>}
      <Stack
        divider={<Box sx={{ borderTop: 1, borderColor: 'divider' }} />}
        sx={{
          maxHeight: 280,
          overflowY: 'auto',
          border: 1,
          borderColor: error ? 'error.main' : 'divider',
          borderRadius: 1.5,
        }}
      >
        {places.map(([label, placeLines]) => {
          const ids = placeLines.map((line) => String(line.id))
          const count = ids.filter((id) => chosen.has(id)).length
          return (
            <Box key={label} sx={{ px: 1.5, py: 1 }}>
              <FormControlLabel
                sx={{ m: 0, mb: 0.5 }}
                label={(
                  <Typography variant="body2" sx={{ fontWeight: 700 }}>
                    {label}
                    <Typography component="span" variant="caption" color="textSecondary" sx={{ fontWeight: 400 }}>
                      {' '}· {count} of {ids.length}
                    </Typography>
                  </Typography>
                )}
                control={(
                  <Checkbox
                    size="small"
                    checked={count === ids.length}
                    indeterminate={count > 0 && count < ids.length}
                    onChange={(event) => toggle(ids, event.target.checked)}
                    slotProps={{ input: { 'aria-label': label === OTHER_LINES_LABEL ? 'Every other line' : `Every Lot of ${label}` } }}
                  />
                )}
              />
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, pl: 0.5 }}>
                {placeLines.map((line) => {
                  const on = chosen.has(String(line.id))
                  return (
                    <Chip
                      key={line.id}
                      size="small"
                      clickable
                      label={lineLabel(line)}
                      color={on ? 'primary' : 'default'}
                      variant={on ? 'filled' : 'outlined'}
                      onClick={() => toggle([String(line.id)], !on)}
                      aria-pressed={on}
                      aria-label={`${lineLabel(line)}, ${label}`}
                      sx={{ maxWidth: '100%' }}
                    />
                  )
                })}
              </Box>
            </Box>
          )
        })}
      </Stack>
    </Box>
  )
}

/** One of the two ways to schedule several lines: a card that is a radio button. */
function ModeCard({ value, mode, onChoose, icon, title, detail }) {
  const on = value === mode
  return (
    <Box
      component="label"
      sx={{
        flex: '1 1 220px',
        minWidth: 0,
        display: 'flex',
        alignItems: 'flex-start',
        gap: 1.25,
        p: 1.5,
        borderRadius: 1.5,
        border: 1,
        borderColor: on ? 'primary.main' : 'divider',
        bgcolor: on ? 'primary.light' : 'background.paper',
        cursor: 'pointer',
        transition: 'border-color 120ms, background-color 120ms',
        '&:hover': { borderColor: 'primary.main' },
        '&:focus-within': { outline: 2, outlineColor: 'primary.main', outlineOffset: 2 },
      }}
    >
      <Radio
        size="small"
        name="change-order-event-mode"
        checked={on}
        onChange={() => onChoose(value)}
        sx={{ p: 0, mt: 0.25 }}
      />
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography variant="body2" sx={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 0.75 }}>
          {icon}
          {title}
        </Typography>
        <Typography variant="caption" color="textSecondary" component="p" sx={{ m: 0 }}>
          {detail}
        </Typography>
      </Box>
    </Box>
  )
}

/** Where a line is, under its name: "Phase 2, Building 1 · Plan A". */
const lineWhere = (line) => [
  !isOtherLine(line) && line.phase && `Phase ${line.phase}`,
  !isOtherLine(line) && line.building && `Building ${line.building}`,
  !isOtherLine(line) && line.plan && `Plan ${line.plan}`,
].filter(Boolean).join(' · ')

/**
 * One event for each line: every line with its own date. "Same date for all" fills them in one go; a line
 * left without a date is not scheduled now.
 */
function EachLineDates({ lines, dates, onChange, problemOf, today }) {
  const [sameDate, setSameDate] = useState('')
  const dated = lines.filter((line) => dates[String(line.id)]).length

  return (
    <Box component="fieldset" sx={{ m: 0, p: 0, border: 0, minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1, mb: 0.75 }}>
        <Typography component="legend" variant="subtitle2" sx={{ p: 0 }}>
          The date of each event
        </Typography>
        <Typography variant="caption" color={dated === 0 ? 'error' : 'textSecondary'} aria-live="polite">
          {dated} of {lines.length} with a date
        </Typography>
      </Box>
      {problemOf('dates') && (
        <Typography variant="caption" color="error" component="p" sx={{ m: 0, mb: 0.5 }}>{problemOf('dates')}</Typography>
      )}

      <Box
        sx={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 1,
          px: 1.5,
          py: 1,
          mb: 1,
          borderRadius: 1.5,
          bgcolor: 'action.hover',
        }}
      >
        <Typography variant="body2" color="textSecondary" sx={{ flex: '1 1 140px' }}>
          Same date for all
        </Typography>
        <DateField
          size="small"
          value={sameDate}
          onChange={setSameDate}
          sx={{ width: 170 }}
          slotProps={{ htmlInput: { 'aria-label': 'Same date for all' } }}
        />
        <Button
          size="small"
          variant="outlined"
          disabled={!sameDate}
          onClick={() => onChange(Object.fromEntries(lines.map((line) => [String(line.id), sameDate])))}
        >
          Apply
        </Button>
      </Box>

      <Stack
        divider={<Box sx={{ borderTop: 1, borderColor: 'divider' }} />}
        sx={{
          maxHeight: 320,
          overflowY: 'auto',
          border: 1,
          borderColor: problemOf('dates') ? 'error.main' : 'divider',
          borderRadius: 1.5,
        }}
      >
        {lines.map((line) => {
          const id = String(line.id)
          const where = lineWhere(line)
          return (
            <Box
              key={id}
              sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 1.5, px: 1.5, py: 1.25 }}
            >
              <Box sx={{ minWidth: 0, flex: '1 1 200px' }}>
                <Typography variant="body2" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>
                  {lineLabel(line)}
                  {where && (
                    <Typography component="span" variant="caption" color="textSecondary" sx={{ fontWeight: 400 }}>
                      {' '}· {where}
                    </Typography>
                  )}
                </Typography>
                {line.scope && (
                  <Typography
                    variant="caption"
                    color="textSecondary"
                    component="p"
                    sx={{
                      m: 0,
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {line.scope}
                  </Typography>
                )}
              </Box>
              <DateField
                size="small"
                value={dates[id] ?? ''}
                onChange={(date) => onChange({ ...dates, [id]: date })}
                error={Boolean(problemOf(`date:${id}`))}
                helperText={problemOf(`date:${id}`) || (dates[id] && dates[id] >= today ? formatEventDay(dates[id]) : ' ')}
                sx={{ width: 170 }}
                slotProps={{ htmlInput: { 'aria-label': `Date of the event of ${lineLabel(line)}` } }}
              />
            </Box>
          )
        })}
      </Stack>
      <Typography variant="caption" color="textSecondary" component="p" sx={{ m: 0, mt: 0.75 }}>
        A line left without a date keeps waiting: it stays in Unscheduled COs on the Calendar.
      </Typography>
    </Box>
  )
}

/**
 * Creates an event of its own for Lots and lines without a Lot of an approved Extra / CO (`lines`: the ones
 * that still need one, all ticked to start with), or changes the date and note of one (`event`). With
 * several lines waiting it first asks how they go on the Calendar: one event for all of them, or one event
 * for each line, each with its own date. `onSaved(eventId, { count })` runs after it was saved (the first
 * event's id and how many were created); a refusal of the database is shown inside the dialog. `step` is a
 * line above the title when the dialog is one step of several, and `cancelLabel` what its other button says.
 */
export default function ChangeOrderEventDialog({
  order,
  lines = [],
  event = null,
  step = '',
  cancelLabel = 'Cancel',
  onClose,
  onSaved,
}) {
  const creating = !event
  const canSplit = creating && lines.length > 1
  const [mode, setMode] = useState(EVENT_MODES.ONE)
  const each = canSplit && mode === EVENT_MODES.EACH
  const [values, setValues] = useState(() => ({
    date: event?.date ?? '',
    note: event?.note ?? '',
    confirmed: Boolean(event?.confirmed),
  }))
  const [chosen, setChosen] = useState(() => new Set(lines.map((line) => String(line.id))))
  // One event for each line: the date of each, by the id of the line.
  const [dates, setDates] = useState({})
  const [attempted, setAttempted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const today = todayKey()
  const lineIds = lines.map((line) => String(line.id))
  const problems = each
    ? eachLineProblems({ lineIds, dates, note: values.note }, { today })
    : eventProblems(
      { ...values, lineIds: [...chosen] },
      { creating, today, savedDate: event?.date ?? '' },
    )
  const shown = attempted ? problems : []
  const problemOf = (field) => shown.find((problem) => problem.field === field)?.message ?? ''

  // What saving will do, in one line next to the buttons.
  const chosenLines = creating ? lines.filter((line) => chosen.has(String(line.id))) : (event?.lots ?? [])
  const datedCount = lineIds.filter((id) => dates[id]).length
  const summary = each
    ? (datedCount === 0 ? 'No date yet' : `${datedCount} ${datedCount === 1 ? 'event' : 'events'}, one for each line`)
    : [
      chosenLines.length > 0 ? describeEventLots(chosenLines) : creating ? 'Nothing chosen' : '',
      values.date ? formatEventDay(values.date) : '',
    ].filter(Boolean).join(' · ')

  const close = () => {
    if (!saving) onClose()
  }

  const chooseMode = (next) => {
    setMode(next)
    setAttempted(false)
    setError('')
  }

  const save = async () => {
    setAttempted(true)
    if (problems.length > 0 || saving) return
    setSaving(true)
    setError('')
    try {
      let eventIds = event ? [event.id] : []
      if (each) {
        eventIds = await createChangeOrderEvents(toCreateEventsRpc(order.id, { lineIds, dates, note: values.note }))
      } else if (creating) {
        // The order of the lines, as on the Extra / CO.
        const ids = lineIds.filter((id) => chosen.has(id))
        eventIds = [await createChangeOrderEvent(toCreateEventRpc(order.id, { ...values, lineIds: ids }))]
      } else {
        await updateChangeOrderEvent(toUpdateEventRpc(event.id, values))
      }
      if (confirmedChanged(event, values.confirmed)) {
        for (const eventId of eventIds) {
          await setChangeOrderEventConfirmed(eventId, values.confirmed)
        }
      }
      setSaving(false)
      await onSaved(eventIds[0], { count: eventIds.length })
    } catch (failure) {
      setSaving(false)
      setError(failure.message)
    }
  }

  return (
    <Dialog open onClose={close} fullWidth maxWidth="sm" scroll="paper" aria-labelledby="change-order-event-title">
      <form
        onSubmit={(submitEvent) => {
          submitEvent.preventDefault()
          save()
        }}
        noValidate
      >
        <DialogTitle id="change-order-event-title" sx={{ pb: 0.5 }}>
          {step && (
            <Typography
              variant="caption"
              color="primary"
              component="p"
              sx={{ m: 0, fontWeight: 700, letterSpacing: 0.4, textTransform: 'uppercase' }}
            >
              {step}
            </Typography>
          )}
          <Typography variant="caption" color="textSecondary" component="p" sx={{ m: 0, fontWeight: 600 }}>
            {order.number}
          </Typography>
          {!creating ? 'Change the CO event' : each ? 'Schedule CO events' : 'Schedule CO event'}
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="textSecondary" sx={{ mb: 2.5 }}>
            {!creating
              ? 'Only the date, the note and Confirmed change. What is in it stays as it is.'
              : each
                ? 'Each line gets an event of its own on the Production Calendar, on the date you give it.'
                : 'It goes on the Production Calendar for what is ticked below: the Lots and other lines not charged with an EXT, DM or HW event.'}
          </Typography>
          {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

          <Stack spacing={3}>
            {canSplit && (
              <Box role="radiogroup" aria-label="How the lines go on the Calendar">
                <Typography variant="subtitle2" sx={{ mb: 0.75 }}>
                  {lines.length} lines need an event. How should they go on the Calendar?
                </Typography>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.25 }}>
                  <ModeCard
                    value={EVENT_MODES.ONE}
                    mode={mode}
                    onChoose={chooseMode}
                    icon={<EventRoundedIcon fontSize="small" color="primary" />}
                    title="One event for the whole CO"
                    detail="Every line on the same date, in a single event."
                  />
                  <ModeCard
                    value={EVENT_MODES.EACH}
                    mode={mode}
                    onChoose={chooseMode}
                    icon={<EventRepeatRoundedIcon fontSize="small" color="primary" />}
                    title="One event for each line"
                    detail={`${lines.length} events, each with its own date.`}
                  />
                </Box>
              </Box>
            )}

            {each ? (
              <EachLineDates lines={lines} dates={dates} onChange={setDates} problemOf={problemOf} today={today} />
            ) : (
              <>
                <Box>
                  <Box
                    sx={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: 2,
                    }}
                  >
                    <DateField
                      size="small"
                      label="Date"
                      value={values.date}
                      onChange={(date) => setValues((current) => ({ ...current, date }))}
                      error={Boolean(problemOf('date'))}
                      helperText={problemOf('date') || 'mm/dd/yyyy'}
                      sx={{ width: 200 }}
                    />
                    <DateLeaf date={values.date} today={today} />
                  </Box>
                </Box>

                {creating && (
                  <LotPicker lines={lines} chosen={chosen} onChange={setChosen} error={problemOf('lines')} />
                )}
              </>
            )}

            <TextField
              multiline
              minRows={2}
              maxRows={6}
              size="small"
              label={each ? 'Note for every event (optional)' : 'Note (optional)'}
              placeholder="What the crew needs to know"
              value={values.note}
              onChange={(change) => setValues((current) => ({ ...current, note: change.target.value }))}
              error={Boolean(problemOf('note'))}
              helperText={problemOf('note') || `${values.note.trim().length} / ${maxEventNoteLength}`}
            />

            <ConfirmedCheckbox
              checked={values.confirmed}
              onChange={(confirmed) => setValues((current) => ({ ...current, confirmed }))}
              label={each ? 'Extra / CO events confirmed' : 'Extra / CO event confirmed'}
            />
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2, justifyContent: 'space-between', flexWrap: 'wrap', gap: 1 }}>
          <Typography variant="body2" color="textSecondary" sx={{ minWidth: 0, flex: '1 1 180px' }}>
            {summary}
          </Typography>
          <Box sx={{ display: 'flex', gap: 1 }}>
            <Button color="inherit" onClick={close} disabled={saving}>{cancelLabel}</Button>
            <Button type="submit" variant="contained" disableElevation disabled={saving}>
              {saving
                ? 'Saving…'
                : !creating
                  ? 'Save changes'
                  : each
                    ? (datedCount > 1 ? `Create ${datedCount} events` : 'Create event')
                    : 'Create event'}
            </Button>
          </Box>
        </DialogActions>
      </form>
    </Dialog>
  )
}
