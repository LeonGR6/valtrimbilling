import { Fragment } from 'react'
import { Box, FormControl, MenuItem, Select, Typography } from '@mui/material'

import { EVENT_CHOICES, eventChoiceLabel, formatShortEventDate } from '../utils/calendarEvents.js'

/** "EXT Sep 22 · DM Oct 3–Oct 9 · HW not scheduled": the three events of a Phase / Building. */
export function RecordDates({ dates, allPassed }) {
  return (
    <Typography variant="caption" color="textSecondary" component="p" sx={{ m: 0 }}>
      {dates.map((date, index) => {
        const from = formatShortEventDate(date.from)
        const to = formatShortEventDate(date.to)
        const when = !from ? 'not scheduled' : from === to ? from : `${from}–${to}`
        return (
          <Fragment key={date.type}>
            {index > 0 && ' · '}
            <Box
              component="span"
              title={date.passed ? `${date.type} already passed` : undefined}
              sx={date.passed ? { textDecoration: 'line-through' } : undefined}
            >
              <Box component="span" sx={{ fontWeight: 700 }}>{date.type}</Box> {when}
            </Box>
          </Fragment>
        )
      })}
      {allPassed && (
        <Box component="span" sx={{ color: 'info.main', fontWeight: 600 }}>
          {' · All 3 passed: Own CO event'}
        </Box>
      )}
    </Typography>
  )
}

export function EventSelect({ value, onChange, label, disabled, mixed = false, minWidth = 150, placeholder = '' }) {
  return (
    <FormControl size="small" sx={{ minWidth }} disabled={disabled}>
      <Select
        value={value}
        displayEmpty
        onChange={(event) => onChange(event.target.value)}
        SelectDisplayProps={{ 'aria-label': label }}
        renderValue={(selected) => (selected ? eventChoiceLabel(selected) : (mixed ? 'Mixed' : placeholder))}
      >
        {EVENT_CHOICES.map((choice) => (
          <MenuItem key={choice.value} value={choice.value}>
            <Box>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>{choice.label}</Typography>
              <Typography variant="caption" color="textSecondary">{choice.description}</Typography>
            </Box>
          </MenuItem>
        ))}
      </Select>
    </FormControl>
  )
}

