import { Fragment, useState } from 'react'
import { Box, Button, ButtonBase, MenuItem, Stack, TableCell, TableRow, TextField, Typography } from '@mui/material'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'

import { focusRingSx } from '../../../components/common/CatalogPage/catalogStyles.js'

// The lists of KB Orders by Job and Phase: the two choices above a list, and its sections.

// A Phase has few Lots; what Valtrim lacks of an old community can be more than a hundred.
const PER_PHASE = 50

/** Job and Phase. `opened`: what useKbSections answers. `choices`: the sections of everything there is, so a filter of the list never takes the choice away. */
export function KbScope({ choices, scope, onChange, opened }) {
  const phases = choices.find(({ key }) => key === scope.job)?.phases ?? []
  return (
    <Stack direction="row" useFlexGap sx={{ gap: 1, flexWrap: 'wrap', alignItems: 'center', mb: 2 }}>
      <TextField
        select size="small" label="Job" value={scope.job} onChange={(event) => onChange({ job: event.target.value, phase: '' })}
        sx={{ width: { xs: '100%', sm: 260 } }} slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}
      >
        <MenuItem value="">All Jobs</MenuItem>
        {choices.map((job) => <MenuItem key={job.key} value={job.key}>{job.jobCode} · {job.jobCommunity}</MenuItem>)}
      </TextField>
      <TextField
        select size="small" label="Phase" value={scope.phase} disabled={!scope.job} onChange={(event) => onChange({ ...scope, phase: event.target.value })}
        sx={{ width: { xs: '100%', sm: 220 } }} slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}
      >
        <MenuItem value="">{scope.job ? 'All Phases' : 'Choose a Job first'}</MenuItem>
        {phases.map((phase) => <MenuItem key={phase.key} value={phase.key}>{phase.label}</MenuItem>)}
      </TextField>
      {opened.sections.length > 0 && (
        <Button size="small" onClick={opened.toggleAll} sx={{ ml: { sm: 'auto' } }}>{opened.allOpen ? 'Collapse all' : 'Expand all'}</Button>
      )}
    </Stack>
  )
}

function SectionRow({ level, open, onToggle, title, detail, note, lead, end, endBelow, columns }) {
  const job = level === 'job'
  return (
    <TableRow sx={{ bgcolor: job ? 'action.selected' : 'action.hover' }}>
      {lead !== undefined && <TableCell padding="checkbox">{lead}</TableCell>}
      <TableCell component="th" scope="rowgroup" colSpan={columns - (lead === undefined ? 0 : 1)} sx={{ py: '0 !important' }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', minHeight: job ? 44 : 36, ...(endBelow && { flexWrap: { xs: 'wrap', sm: 'nowrap' } }) }}>
          <ButtonBase
            aria-expanded={open} onClick={onToggle}
            sx={{ ...focusRingSx, flex: 1, minWidth: 0, alignSelf: 'stretch', justifyContent: 'flex-start', textAlign: 'left', gap: 0.75, pl: job ? 0 : { xs: 1, sm: 2.5 }, borderRadius: 0.5 }}
          >
            <ExpandMoreRoundedIcon fontSize="small" sx={{ color: 'text.secondary', transform: open ? 'none' : 'rotate(-90deg)' }} />
            <Box sx={{ minWidth: 0, py: 0.5 }}>
              <Typography component="span" sx={{ fontWeight: job ? 700 : 600, fontSize: job ? 15 : 14 }}>{title}</Typography>
              {detail && <Typography component="span" variant="body2" color="textSecondary" sx={{ ml: 1 }}>{detail}</Typography>}
              {note && <Typography component="span" variant="body2" color="textSecondary" sx={{ ml: 1, display: { xs: 'none', lg: 'inline' } }}>{note}</Typography>}
            </Box>
          </ButtonBase>
          {endBelow ? <Box sx={{ width: { xs: '100%', sm: 'auto' }, pl: { xs: 3.5, sm: 0 }, pb: { xs: 0.75, sm: 0 } }}>{end}</Box> : end}
        </Stack>
      </TableCell>
    </TableRow>
  )
}

/**
 * The rows of a table by Job and Phase. `detail`(lots): the words next to the title · `end`(lots): what goes at the right ·
 * `endBelow`: on a phone it goes under the title, for the lists wider than the screen · `lead`(lots, title): the first cell, for the lists that choose Lots.
 */
export function KbSectionRows({ opened, columns, detail, end, endBelow = false, lead, renderLot }) {
  const [full, setFull] = useState([])
  return opened.sections.map((job) => {
    const title = `${job.jobCode} · ${job.jobCommunity}`
    return (
      <Fragment key={job.key}>
        <SectionRow
          level="job" columns={columns} open={opened.isOpen(job.key)} onToggle={() => opened.toggle(job.key)}
          title={title} detail={detail(job.lots)} note={job.communities.join(', ')} lead={lead?.(job.lots, `Job ${job.jobCode}`)} end={end?.(job.lots)} endBelow={endBelow}
        />
        {opened.isOpen(job.key) && job.phases.map((phase) => {
          const key = `${job.key}/${phase.key}`
          const open = opened.isOpen(job.key, phase.key)
          const shown = full.includes(key) ? phase.lots : phase.lots.slice(0, PER_PHASE)
          return (
            <Fragment key={key}>
              <SectionRow
                level="phase" columns={columns} open={open} onToggle={() => opened.toggle(job.key, phase.key)}
                title={phase.label} detail={detail(phase.lots)} lead={lead?.(phase.lots, `Job ${job.jobCode} ${phase.label}`)} end={end?.(phase.lots)} endBelow={endBelow}
              />
              {open && shown.map(renderLot)}
              {open && phase.lots.length > shown.length && (
                <TableRow>
                  <TableCell colSpan={columns} align="center">
                    <Button size="small" onClick={() => setFull((current) => [...current, key])}>Show the other {phase.lots.length - shown.length}</Button>
                  </TableCell>
                </TableRow>
              )}
            </Fragment>
          )
        })}
      </Fragment>
    )
  })
}
