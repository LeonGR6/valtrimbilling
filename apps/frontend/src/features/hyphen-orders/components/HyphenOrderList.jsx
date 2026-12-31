import { useMemo, useState } from 'react'
import { Box, Button, Link, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Tooltip, Typography } from '@mui/material'

import { CatalogEmptyState, CatalogSkeletonRows, focusRingSx } from '../../../components/common/CatalogPage'
import { formatMoney } from '../../../utils/format.js'
import { LINK_STATUS_HELP, builderChoices, filterOrders } from '../services/hyphenOrderRecord.js'
import { ORDER_VIEW_LABELS, WORK_LABELS, cleanTask, dayRange, inOrderView, lotName, nextStep, placeName, workKind } from '../services/hyphenToDo.js'
import { Filters, HyphenFilter } from './HyphenBits.jsx'
import { listTableSx } from './hyphenListStyles.js'

const PAGE = 200
const wide = { display: { xs: 'none', lg: 'table-cell' } }
const roomy = { display: { xs: 'none', md: 'table-cell' } }
const medium = { display: { xs: 'none', sm: 'table-cell' } }
const COLUMNS = 6

/** Every order, to look one up. The last column says what it asks for, the same words its panel opens with. */
export default function HyphenOrderList({ rows, toDo, linesByOrder, openOrderId, onOpen }) {
  const [view, setView] = useState('open')
  const [search, setSearch] = useState('')
  const [builder, setBuilder] = useState('all')
  const [shown, setShown] = useState(PAGE)
  const byOrder = useMemo(() => toDo?.byOrder ?? new Map(), [toDo])
  const options = useMemo(
    () => ORDER_VIEW_LABELS.map((option) => ({ ...option, count: rows?.filter((row) => inOrderView(option.value, row, byOrder)).length ?? 0 })),
    [rows, byOrder],
  )
  const choices = useMemo(() => builderChoices(rows ?? []), [rows])
  const visible = useMemo(
    () => filterOrders((rows ?? []).filter((row) => inOrderView(view, row, byOrder)), { search, builder }),
    [rows, view, byOrder, search, builder],
  )
  const open = (row) => onOpen(row.id, visible.map((order) => order.id))

  return (
    <>
      <Stack direction={{ xs: 'column', lg: 'row' }} spacing={1.5} sx={{ mb: 2, alignItems: { lg: 'center' }, justifyContent: 'space-between' }}>
        <HyphenFilter value={view} onChange={(next) => { setView(next); setShown(PAGE) }} label="Orders" options={options} />
        <Filters builder={builder} onBuilder={setBuilder} choices={choices} search={search} onSearch={setSearch} />
      </Stack>
      <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
        <Table size="small" sx={listTableSx}>
          <TableHead>
            <TableRow>
              <TableCell>Lot</TableCell>
              <TableCell sx={roomy}>What the builder ordered</TableCell>
              <TableCell sx={medium}>Dates</TableCell>
              <TableCell align="right">Total</TableCell>
              <TableCell sx={wide}>Valtrim Job</TableCell>
              <TableCell>Next step</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows === null && <CatalogSkeletonRows columns={COLUMNS} />}
            {rows !== null && visible.length === 0 && (
              <TableRow>
                <TableCell colSpan={COLUMNS}>
                  <CatalogEmptyState
                    title={rows.length > 0 ? 'Nothing matches' : 'Nothing from Hyphen yet'}
                    description={rows.length > 0 ? 'Try another search or filter.' : 'Orders show up here as soon as Hyphen sends them.'}
                  />
                </TableCell>
              </TableRow>
            )}
            {visible.slice(0, shown).map((row) => {
              const lines = linesByOrder.get(row.id) ?? []
              const kind = workKind(row, lines)
              const step = nextStep(row, byOrder.get(row.id), lines)
              return (
                <TableRow key={row.id} hover onClick={() => open(row)} sx={{ cursor: 'pointer' }} selected={row.id === openOrderId}>
                  <TableCell>
                    <Link
                      component="button" type="button" underline="hover" color="text.primary" variant="body2" sx={{ ...focusRingSx, fontWeight: 700, textAlign: 'left' }}
                      onClick={(event) => { event.stopPropagation(); open(row) }}
                    >
                      {lotName(row)}
                    </Link>
                    <Typography variant="body2" color="textSecondary">{kind === 'RECEIPT' ? 'Receipt only' : placeName(row)}</Typography>
                  </TableCell>
                  <TableCell sx={roomy}>
                    <Typography variant="body2">{cleanTask(row.taskName) || '—'}</Typography>
                    <Typography variant="body2" color="textSecondary">{[kind !== 'PO' && WORK_LABELS[kind], row.poNumber && `PO ${row.poNumber}`].filter(Boolean).join(', ')}</Typography>
                  </TableCell>
                  <TableCell sx={{ ...medium, whiteSpace: 'nowrap' }}>{dayRange(row.startDate, row.endDate) || '—'}</TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap', color: (row.orderTotal ?? 0) < 0 ? 'error.main' : undefined }}>
                    {kind === 'RECEIPT' ? '—' : formatMoney(row.orderTotal)}
                  </TableCell>
                  <TableCell sx={wide}>
                    {row.jobCode && row.linkStatus === 'LINKED' ? `Job ${row.jobCode}` : (
                      <Tooltip title={LINK_STATUS_HELP[row.linkStatus] ?? ''}>
                        <Typography variant="body2" color="textSecondary" component="span">{row.jobCode ? `Job ${row.jobCode}, no Lot` : '—'}</Typography>
                      </Tooltip>
                    )}
                  </TableCell>
                  <TableCell sx={{ maxWidth: 260 }}>
                    <Typography variant="body2" color={step.tone === 'default' ? 'textSecondary' : step.tone} sx={{ fontWeight: step.tone === 'default' ? 400 : 600 }}>{step.text}</Typography>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </TableContainer>
      {visible.length > shown && (
        <Box sx={{ textAlign: 'center', mt: 1.5 }}>
          <Button onClick={() => setShown((count) => count + PAGE)}>Show more ({visible.length - shown} left)</Button>
        </Box>
      )}
    </>
  )
}
