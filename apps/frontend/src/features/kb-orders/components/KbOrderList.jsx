import { useEffect, useState } from 'react'
import {
  Alert, Box, Button, Checkbox, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography,
} from '@mui/material'
import { useToast } from '../../../components/common/Toasts'
import TaskAltRoundedIcon from '@mui/icons-material/TaskAltRounded'

import { CatalogEmptyState, CatalogSkeletonRows } from '../../../components/common/CatalogPage'
import { formatDay, formatMoney } from '../../../utils/format.js'
import { describeKbChange, orderState } from '../services/kbOrderRecord.js'
import { listKbOrders, reviewKbOrders } from '../services/kbOrdersRepository.js'
import { KbFilter, OpenLot, StatusChip } from './KbBits.jsx'
import KbPdfButton from './KbPdfButton.jsx'
import KbSearch from './KbSearch.jsx'
import { listTableSx } from './kbListStyles.js'

const wide = { display: { xs: 'none', md: 'table-cell' } }
const medium = { display: { xs: 'none', sm: 'table-cell' } }
const describe = (order) => `${order.description}${order.type !== 'Work Order' ? ` (${order.type})` : ''}`

/** What KB Home did with the order, or that nothing changed. */
function Happened({ order }) {
  return (
    <>
      {order.attention || order.reviewedAt
        ? <StatusChip meta={orderState(order)} />
        : <Typography variant="body2" color="textSecondary">No changes</Typography>}
      {order.notes.map((note) => (
        <Typography key={note} variant="body2" color="warning" sx={{ fontWeight: 600 }}>{note}</Typography>
      ))}
      {order.attention !== 'GONE' && order.changes[0] && (
        <Typography variant="body2" color="textSecondary">{describeKbChange(order.changes[0])}</Typography>
      )}
    </>
  )
}

/** The orders: what is new, changed or gone since the last look, or all of them. */
export default function KbOrderList({ toReview, total, problems, version, neverRead, onOpen, onOpenPdf, onSeeProblems, onChanged }) {
  const toast = useToast()
  const [view, setView] = useState('REVIEW')
  const [search, setSearch] = useState('')
  const [words, setWords] = useState('')
  const [result, setResult] = useState(null)
  const [selected, setSelected] = useState([])
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => setWords(search), 300)
    return () => clearTimeout(timer)
  }, [search])

  useEffect(() => {
    let active = true
    listKbOrders({ view, search: words })
      .then((data) => { if (active) { setResult(data); setSelected([]); setError(null) } })
      .catch((loadError) => { if (active) { setError(loadError.message); setResult({ total: 0, orders: [] }) } })
    return () => { active = false }
  }, [view, words, version])

  const pending = result?.orders.filter((order) => order.attention).map((order) => order.orderNumber) ?? []
  const allSelected = pending.length > 0 && selected.length === pending.length

  const review = async () => {
    setSaving(true)
    try {
      await reviewKbOrders(selected)
      toast(`${selected.length} ${selected.length === 1 ? 'order' : 'orders'} marked as reviewed.`)
      onChanged()
    } catch (reviewError) {
      setError(reviewError.message)
    } finally {
      setSaving(false)
    }
  }

  const toggle = (orderNumber) => setSelected((current) => (current.includes(orderNumber)
    ? current.filter((value) => value !== orderNumber)
    : [...current, orderNumber]))

  const seen = result?.orders ?? []
  const withLot = seen.filter((order) => order.lotKey)
  // An order of the whole community has no Lot to open: its PDF tells what it is.
  const open = (order) => (order.lotKey ? onOpen(order, withLot) : onOpenPdf(order.orderNumber))
  return (
    <>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} sx={{ mb: 2, alignItems: { md: 'center' }, justifyContent: 'space-between' }}>
        <KbFilter
          value={view}
          onChange={(next) => { setView(next); setResult(null) }}
          label="Orders"
          options={[{ value: 'REVIEW', label: 'To review', count: toReview }, { value: 'ALL', label: 'All', count: total }]}
        />
        <Stack direction={{ xs: 'column-reverse', sm: 'row' }} spacing={1.5} sx={{ alignItems: { sm: 'center' } }}>
          {selected.length > 0 && (
            <Button variant="contained" disabled={saving} onClick={review} sx={{ flexShrink: 0 }}>Mark {selected.length} reviewed</Button>
          )}
          <KbSearch value={search} onChange={setSearch} placeholder="Order, community, Lot, address…" />
        </Stack>
      </Stack>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
        <Table size="small" sx={listTableSx}>
          <TableHead>
            <TableRow>
              <TableCell padding="checkbox">
                <Checkbox
                  checked={allSelected} indeterminate={selected.length > 0 && !allSelected} disabled={pending.length === 0}
                  onChange={() => setSelected(allSelected ? [] : pending)}
                  slotProps={{ input: { 'aria-label': 'Select every order to review' } }}
                />
              </TableCell>
              <TableCell>Lot</TableCell>
              <TableCell sx={medium}>What happened</TableCell>
              <TableCell sx={wide}>Order</TableCell>
              <TableCell align="right">Amount</TableCell>
              <TableCell sx={wide}>Sent</TableCell>
              <TableCell sx={wide}>PDF</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {result === null && <CatalogSkeletonRows columns={7} />}
            {result?.orders.length === 0 && (
              <TableRow>
                <TableCell colSpan={7}>
                  {neverRead ? <CatalogEmptyState title="No orders yet" description="They appear after the first read of KB Home." /> : view === 'REVIEW' && !words
                    ? (
                      <CatalogEmptyState
                        icon={<TaskAltRoundedIcon color="success" sx={{ fontSize: 36 }} aria-hidden="true" />}
                        title="Nothing to review" description="New, changed and cancelled KB Home orders appear here."
                        action={problems > 0 && (
                          <Button variant="outlined" onClick={onSeeProblems}>
                            See the {problems} {problems === 1 ? 'Lot that differs' : 'Lots that differ'} from Valtrim
                          </Button>
                        )}
                      />
                    )
                    : <CatalogEmptyState title="Nothing matches" description="Try another search." action={<Button onClick={() => setSearch('')}>Clear the search</Button>} />}
                </TableCell>
              </TableRow>
            )}
            {seen.map((order) => (
              <TableRow key={order.orderNumber} hover selected={selected.includes(order.orderNumber)} sx={{ cursor: 'pointer' }} onClick={() => open(order)}>
                <TableCell padding="checkbox" onClick={(event) => event.stopPropagation()}>
                  {order.attention && (
                    <Checkbox
                      checked={selected.includes(order.orderNumber)} onChange={() => toggle(order.orderNumber)}
                      slotProps={{ input: { 'aria-label': `Select order ${order.orderNumber}` } }}
                    />
                  )}
                </TableCell>
                <TableCell>
                  <OpenLot lot={order.lotKey} community={order.community} onClick={() => open(order)} />
                  <Typography variant="body2" color="textSecondary">
                    {order.address}{order.jobCode ? '' : `${order.address ? ', ' : ''}not in Valtrim`}
                  </Typography>
                  <Typography variant="body2" color="textSecondary" sx={{ display: { md: 'none' } }}>{describe(order)}, {order.orderNumber}</Typography>
                  <Box sx={{ mt: 0.5, display: { sm: 'none' } }}><Happened order={order} /></Box>
                </TableCell>
                <TableCell sx={{ ...medium, maxWidth: 300 }}><Happened order={order} /></TableCell>
                <TableCell sx={wide}>
                  <Typography variant="body2">{describe(order)}</Typography>
                  <Typography variant="body2" color="textSecondary">{order.orderNumber}</Typography>
                </TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap', fontWeight: 600, textDecoration: order.goneAt ? 'line-through' : undefined }}>
                  {formatMoney(order.amount)}
                </TableCell>
                <TableCell sx={{ ...wide, whiteSpace: 'nowrap' }}>{formatDay(order.dateSent, { empty: '—' })}</TableCell>
                <TableCell sx={wide}><KbPdfButton order={order} onOpen={onOpenPdf} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {result && result.total > seen.length && (
        <Typography variant="body2" color="textSecondary" sx={{ mt: 1 }}>
          Showing {seen.length} of {result.total}. Search to find the others.
        </Typography>
      )}
    </>
  )
}
