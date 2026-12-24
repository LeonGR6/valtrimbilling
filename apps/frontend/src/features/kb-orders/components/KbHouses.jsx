import { useCallback, useEffect, useState } from 'react'
import {
  Alert, Box, Button, Checkbox, CircularProgress, FormControlLabel, Stack, Switch, Table, TableBody, TableCell, TableContainer,
  TableHead, TableRow, Tooltip, Typography,
} from '@mui/material'
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded'

import { CatalogEmptyState, CatalogSkeletonRows } from '../../../components/common/CatalogPage'
import { KB_AUTOMATIC_READS_ENABLED, KB_BULK_PDFS_ENABLED } from '../../../config/appConfig.js'
import { useKbFiles } from '../hooks/useKbFiles.js'
import {
  canFill, fillable, filterHouses, HOUSE_VIEWS, houseKey,
} from '../services/kbHouse.js'
import { fillKbHouses, getKbHouses, rereadKbFiles, setKbFilesSchedule } from '../services/kbOrdersRepository.js'
import { KbFilter, OpenLot } from './KbBits.jsx'
import KbPdfButton from './KbPdfButton.jsx'
import KbSearch from './KbSearch.jsx'
import KbTakeValue from './KbTakeValue.jsx'
import { listTableSx } from './kbListStyles.js'

const HINT = {
  fill: 'In green, what the PDF of KB Home says and the Lot does not have. Take out the Lots you do not want to fill.',
  differences: 'When KB Home is right, use its address or Elevation here; a Plan is changed in the Sequence Sheet. Amounts and Options are in KB vs Valtrim.',
  waiting: 'The PDF of the order with the Options is not here yet, or could not be read well.',
  all: 'Every house KB Home has sent the order with the Options for.',
}

const EMPTY = {
  fill: { title: 'Nothing to fill', text: 'Every house with a PDF already has its address and Elevation.' },
  differences: { title: 'Every house is the same', text: 'The Plans, Elevations and addresses of the PDFs are the ones in Valtrim.' },
  waiting: { title: 'Every house is compared', text: 'New ones are asked for when KB Home sends or changes an order.' },
}

/** A value of the house: what Valtrim has, or what would be written. */
function Value({ value }) {
  if (!value || (value.state === 'NONE' && !value.valtrim)) return '—'
  if (value.state === 'EMPTY') {
    return <Box component="span" sx={{ color: 'success.main', fontWeight: 600 }}>+ {value.kb}</Box>
  }
  return (
    <>
      {value.valtrim ?? value.kb}
      {value.state === 'DIFFERENT' && (
        <Typography variant="caption" component="div" color="error" sx={{ fontWeight: 600 }}>KB Home: {value.kb}{value.ofPlan ? ` (the Plan says ${value.valtrim})` : ''}</Typography>
      )}
    </>
  )
}

/** The houses as the PDFs of KB Home describe them: what can be filled in Valtrim, and what is not the same. */
export default function KbHouses({ version, onOpenLot, onOpenPdf, onChanged }) {
  const [data, setData] = useState(null)
  const [view, setView] = useState('fill')
  const [search, setSearch] = useState('')
  const [left, setLeft] = useState([])
  const [filling, setFilling] = useState(false)
  const [rereading, setRereading] = useState(false)
  const [message, setMessage] = useState(null)
  const [error, setError] = useState(null)
  const [own, setOwn] = useState(0)
  const reload = useCallback(() => setOwn((value) => value + 1), [])
  const files = useKbFiles(reload)

  useEffect(() => {
    let active = true
    getKbHouses()
      .then((next) => { if (active) { setData(next); setError(null) } })
      .catch((loadError) => { if (active) { setError(loadError.message); setData((current) => current ?? { lots: [], waiting: {}, problems: [] }) } })
    return () => { active = false }
  }, [version, own])

  const lots = data?.lots ?? []
  const count = (name) => lots.filter(HOUSE_VIEWS[name]).length
  const rows = filterHouses(lots, { view, search })
  // Everything that can be filled starts chosen; a person takes out what should not be.
  const offered = rows.filter(canFill)
  const chosen = offered.filter((lot) => !left.includes(houseKey(lot)))
  const waiting = Object.entries(data?.waiting ?? {}).filter(([, number]) => number > 0)
  const missing = waiting.reduce((sum, [, number]) => sum + number, 0)

  const toggle = (lot) => setLeft((current) => (current.includes(houseKey(lot))
    ? current.filter((key) => key !== houseKey(lot))
    : [...current, houseKey(lot)]))

  const fill = async () => {
    setFilling(true)
    setMessage(null)
    try {
      const done = await fillKbHouses(chosen.map((lot) => ({
        division: lot.division, communityId: lot.communityId, lotKey: lot.lotKey, ...fillable(lot),
      })))
      setMessage(`Filled ${done.addresses} ${done.addresses === 1 ? 'address' : 'addresses'} and ${done.elevations} ${done.elevations === 1 ? 'Elevation' : 'Elevations'}.${
        done.skipped ? ` ${done.skipped} already had a value and stayed as they were.` : ''}`)
      reload()
      onChanged()
    } catch (fillError) {
      setError(fillError.message)
    } finally {
      setFilling(false)
    }
  }

  const taken = () => { reload(); onChanged() }

  const reread = async () => {
    setRereading(true)
    setMessage(null)
    setError(null)
    try {
      const read = await rereadKbFiles()
      setMessage(read ? `${read} ${read === 1 ? 'PDF' : 'PDFs'} read well now.` : 'They still cannot be read well. Their numbers are not used.')
      taken()
    } catch (rereadError) {
      setError(rereadError.message)
    } finally {
      setRereading(false)
    }
  }

  const changeSchedule = async (event) => {
    try {
      await setKbFilesSchedule(event.target.checked)
      reload()
    } catch (saveError) {
      setError(saveError.message)
    }
  }

  return (
    <>
      {[error, files.error].filter(Boolean).map((text) => <Alert key={text} severity="error" sx={{ mb: 2 }}>{text}</Alert>)}
      {!files.error && !files.downloading && data?.problems.map((problem) => (
        <Alert key={problem.division} severity="warning" sx={{ mb: 2 }}>{problem.name}: the last download stopped. {problem.error}</Alert>
      ))}
      {[message, files.message].filter(Boolean).map((text) => <Alert key={text} severity="success" sx={{ mb: 2 }}>{text}</Alert>)}

      <Stack direction={{ xs: 'column', lg: 'row' }} spacing={1.5} sx={{ mb: 1.5, alignItems: { lg: 'center' }, justifyContent: 'space-between' }}>
        <KbFilter
          value={view} onChange={setView} label="Houses"
          options={[
            { value: 'fill', label: 'To fill', count: count('fill') },
            { value: 'differences', label: 'House data differs', count: count('differences') },
            { value: 'waiting', label: 'Not compared', count: count('waiting') },
            { value: 'all', label: 'All', count: lots.length },
          ]}
        />
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { sm: 'center' } }}>
          {KB_AUTOMATIC_READS_ENABLED && (
            <Tooltip title="After each automatic read, downloads the PDFs that are missing or changed. KB Home may show those orders as viewed.">
              <FormControlLabel
                control={<Switch checked={data?.automatic ?? false} disabled={!data} onChange={changeSchedule} />}
                label="Automatic PDFs" slotProps={{ typography: { variant: 'body2', noWrap: true } }}
              />
            </Tooltip>
          )}
          {KB_BULK_PDFS_ENABLED && (missing > 0 || files.downloading) && (
            <Button
              variant="outlined" disabled={files.downloading} onClick={() => files.download(waiting.map(([division]) => division))}
              startIcon={files.downloading ? <CircularProgress size={16} color="inherit" /> : <DownloadRoundedIcon />} sx={{ flexShrink: 0 }}
            >
              {files.downloading ? `Downloading… ${files.saved} saved` : `Download ${missing} ${missing === 1 ? 'PDF' : 'PDFs'}`}
            </Button>
          )}
          <KbSearch value={search} onChange={setSearch} placeholder="Job, community, Lot, address…" />
        </Stack>
      </Stack>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ mb: 1.5, minHeight: 36, alignItems: { sm: 'center' }, justifyContent: 'space-between' }}>
        <Typography variant="body2" color="textSecondary">{HINT[view]}</Typography>
        {view === 'fill' && offered.length > 0 && (
          <Button variant="contained" disabled={filling || chosen.length === 0} onClick={fill} sx={{ flexShrink: 0 }}>
            Fill {chosen.length} {chosen.length === 1 ? 'Lot' : 'Lots'}
          </Button>
        )}
        {view === 'waiting' && data?.toReread > 0 && (
          <Button variant="outlined" disabled={rereading || files.downloading} onClick={reread} sx={{ flexShrink: 0 }}>
            {rereading ? 'Reading…' : `Read ${data.toReread} saved ${data.toReread === 1 ? 'PDF' : 'PDFs'} again`}
          </Button>
        )}
      </Stack>

      <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
        <Table size="small" sx={listTableSx}>
          <TableHead>
            <TableRow>
              {view === 'fill' && (
                <TableCell padding="checkbox">
                  <Checkbox
                    checked={offered.length > 0 && chosen.length === offered.length} indeterminate={chosen.length > 0 && chosen.length < offered.length}
                    disabled={offered.length === 0} onChange={() => setLeft(chosen.length === offered.length ? offered.map(houseKey) : [])}
                    slotProps={{ input: { 'aria-label': 'Choose every Lot' } }}
                  />
                </TableCell>
              )}
              <TableCell>Lot</TableCell>
              <TableCell>PDF</TableCell>
              <TableCell>Plan</TableCell>
              <TableCell>Elevation</TableCell>
              <TableCell>Address</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {data === null && <CatalogSkeletonRows columns={view === 'fill' ? 6 : 5} />}
            {data !== null && rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={view === 'fill' ? 6 : 5}>
                  <CatalogEmptyState
                    title={search ? 'Nothing matches' : lots.length ? EMPTY[view].title : 'No houses yet'}
                    description={search ? 'Try another search.' : lots.length ? (missing > 0 ? 'Download the PDFs that are missing to see more.' : EMPTY[view].text) : 'They appear once KB Home sends the order with their Options.'}
                  />
                </TableCell>
              </TableRow>
            )}
            {rows.map((lot) => (
              <TableRow key={houseKey(lot)} hover sx={{ cursor: 'pointer', verticalAlign: 'top' }} onClick={() => onOpenLot(lot, rows)}>
                {view === 'fill' && (
                  <TableCell padding="checkbox" onClick={(event) => event.stopPropagation()}>
                    <Checkbox
                      checked={!left.includes(houseKey(lot))} onChange={() => toggle(lot)}
                      slotProps={{ input: { 'aria-label': `Choose Job ${lot.jobCode} Lot ${lot.lotKey}` } }}
                    />
                  </TableCell>
                )}
                <TableCell>
                  <OpenLot lot={lot.lotKey} community={lot.community} onClick={() => onOpenLot(lot, rows)} />
                  <Typography variant="body2" color="textSecondary">Job {lot.jobCode}</Typography>
                </TableCell>
                <TableCell>
                  {lot.orderNumbers.map((orderNumber) => (
                    <KbPdfButton
                      key={orderNumber} onOpen={onOpenPdf}
                      order={{ orderNumber, file: lot.saved.includes(orderNumber) ? { id: orderNumber } : null }}
                    />
                  ))}
                </TableCell>
                {lot.pdf.plan ? (
                  <>
                    <TableCell>
                      <Value value={lot.pdf.plan} />
                      <Typography variant="body2" color="textSecondary" component="div">
                        {[lot.pdf.orientation, lot.pdf.colorScheme && `color ${lot.pdf.colorScheme}`].filter(Boolean).join(', ')}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Value value={lot.pdf.elevation} />
                      <KbTakeValue target={lot} field="elevation" value={lot.pdf.elevation} onDone={taken} />
                    </TableCell>
                    <TableCell sx={{ minWidth: 180 }}>
                      <Value value={lot.pdf.address} />
                      <KbTakeValue target={lot} field="address" value={lot.pdf.address} onDone={taken} />
                    </TableCell>
                  </>
                ) : (
                  <TableCell colSpan={3}>
                    <Typography variant="body2" color="textSecondary">{lot.error ?? 'PDF not downloaded yet'}</Typography>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </>
  )
}
