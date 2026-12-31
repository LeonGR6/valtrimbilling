import { useMemo, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import { Alert, Box, Button, Link, MenuItem, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material'
import { useToast } from '../../../components/common/Toasts'

import { catalogTableSx } from '../../../components/common/CatalogPage/catalogStyles.js'
import { setChangeOrder } from '../services/arRepository.js'
import { differenceOrders } from '../utils/arLedger.js'
import { Money } from './ArBits.jsx'

const TREATMENTS = [{ value: 'EXTRA', label: 'Extra work' }, { value: 'DIFFERENCE', label: 'Pays a difference' }]

/** The approved Extras / COs of a Job: whether each one is more work, or the payment of what the Draws came short. */
export default function ArJobOrders({ ledger, job, canWork, onChanged }) {
  const toast = useToast()
  const [saving, setSaving] = useState(null)
  const [error, setError] = useState(null)
  const orders = [...ledger.orderById.values()].filter((order) => order.jobId === job.id)
  const suggested = useMemo(() => differenceOrders(ledger, job.id), [ledger, job.id])
  if (orders.length === 0) return null

  const save = async (order, change) => {
    setSaving(order.id)
    setError(null)
    try {
      await setChangeOrder(order.id, { treatment: order.treatment, phaseId: order.phaseId ?? null, ...change })
      toast(`${order.number} saved.`)
      onChanged()
    } catch (failure) {
      setError(failure.message)
    } finally {
      setSaving(null)
    }
  }

  return (
    <Box component="section" aria-labelledby="ar-orders">
      <Typography id="ar-orders" component="h2" variant="subtitle1" sx={{ fontWeight: 700 }}>Extra / Change Orders of this Job</Typography>
      <Typography variant="body2" color="textSecondary" sx={{ mb: 1 }}>
        Extra work adds to what the Builder owes. One that pays a difference adds nothing: its money covers what the Draws came short.
      </Typography>
      {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}
      <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
        <Table size="small" sx={catalogTableSx}>
          <TableHead><TableRow><TableCell>Extra / CO</TableCell><TableCell align="right">Amount</TableCell><TableCell align="right">Received</TableCell><TableCell>Counts as</TableCell><TableCell>Phase</TableCell></TableRow></TableHead>
          <TableBody>
            {orders.map((order) => {
              const received = order.parts.reduce((sum, part) => sum + part.received, 0)
              const loose = order.parts.length === 0 || order.parts.some((part) => !part.lotId)
              const phases = [...new Set(order.parts.filter((part) => part.lotId).map((part) => ledger.phaseById.get(part.phaseId)?.code))]
              const guess = suggested.get(order.id)
              return (
                <TableRow key={order.id}>
                  <TableCell>
                    <Link component={RouterLink} to={`/change-orders/${order.id}`} underline="hover" sx={{ fontWeight: 600 }}>{order.number}</Link>
                    <Typography variant="body2" color="textSecondary">{[order.poNumber && `PO ${order.poNumber}`, order.title].filter(Boolean).join(' · ')}</Typography>
                    {canWork && guess && (
                      <Typography variant="body2" sx={{ color: 'warning.dark' }}>
                        It is for exactly what came short.
                        <Button size="small" disabled={saving === order.id} onClick={() => save(order, { treatment: 'DIFFERENCE', phaseId: guess.phaseId })} sx={{ ml: 0.5, py: 0, textTransform: 'none' }}>It pays the difference</Button>
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell align="right"><Money cents={order.amount} /></TableCell>
                  <TableCell align="right"><Money cents={received} color="success.dark" /></TableCell>
                  <TableCell>
                    <TextField select size="small" value={order.treatment} disabled={!canWork || saving === order.id} onChange={(event) => save(order, { treatment: event.target.value })} slotProps={{ htmlInput: { 'aria-label': `How ${order.number} counts` } }} sx={{ minWidth: 170 }}>
                      {TREATMENTS.map(({ value, label }) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
                    </TextField>
                  </TableCell>
                  <TableCell>
                    {loose ? (
                      <TextField select size="small" value={order.phaseId ?? ''} disabled={!canWork || saving === order.id} onChange={(event) => save(order, { phaseId: event.target.value || null })} slotProps={{ htmlInput: { 'aria-label': `Phase of ${order.number}` }, select: { displayEmpty: true } }} sx={{ minWidth: 150 }}>
                        <MenuItem value="">No Phase yet</MenuItem>
                        {job.phases.map((phase) => <MenuItem key={phase.id} value={phase.id}>Phase {phase.code}{phase.building ? `, Building ${phase.building}` : ''}</MenuItem>)}
                      </TextField>
                    ) : <Typography variant="body2">Phase {phases.join(', ')}</Typography>}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </TableContainer>
    </Box>
  )
}
