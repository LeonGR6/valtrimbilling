import { useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Link,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material'

import { formatCurrency, formatDate } from '../../draw-invoice/utils/drawInvoiceFormatters.js'
import { createHyphenExtras, dismissHyphenExtra } from '../services/hyphenExtrasRepository.js'
import { describeCreatedExtras, toCreateExtrasPayload } from '../utils/hyphenExtras.js'

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`

function ExtraRow({ item, included, busy, onInclude, onDismiss }) {
  return (
    <TableRow sx={{ '& > td': { verticalAlign: 'top' }, opacity: included ? 1 : 0.5 }}>
      <TableCell padding="checkbox">
        <Checkbox
          size="small"
          checked={included}
          onChange={onInclude}
          slotProps={{ input: { 'aria-label': `Create the Extra / CO of PO ${item.poNumber}` } }}
          sx={{ py: 0 }}
        />
      </TableCell>
      <TableCell sx={{ whiteSpace: 'nowrap' }}>
        <Typography variant="body2" sx={{ fontWeight: 700 }}>#{item.jobCode} · Lot {item.lot}</Typography>
        <Typography variant="caption" color="text.secondary">{item.community}</Typography>
      </TableCell>
      <TableCell>
        <Typography variant="body2">{item.scope}</Typography>
        {!item.hasReason && (
          <Typography variant="caption" color="warning.main" component="div">The builder gives no reason.</Typography>
        )}
        {item.withoutPo && (
          <Typography variant="caption" color="text.secondary" component="div">
            {item.withoutPo.number} already has this Lot and amount: only its PO # is added.
          </Typography>
        )}
      </TableCell>
      <TableCell sx={{ whiteSpace: 'nowrap' }}>{item.poNumber}</TableCell>
      <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }} color={item.total < 0 ? 'error.main' : 'text.primary'}>
          {formatCurrency(item.total)}
        </Typography>
        {item.kind === 'BACK_CHARGE' && <Chip size="small" color="error" variant="outlined" label="Back charge" sx={{ height: 20, mt: 0.25 }} />}
      </TableCell>
      <TableCell align="right">
        <Button size="small" color="inherit" disabled={busy} onClick={onDismiss} sx={{ whiteSpace: 'nowrap' }}>Not an Extra</Button>
      </TableCell>
    </TableRow>
  )
}

function ChangeOrderLink({ changeOrder }) {
  return <Link component={RouterLink} to={`/change-orders/${changeOrder.id}`} color="inherit" sx={{ fontWeight: 700 }}>{changeOrder.number}</Link>
}

/**
 * The Extras / COs the Hyphen orders bring, already filled in: the person checks them and confirms them together.
 * `groups` comes from `useHyphenExtras`; `onChanged(message)` runs after something was saved.
 */
export default function HyphenExtras({ groups, onChanged }) {
  // The ones taken out, so an order that arrives later is ticked like the rest.
  const [excluded, setExcluded] = useState(() => new Set())
  const [showDismissed, setShowDismissed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { ready, waiting, finished, different, dismissed } = groups
  const chosen = ready.filter((item) => !excluded.has(item.orderId))

  if (ready.length + waiting.length + finished.length + different.length + dismissed.length === 0) return null

  const run = async (work) => {
    setBusy(true)
    setError('')
    try {
      onChanged(await work())
    } catch (saveError) {
      setError(saveError.message)
    } finally {
      setBusy(false)
    }
  }
  const dismiss = (item, value) => run(async () => {
    await dismissHyphenExtra(item.orderId, value)
    return ''
  })
  const toggle = (orderId) => setExcluded((current) => {
    const next = new Set(current)
    if (!next.delete(orderId)) next.add(orderId)
    return next
  })

  return (
    <Box component="section" aria-label="From Hyphen">
      <Typography variant="subtitle2" component="h2" fontWeight={700}>From Hyphen</Typography>
      <Stack spacing={1.5} sx={{ mt: 1.25 }}>
        {error && <Alert severity="error" onClose={() => setError('')}>{error}</Alert>}

        {ready.length > 0 && (
          <Paper variant="outlined" sx={{ borderRadius: 2, overflow: 'hidden' }}>
            <Box sx={{ px: 2, py: 1.5 }}>
              <Typography sx={{ fontWeight: 600 }}>
                Hyphen filled in {plural(ready.length, 'Extra / CO', 'Extras / COs')}. Check that {ready.length === 1 ? 'it is' : 'they are'} right and confirm.
              </Typography>
            </Box>
            <TableContainer>
              <Table size="small" aria-label="Extras / COs filled in by Hyphen">
                <TableHead>
                  <TableRow>
                    <TableCell padding="checkbox" />
                    <TableCell>Job · Lot</TableCell>
                    <TableCell>Scope of Work</TableCell>
                    <TableCell>PO</TableCell>
                    <TableCell align="right">Amount</TableCell>
                    <TableCell />
                  </TableRow>
                </TableHead>
                <TableBody>
                  {ready.map((item) => (
                    <ExtraRow
                      key={item.orderId}
                      item={item}
                      included={!excluded.has(item.orderId)}
                      busy={busy}
                      onInclude={() => toggle(item.orderId)}
                      onDismiss={() => dismiss(item, true)}
                    />
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ p: 2, alignItems: { sm: 'center' } }}>
              <Button
                variant="contained"
                size="large"
                disabled={busy || chosen.length === 0}
                onClick={() => run(async () => describeCreatedExtras(await createHyphenExtras(toCreateExtrasPayload(chosen))))}
              >
                {busy ? 'Saving…' : `Confirm ${plural(chosen.length, 'Extra / CO', 'Extras / COs')}`}
              </Button>
              <Typography variant="body2" color="text.secondary">
                They are created as Pending: an approver still has to approve them.
                {chosen.some((item) => item.kind === 'BACK_CHARGE') && ' A back charge is only recorded here: its credit is made in QuickBooks.'}
              </Typography>
            </Stack>
          </Paper>
        )}

        {finished.length > 0 && (
          <Alert severity="info">
            <strong>Work already accepted by the builder, still not approved here:</strong>
            {finished.map(({ order, changeOrder }) => (
              <Box key={`${order.orderId}-${changeOrder.id}`}>
                <ChangeOrderLink changeOrder={changeOrder} /> · #{changeOrder.jobCode} {changeOrder.community}
                {changeOrder.lots ? `, Lot ${changeOrder.lots}` : ''} · {formatCurrency(changeOrder.amount)}
                {order.completedAt ? ` · accepted ${formatDate(order.completedAt)}` : ''}
              </Box>
            ))}
          </Alert>
        )}

        {different.length > 0 && (
          <Alert severity="warning">
            {different.map(({ order, changeOrder, amount, reason }) => (
              <Box key={`${order.orderId}-${changeOrder.id}-${reason}`}>
                <ChangeOrderLink changeOrder={changeOrder} />{' '}
                {reason === 'cancelled'
                  ? `is still open, but the builder cancelled PO ${order.poNumber}.`
                  : `is for ${formatCurrency(amount)}, but PO ${order.poNumber} is for ${formatCurrency(order.total)}.`}
              </Box>
            ))}
          </Alert>
        )}

        {waiting.length > 0 && (
          <Typography variant="body2" color="text.secondary">
            {plural(waiting.length, 'Extra is', 'Extras are')} waiting for {waiting.length === 1 ? 'its' : 'their'} Job:{' '}
            {[...new Set(waiting.map((item) => item.subdivision))].join(', ')}.
          </Typography>
        )}

        {dismissed.length > 0 && (
          <Box>
            <Link component="button" type="button" variant="body2" onClick={() => setShowDismissed((value) => !value)}>
              {showDismissed ? 'Hide' : 'Show'} {dismissed.length} marked as not an Extra
            </Link>
            {showDismissed && dismissed.map((item) => (
              <Stack key={item.orderId} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <Typography variant="body2">PO {item.poNumber} · {item.scope} · {formatCurrency(item.total)}</Typography>
                <Button size="small" disabled={busy} onClick={() => dismiss(item, false)}>Bring back</Button>
              </Stack>
            ))}
          </Box>
        )}
      </Stack>
    </Box>
  )
}
