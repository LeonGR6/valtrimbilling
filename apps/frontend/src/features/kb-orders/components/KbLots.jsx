import { useMemo, useState } from 'react'
import { Box, Button, Chip, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Tooltip, Typography } from '@mui/material'

import { CatalogEmptyState, CatalogSkeletonRows } from '../../../components/common/CatalogPage'
import { formatDay, formatMoney } from '../../../utils/format.js'
import { describeMoney, lotReason } from '../services/kbLotStory.js'
import { countLots, filterLots, LOT_STATUS, LOT_VIEWS } from '../services/kbOrderRecord.js'
import { Difference, DrawTrack, KbFilter, OpenLot, StatusChip } from './KbBits.jsx'
import KbSearch from './KbSearch.jsx'
import { listTableSx } from './kbListStyles.js'

const PAGE = 200
const TOLD_BY_TRACK = ['DIFFERENT', 'WAITING', 'MATCHES']
const wide = { display: { xs: 'none', lg: 'table-cell' } }
const medium = { display: { xs: 'none', sm: 'table-cell' } }

/** Every Lot of the communities with a Job: what KB Home ordered against what Valtrim expects. */
export default function KbLots({ lots, onOpen }) {
  const [view, setView] = useState('problems')
  const [search, setSearch] = useState('')
  const [shown, setShown] = useState(PAGE)
  const counts = useMemo(() => countLots(lots ?? []), [lots])
  const visible = useMemo(() => filterLots(lots ?? [], { view, search }), [lots, view, search])

  return (
    <>
      <Stack direction={{ xs: 'column', lg: 'row' }} spacing={1.5} sx={{ mb: 2, alignItems: { lg: 'center' }, justifyContent: 'space-between' }}>
        <KbFilter
          value={view}
          onChange={(next) => { setView(next); setShown(PAGE) }}
          label="Comparison"
          options={LOT_VIEWS.map(({ value, label }) => ({ value, label, count: counts[value] }))}
        />
        <KbSearch value={search} onChange={setSearch} placeholder="Community, Job, Lot, address…" />
      </Stack>
      <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
        <Table size="small" sx={listTableSx}>
          <TableHead>
            <TableRow>
              <TableCell>Lot</TableCell>
              <TableCell sx={wide}>Job</TableCell>
              <TableCell>Draws</TableCell>
              <TableCell align="right" sx={medium}>Valtrim</TableCell>
              <TableCell align="right" sx={medium}>KB Home</TableCell>
              <TableCell align="right">Difference</TableCell>
              <TableCell sx={wide}>Last order</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {lots === null && <CatalogSkeletonRows columns={7} />}
            {lots !== null && visible.length === 0 && (
              <TableRow>
                <TableCell colSpan={7}>
                  <CatalogEmptyState
                    title={view === 'problems' && !search ? 'No differences' : 'Nothing matches'}
                    description={view === 'problems' && !search
                      ? 'Every Lot KB Home ordered has the amounts Valtrim expects.'
                      : 'Try another search or filter.'}
                  />
                </TableCell>
              </TableRow>
            )}
            {visible.slice(0, shown).map((lot) => (
              <TableRow
                key={`${lot.division}-${lot.communityId}-${lot.lotKey}-${lot.lotId ?? ''}`} hover sx={{ cursor: 'pointer' }} onClick={() => onOpen(lot, visible)}
              >
                <TableCell>
                  <OpenLot lot={lot.lotKey} community={lot.community} onClick={() => onOpen(lot, visible)} />
                  <Typography variant="body2" color="textSecondary">{lot.address}</Typography>
                </TableCell>
                <TableCell sx={wide}>
                  <Typography variant="body2">{lot.jobCode} {lot.jobCommunity}</Typography>
                  <Typography variant="body2" color="textSecondary">
                    {[lot.phase && `Phase ${lot.phase}`, lot.plan && `Plan ${lot.plan}`].filter(Boolean).join(', ')}
                  </Typography>
                </TableCell>
                <TableCell>
                  <DrawTrack draws={lot.draws} />
                  <Stack direction="row" spacing={0.75} useFlexGap sx={{ mt: lot.draws.length ? 0.5 : 0, alignItems: 'center', flexWrap: 'wrap' }}>
                    {TOLD_BY_TRACK.includes(lot.status)
                      ? (
                        <Box>
                          <Typography variant="caption" color="textSecondary" component="div">{lotReason(lot)}</Typography>
                          {lot.moneyDifferences.map((item) => (
                            <Typography key={item.code} variant="caption" color="error" component="div">{describeMoney(item)}</Typography>
                          ))}
                        </Box>
                      )
                      : <StatusChip meta={LOT_STATUS[lot.status]} />}
                    {lot.checkedAt && <Chip size="small" label="Checked" />}
                    {lot.rule && <Tooltip title={`Accepted by a rule: “${lot.rule}”`}><Chip size="small" label="By rule" /></Tooltip>}
                  </Stack>
                </TableCell>
                <TableCell align="right" sx={medium}>{formatMoney(lot.expected)}</TableCell>
                <TableCell align="right" sx={medium}>{formatMoney(lot.kb)}</TableCell>
                <TableCell align="right"><Difference value={lot.difference} /></TableCell>
                <TableCell sx={{ ...wide, whiteSpace: 'nowrap' }}>{formatDay(lot.lastSent, { empty: '—' })}</TableCell>
              </TableRow>
            ))}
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
