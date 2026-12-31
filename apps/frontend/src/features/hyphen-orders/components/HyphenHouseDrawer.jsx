import { useMemo, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import { Alert, Box, Button, Drawer, IconButton, Link, Stack, Table, TableBody, TableCell, TableHead, TableRow, Tooltip, Typography } from '@mui/material'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'

import { formatMoney, formatMomentDay } from '../../../utils/format.js'
import { jobSequenceSheetPath } from '../../jobs/utils/jobRoutes.js'
import { SIGN, groupByDay, placesForAddress, dayTitle } from '../services/hyphenActivity.js'
import { ledgerSx, listTableSx } from './hyphenListStyles.js'
import { LotPicker } from './HyphenPlacePicker.jsx'
import { EventBlock, SignMark, StateText } from './HyphenLedger.jsx'

const PADDING = { xs: 2, sm: 3 }

/** Both sides of every Option of the house: what the builder ordered or cancelled, and what the Lot has. */
function Options({ rows }) {
  return (
    <Table size="small" sx={{ ...listTableSx, border: 1, borderColor: 'divider', '& .MuiTableCell-root': { ...listTableSx['& .MuiTableCell-root'], px: 1.5, verticalAlign: 'top' } }}>
      <TableHead>
        <TableRow><TableCell>Option</TableCell><TableCell>Builder</TableCell><TableCell>Valtrim</TableCell></TableRow>
      </TableHead>
      <TableBody>
        {rows.map((row) => {
          const gone = row.builder?.cancelled
          const extra = [row.quantity !== 1 && `${row.quantity} units`, row.locations.join(', ')].filter(Boolean).join('; ')
          return (
            <TableRow key={row.key}>
              <TableCell sx={{ overflowWrap: 'anywhere', width: '44%' }}>
                <Typography variant="body2" color={gone ? 'textSecondary' : 'textPrimary'} sx={{ fontWeight: 600, textDecoration: gone ? 'line-through' : 'none' }}>{row.code}</Typography>
                <Typography variant="body2" color="textSecondary">{[row.name, extra].filter(Boolean).join(', ')}</Typography>
              </TableCell>
              <TableCell>
                {row.builder ? (
                  <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
                    <SignMark sign={gone ? SIGN.CANCELLED : SIGN.ADDED} />
                    <Box>
                      <Typography variant="body2">{gone ? 'Cancelled' : formatMoney(row.builder.total)}</Typography>
                      <Typography variant="body2" color="textSecondary">{formatMomentDay(row.builder.at, { style: 'monthDay' })}</Typography>
                    </Box>
                  </Stack>
                ) : <Typography variant="body2" color="textSecondary">Not sent through Hyphen</Typography>}
              </TableCell>
              <TableCell><StateText state={row.state} /></TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}

/** A receipt that says only the address: the person says once which Lot it is, and its address is written on the Lot. */
function WhichLot({ house, jobs, onSaveLotAddress, onSaved }) {
  const [choice, setChoice] = useState(() => ({ jobId: placesForAddress(house.address, house.builderId, jobs).suggested?.id ?? null, lot: null }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await onSaveLotAddress(choice.jobId, choice.lot.phaseId, choice.lot.id, house.address)
      onSaved(`lot-${choice.lot.id}`)
    } catch (saveError) {
      setError(saveError.message)
      setSaving(false)
    }
  }

  return (
    <Box>
      <Typography variant="subtitle2" component="h3" sx={{ fontWeight: 700 }}>Which Lot is this house?</Typography>
      <Typography variant="body2" sx={{ mb: 1.5, maxWidth: '65ch' }}>
        The builder sent only the address. Choose the Lot once: its address is saved in the Sequence Sheet, and what comes for this house is put on that Lot.
      </Typography>
      {error && <Alert severity="error" sx={{ mb: 1.5 }}>{error}</Alert>}
      <LotPicker jobs={jobs} address={house.address} builderId={house.builderId} choice={choice} disabled={saving} onChange={setChoice} />
      <Button variant="contained" onClick={save} disabled={!choice.lot || saving} sx={{ mt: 1.5 }}>{saving ? 'Saving…' : 'Save Lot'}</Button>
    </Box>
  )
}

/** One house and everything the builder ever sent for it. */
export default function HyphenHouseDrawer({ house, jobs, today, onClose, onOpenOrder, onSaveLotAddress, onSaved }) {
  const [closing, setClosing] = useState(false)
  const days = useMemo(() => groupByDay(house.events), [house])
  const place = house.jobPlace
  return (
    <Drawer
      anchor="right" open={!closing} onClose={() => setClosing(true)}
      slotProps={{
        transition: { onExited: onClose },
        paper: { sx: { width: { xs: '100%', sm: 760 }, backgroundImage: 'none' }, 'aria-labelledby': 'hyphen-house-title', role: 'dialog' },
      }}
    >
      <Stack direction="row" component="header" sx={{ px: PADDING, pt: 2, pb: 0.5, alignItems: 'center' }}>
        <Typography id="hyphen-house-title" variant="h5" component="h2" sx={{ fontWeight: 800, flex: 1 }}>{house.title}</Typography>
        <Tooltip title="Close"><IconButton edge="end" onClick={() => setClosing(true)} aria-label="Close"><CloseRoundedIcon /></IconButton></Tooltip>
      </Stack>
      <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto', px: PADDING, pb: 3 }}>
        <Typography variant="body2">{[house.place, !house.onlyAddress && house.address].filter(Boolean).join(', ')}</Typography>
        <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: 'wrap', color: 'text.secondary', typography: 'body2' }}>
          {house.orders[0]?.jobCode && <span>Job {house.orders[0].jobCode}</span>}
          {house.facts.map((fact) => <span key={fact}>{fact}</span>)}
          {place && <Link component={RouterLink} to={jobSequenceSheetPath(place.job.builderId, place.job.id, place.phase.id)}>Open Sequence Sheet</Link>}
        </Stack>
        <Stack spacing={3.5} sx={{ mt: 2.5 }}>
          {house.onlyAddress && <WhichLot house={house} jobs={jobs} onSaveLotAddress={onSaveLotAddress} onSaved={onSaved} />}
          {!house.hasLot && !house.onlyAddress && (
            <Alert severity="info">This house is not tied to a Lot in Valtrim. Open any of its orders below to see why.</Alert>
          )}
          {house.options.length > 0 && (
            <Box>
              <Typography variant="subtitle2" component="h3" sx={{ fontWeight: 700, mb: 1 }}>Options</Typography>
              <Options rows={house.options} />
            </Box>
          )}
          <Box sx={ledgerSx}>
            <Typography variant="subtitle2" component="h3" sx={{ fontWeight: 700 }}>Everything the builder sent</Typography>
            {days.map(({ day, houses }) => (
              <Box key={day} component="section" aria-label={dayTitle(day, today)} sx={{ py: 1.25, borderBottom: 1, borderColor: 'divider', '&:last-of-type': { borderBottom: 0 } }}>
                <Typography variant="body2" component="h4" color="textSecondary" sx={{ m: 0, fontWeight: 600 }}>{dayTitle(day, today)}</Typography>
                {houses[0].events.map((event) => <EventBlock key={event.id} event={event} onOpenOrder={onOpenOrder} />)}
              </Box>
            ))}
          </Box>
        </Stack>
      </Box>
    </Drawer>
  )
}
