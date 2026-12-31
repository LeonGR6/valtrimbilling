import { useMemo, useState } from 'react'
import { Box, Chip, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Tooltip, Typography } from '@mui/material'

import { CatalogEmptyState, CatalogSkeletonRows } from '../../../components/common/CatalogPage'
import { useKbSections } from '../hooks/useKbSections.js'
import { formatDay, formatMoney, formatSignedMoney } from '../../../utils/format.js'
import { describeMoney, lotReason } from '../services/kbLotStory.js'
import { countLots, filterLots, LOT_STATUS, LOT_VIEWS } from '../services/kbOrderRecord.js'
import { inScope, sectionDifference } from '../services/kbSections.js'
import { Difference, DrawTrack, KbFilter, OpenLot, StatusChip } from './KbBits.jsx'
import KbSearch from './KbSearch.jsx'
import { KbScope, KbSectionRows } from './KbSections.jsx'
import { listTableSx } from './kbListStyles.js'

const TOLD_BY_TRACK = ['DIFFERENT', 'WAITING', 'MATCHES']
const wide = { display: { xs: 'none', lg: 'table-cell' } }
const medium = { display: { xs: 'none', sm: 'table-cell' } }

const describeLots = (lots) => {
  const { count } = sectionDifference(lots)
  return `${lots.length} ${lots.length === 1 ? 'Lot' : 'Lots'}${count && count < lots.length ? `, ${count} with another amount` : ''}`
}

/** What the differences of a Job or a Phase add up to. */
function SectionDifference({ lots }) {
  const { count, total } = sectionDifference(lots)
  if (!count) return null
  return (
    <Tooltip title="What KB Home ordered over (+) or under (−) what Valtrim expects, all together.">
      <Typography variant="body2" sx={{ fontWeight: 700, whiteSpace: 'nowrap', color: total ? 'error.main' : 'text.secondary' }}>{total ? formatSignedMoney(total) : formatMoney(0)}</Typography>
    </Tooltip>
  )
}

/** Every Lot of the communities with a Job: what KB Home ordered against what Valtrim expects, by Job and Phase. */
export default function KbLots({ lots, choices, buildings, scope, onScope, onOpen }) {
  const [view, setView] = useState('problems')
  const [search, setSearch] = useState('')
  const { job, phase } = scope
  const own = useMemo(() => inScope(lots ?? [], { job, phase }), [lots, job, phase])
  const counts = useMemo(() => countLots(own), [own])
  const visible = useMemo(() => filterLots(own, { view, search }), [own, view, search])
  const opened = useKbSections(visible, buildings, [view, job, phase].join('/'))
  const open = (lot) => onOpen(lot, opened.ordered)

  return (
    <>
      <Stack direction={{ xs: 'column', lg: 'row' }} spacing={1.5} sx={{ mb: 1.5, alignItems: { lg: 'center' }, justifyContent: 'space-between' }}>
        <KbFilter
          value={view}
          onChange={setView}
          label="Comparison"
          options={LOT_VIEWS.map(({ value, label }) => ({ value, label, count: counts[value] }))}
        />
        <KbSearch value={search} onChange={setSearch} placeholder="Community, Job, Lot, address…" />
      </Stack>
      <KbScope choices={choices} scope={scope} onChange={onScope} opened={opened} />
      <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
        <Table size="small" sx={listTableSx}>
          <TableHead>
            <TableRow>
              <TableCell>Lot</TableCell>
              <TableCell sx={wide}>Plan</TableCell>
              <TableCell>Draws</TableCell>
              <TableCell sx={wide}>Last order</TableCell>
              <TableCell align="right" sx={medium}>Valtrim</TableCell>
              <TableCell align="right" sx={medium}>KB Home</TableCell>
              <TableCell align="right">Difference</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {lots === null && <CatalogSkeletonRows columns={7} />}
            {lots !== null && visible.length === 0 && (
              <TableRow>
                <TableCell colSpan={7}>
                  <CatalogEmptyState
                    title={view === 'problems' && !search ? (job ? 'No differences here' : 'No differences') : 'Nothing matches'}
                    description={view === 'problems' && !search
                      ? 'Every Lot KB Home ordered has the amounts Valtrim expects.'
                      : 'Try another search, filter, Job or Phase.'}
                  />
                </TableCell>
              </TableRow>
            )}
            <KbSectionRows
              opened={opened} columns={7} detail={describeLots} end={(some) => <SectionDifference lots={some} />}
              renderLot={(lot) => (
              <TableRow
                key={`${lot.division}-${lot.communityId}-${lot.lotKey}-${lot.lotId ?? ''}`} hover sx={{ cursor: 'pointer' }} onClick={() => open(lot)}
              >
                <TableCell>
                  <OpenLot lot={lot.lotKey} onClick={() => open(lot)} />
                  <Typography variant="body2" color="textSecondary">{lot.address}</Typography>
                </TableCell>
                <TableCell sx={wide}>
                  <Typography variant="body2">{lot.plan ?? '—'}</Typography>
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
                <TableCell sx={{ ...wide, whiteSpace: 'nowrap' }}>{formatDay(lot.lastSent, { empty: '—' })}</TableCell>
                <TableCell align="right" sx={medium}>{formatMoney(lot.expected)}</TableCell>
                <TableCell align="right" sx={medium}>{formatMoney(lot.kb)}</TableCell>
                <TableCell align="right"><Difference value={lot.difference} /></TableCell>
              </TableRow>
            )}
            />
          </TableBody>
        </Table>
      </TableContainer>
    </>
  )
}
