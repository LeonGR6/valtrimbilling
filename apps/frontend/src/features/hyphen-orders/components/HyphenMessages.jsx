import { useMemo, useState } from 'react'
import { Chip, Link, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Tooltip, Typography } from '@mui/material'

import { CatalogEmptyState, CatalogSkeletonRows, focusRingSx } from '../../../components/common/CatalogPage'
import { formatMoment, formatMoney } from '../../../utils/format.js'
import { BADGE_HELP, builderChoices, filterInbox, reviewedHelp } from '../services/hyphenOrderRecord.js'
import { cleanTask, lotName, placeName } from '../services/hyphenToDo.js'
import { Filters, HyphenFilter, KindChip } from './HyphenBits.jsx'
import { listTableSx } from './hyphenListStyles.js'

const wide = { display: { xs: 'none', lg: 'table-cell' } }
const medium = { display: { xs: 'none', sm: 'table-cell' } }

/** Everything Hyphen sent, one row per message, just as it came: to look something up, not to work from. */
export default function HyphenMessages({ rows, openMessageId, onOpen }) {
  const [status, setStatus] = useState('all')
  const [search, setSearch] = useState('')
  const [builder, setBuilder] = useState('all')
  const options = useMemo(() => {
    const seen = rows?.filter((row) => row.reviewedAt).length ?? 0
    return [
      { value: 'all', label: 'All', count: rows?.length ?? 0 },
      { value: 'pending', label: 'Not seen', count: (rows?.length ?? 0) - seen },
      { value: 'reviewed', label: 'Seen', count: seen },
    ]
  }, [rows])
  const choices = useMemo(() => builderChoices(rows ?? []), [rows])
  const visible = useMemo(() => filterInbox(rows ?? [], { status, search, builder }), [rows, status, search, builder])

  return (
    <>
      <Stack direction={{ xs: 'column', lg: 'row' }} spacing={1.5} sx={{ mb: 2, alignItems: { lg: 'center' }, justifyContent: 'space-between' }}>
        <HyphenFilter value={status} onChange={setStatus} label="Messages" options={options} />
        <Filters builder={builder} onBuilder={setBuilder} choices={choices} search={search} onSearch={setSearch} />
      </Stack>
      <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
        <Table size="small" sx={listTableSx}>
          <TableHead>
            <TableRow>
              <TableCell>Received</TableCell>
              <TableCell>Type</TableCell>
              <TableCell>Lot</TableCell>
              <TableCell sx={wide}>Order and PO</TableCell>
              <TableCell sx={wide}>Task</TableCell>
              <TableCell align="right" sx={medium}>Total</TableCell>
              <TableCell sx={medium}>Seen</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows === null && <CatalogSkeletonRows columns={7} />}
            {rows !== null && visible.length === 0 && (
              <TableRow>
                <TableCell colSpan={7}>
                  <CatalogEmptyState
                    title={rows.length > 0 ? 'Nothing matches' : 'Nothing from Hyphen yet'}
                    description={rows.length > 0 ? 'Try another search or filter.' : 'Messages show up here as soon as Hyphen sends them.'}
                  />
                </TableCell>
              </TableRow>
            )}
            {visible.map((row) => (
              <TableRow key={row.id} hover onClick={() => onOpen(row.id)} sx={{ cursor: 'pointer' }} selected={row.id === openMessageId}>
                <TableCell sx={{ whiteSpace: { sm: 'nowrap' } }}>
                  <Link
                    component="button" type="button" underline="hover" color="text.primary" variant="body2" sx={{ ...focusRingSx, textAlign: 'left' }}
                    onClick={(event) => { event.stopPropagation(); onOpen(row.id) }}
                  >
                    {formatMoment(row.receivedAt)}
                  </Link>
                </TableCell>
                <TableCell><KindChip row={row} /></TableCell>
                <TableCell>
                  {row.lot
                    ? <Typography variant="body2"><strong>{lotName(row)}</strong>, {placeName(row)}</Typography>
                    : <Typography variant="body2" color="textSecondary">Order {row.orderId ?? '—'}</Typography>}
                </TableCell>
                <TableCell sx={wide}>
                  <Typography variant="body2">{row.orderId ?? '—'}</Typography>
                  <Typography variant="body2" color="textSecondary">{row.poNumber}</Typography>
                </TableCell>
                <TableCell sx={wide}>{cleanTask(row.taskName) || '—'}</TableCell>
                <TableCell align="right" sx={medium}>{formatMoney(row.orderTotal)}</TableCell>
                <TableCell sx={medium}>
                  {row.reviewedAt
                    ? <Tooltip title={reviewedHelp(row.reviewNote)}><Chip size="small" variant="outlined" label="Seen" /></Tooltip>
                    : <Tooltip title={BADGE_HELP.pending}><Typography variant="body2" color="textSecondary" component="span" noWrap>Not yet</Typography></Tooltip>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </>
  )
}
