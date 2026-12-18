import { useState } from 'react'
import { Box, Button, Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'

import { REVIEW_KIND, dash, describeSuggestion, reviewComparison } from '../services/purchasingRecord.js'

// One review of the event panel, laid out to answer one question fast: are these Purchasing Log rows this
// event's? The event and the rows are set side by side, field by field; the field that holds the match back
// is the one lit up, and Google's own lines (the outside automation's) are shown as evidence.

const GRID = { xs: '1fr', sm: '8.5rem minmax(0, 1fr) 1.75rem minmax(0, 1fr)' }

// The warning orange as text: the darker shade on light backgrounds, so it keeps its contrast.
const warningText = (theme) => (theme.palette.mode === 'dark' ? theme.palette.warning.main : theme.palette.warning.dark)

function verdict(kind, fields) {
  if (kind === 'PO_NOT_CONFIRMED') return 'These rows match this event; their PO number is not confirmed yet.'
  if (kind === 'LOTS_ELSEWHERE') return 'Most of the lots of this PO belong to another event.'
  const differing = fields.filter((field) => field.state === 'differs').map((field) => field.label.toLowerCase())
  if (!differing.length) return 'Every field matches this event.'
  if (differing.length === 1) return `Everything matches except the ${differing[0]}.`
  return `The ${differing.slice(0, -1).join(', ')} and ${differing.at(-1)} differ.`
}

function LotsValue({ lots, shared }) {
  const common = new Set(shared)
  return (
    <Box component="span" sx={{ display: 'inline' }}>
      {lots.map((lot, index) => (
        <Box
          key={lot}
          component="span"
          sx={common.has(lot) ? { fontWeight: 700, color: 'text.primary' } : { color: 'text.disabled', textDecoration: 'line-through' }}
        >
          {lot}{index < lots.length - 1 ? ', ' : ''}
        </Box>
      ))}
    </Box>
  )
}

function FieldRow({ field, comparison }) {
  const differs = field.state === 'differs'
  return (
    <Box
      sx={(theme) => ({
        display: 'grid',
        gridTemplateColumns: GRID,
        columnGap: 1.5,
        rowGap: 0.25,
        alignItems: 'baseline',
        px: 2,
        py: 1.25,
        borderTop: 1,
        borderColor: 'divider',
        ...(differs && {
          bgcolor: alpha(theme.palette.warning.main, theme.palette.mode === 'dark' ? 0.14 : 0.1),
          boxShadow: `inset 3px 0 0 ${theme.palette.warning.main}`,
        }),
      })}
    >
      <Typography variant="body2" sx={(theme) => ({ color: differs ? warningText(theme) : 'text.secondary', fontWeight: 700 })}>
        {field.label}
      </Typography>
      <Typography variant="body2" sx={{ color: differs ? 'text.primary' : 'text.secondary', fontWeight: differs ? 700 : 500, overflowWrap: 'anywhere' }}>
        {field.key === 'lots' ? <LotsValue lots={comparison.eventLots} shared={comparison.sharedLots} /> : dash(field.event)}
      </Typography>
      <Typography
        variant="body1"
        aria-label={differs ? 'differs' : field.state === 'same' ? 'matches' : 'not compared'}
        sx={(theme) => ({
          display: { xs: 'none', sm: 'block' },
          textAlign: 'center',
          fontWeight: 800,
          color: differs ? warningText(theme) : field.state === 'same' ? 'success.main' : 'text.disabled',
        })}
      >
        {differs ? '≠' : field.state === 'same' ? '=' : '·'}
      </Typography>
      <Typography variant="body2" sx={{ color: differs ? 'text.primary' : 'text.secondary', fontWeight: differs ? 700 : 500, overflowWrap: 'anywhere' }}>
        {field.sheet}
        {field.key === 'lots' && (
          <Typography component="span" variant="caption" sx={(theme) => ({ display: 'block', color: differs ? warningText(theme) : 'text.secondary' })}>
            {comparison.sharedLots.length} of {comparison.eventLots.length} event lots in common
          </Typography>
        )}
      </Typography>
    </Box>
  )
}

function GoogleEvidence({ comparison }) {
  if (comparison.inGoogle === null) return null
  const found = comparison.inGoogle.length > 0
  return (
    <Stack
      direction="row"
      spacing={1}
      sx={(theme) => ({
        px: 2,
        py: 1.25,
        borderTop: 1,
        borderColor: 'divider',
        alignItems: 'flex-start',
        ...(found && { bgcolor: alpha(theme.palette.success.main, theme.palette.mode === 'dark' ? 0.12 : 0.08) }),
      })}
    >
      {found
        ? <CheckCircleRoundedIcon fontSize="small" color="success" sx={{ mt: '1px' }} />
        : <InfoOutlinedIcon fontSize="small" color="disabled" sx={{ mt: '1px' }} />}
      <Typography variant="body2" sx={{ color: found ? 'text.primary' : 'text.secondary' }}>
        {found
          ? `Google already shows PO ${comparison.inGoogle.join(', ')} on this event: the outside automation matched ${comparison.inGoogle.length === 1 ? 'it' : 'them'} here.`
          : 'Google shows none of these POs on this event.'}
      </Typography>
    </Stack>
  )
}

// A row whose material this event does not show (T & G on an HW event) only tells the job and lots apart;
// it is listed after the others and faded. Runs saved before rows carried `display` show every row alike.
const forThisEvent = (record) => record.display !== null

function RecordRow({ record }) {
  const faded = !forThisEvent(record)
  return (
    <TableRow sx={{ verticalAlign: 'top', '&:last-child td': { borderBottom: 0 }, ...(faded && { '& td': { color: 'text.disabled' } }) }}>
      <TableCell sx={{ whiteSpace: 'nowrap' }}>
        <Typography variant="body2" sx={{ color: faded ? 'text.disabled' : 'primary.main', fontWeight: 700 }}>{dash(record.poNumber)}</Typography>
        <Typography variant="caption" sx={{ color: faded ? 'text.disabled' : 'text.secondary' }}>row {record.row}</Typography>
      </TableCell>
      <TableCell>
        {dash(record.material)}
        {record.display && (
          <Typography variant="caption" color="text.secondary" component="div">{record.display} line</Typography>
        )}
      </TableCell>
      <TableCell>{dash(record.vendor)}</TableCell>
      <TableCell sx={{ whiteSpace: 'nowrap' }}>{dash(record.vendorDate)}</TableCell>
      <TableCell
        sx={(theme) => ({
          whiteSpace: 'nowrap',
          ...(!faded && (record.compare?.job === false || record.compare?.phase === false) && { color: warningText(theme), fontWeight: 700 }),
        })}
      >
        {dash(record.jobNumber)}
      </TableCell>
      <TableCell>
        {dash(record.lots)}
        <Typography variant="caption" component="div" sx={{ color: faded ? 'text.disabled' : 'text.secondary' }}>
          {(record.compare?.sharedLots ?? []).length} in common
        </Typography>
      </TableCell>
    </TableRow>
  )
}

function RowsTable({ records }) {
  const [showOthers, setShowOthers] = useState(false)
  const shown = records.filter(forThisEvent)
  const others = records.filter((record) => !forThisEvent(record))
  return (
    <Box sx={{ borderTop: 1, borderColor: 'divider', overflowX: 'auto' }}>
      <Table size="small" sx={{ minWidth: 720, '& td, & th': { borderColor: 'divider' }, '& th': { whiteSpace: 'nowrap' } }}>
        <TableHead>
          <TableRow>
            <TableCell>PO#</TableCell>
            <TableCell sx={{ minWidth: 140 }}>Material</TableCell>
            <TableCell sx={{ minWidth: 130 }}>Vendor</TableCell>
            <TableCell>Vendor date</TableCell>
            <TableCell>Job #</TableCell>
            <TableCell sx={{ minWidth: 170 }}>Lots in the log</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {shown.map((record) => <RecordRow key={record.row} record={record} />)}
          {others.length > 0 && (
            <TableRow>
              <TableCell colSpan={6} sx={{ py: 0.5, ...(!showOthers && { borderBottom: 0 }) }}>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
                  <Typography variant="caption" color="text.secondary">
                    {others.length} more row{others.length === 1 ? '' : 's'} of this job and lots, for materials this event does not show
                  </Typography>
                  <Button size="small" onClick={() => setShowOthers((value) => !value)} aria-expanded={showOthers}>
                    {showOthers ? 'Hide' : `Show ${others.length}`}
                  </Button>
                </Stack>
              </TableCell>
            </TableRow>
          )}
          {showOthers && others.map((record) => <RecordRow key={record.row} record={record} />)}
        </TableBody>
      </Table>
    </Box>
  )
}

export default function ReviewComparison({ event, item, onApprove }) {
  const comparison = reviewComparison(event, item)
  const title = REVIEW_KIND[item.kind] ?? item.kind

  return (
    <Box
      component="section"
      aria-label={title}
      sx={{ border: 1, borderColor: 'divider', borderRadius: 1.5, overflow: 'hidden', bgcolor: 'background.paper' }}
    >
      <Box sx={{ px: 2, pt: 1.75, pb: 1.5 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 800, lineHeight: 1.3 }}>
          {comparison ? verdict(item.kind, comparison.fields) : title}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25, maxWidth: '68ch' }}>
          {comparison && <Box component="span" sx={{ fontWeight: 700, color: 'text.primary' }}>{title}. </Box>}
          {item.message}
        </Typography>
      </Box>

      {comparison ? (
        <>
          <Box
            aria-hidden="true"
            sx={{ display: { xs: 'none', sm: 'grid' }, gridTemplateColumns: GRID, columnGap: 1.5, px: 2, pb: 0.75 }}
          >
            <span />
            <Typography variant="caption" color="text.secondary">This event</Typography>
            <span />
            <Typography variant="caption" color="text.secondary">
              Purchasing Log ({comparison.records.length} row{comparison.records.length === 1 ? '' : 's'}
              {comparison.records.some((record) => !forThisEvent(record)) && `, ${comparison.records.filter(forThisEvent).length} for this event`})
            </Typography>
          </Box>
          {comparison.fields.map((field) => <FieldRow key={field.key} field={field} comparison={comparison} />)}
          <GoogleEvidence comparison={comparison} />
          <RowsTable records={comparison.records} />
        </>
      ) : (
        <Typography variant="caption" color="text.secondary" component="div" sx={{ px: 2, pb: 1.5 }}>
          Purchasing Log rows {item.rows.join(', ')}. Run the PO Check again to see them side by side.
        </Typography>
      )}

      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1.5}
        sx={{ px: 2, py: 1.5, borderTop: 1, borderColor: 'divider', alignItems: { sm: 'center' }, justifyContent: 'space-between' }}
      >
        <Typography variant="body2" color="text.secondary" sx={{ maxWidth: '60ch' }}>
          {item.suggestion
            ? describeSuggestion(item.suggestion, event)
            : 'Nothing to approve here: it clears once the Purchasing Log has the confirmed PO number.'}
        </Typography>
        {item.suggestion && (
          <Button variant="contained" onClick={() => onApprove(item.suggestion, event)} sx={{ flexShrink: 0 }}>
            Approve correction
          </Button>
        )}
      </Stack>
    </Box>
  )
}
