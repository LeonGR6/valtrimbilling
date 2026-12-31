import { useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import { Alert, Box, Button, Divider, Drawer, IconButton, Link, Stack, Tooltip, Typography } from '@mui/material'
import { useToast } from '../../../components/common/Toasts'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'

import { formatDay } from '../../../utils/format.js'
import { undoAdjustment } from '../services/arRepository.js'
import { Difference, Figure, Money, StateChip } from './ArBits.jsx'

function MoneyLine({ entry, ledger }) {
  const invoice = ledger.packageById.get(entry.packageId)
  const from = entry.via === 'CLOSED'
    ? 'Package closed as paid, with no invoice in QuickBooks'
    : entry.via === 'QUICKBOOKS'
      ? `QuickBooks, invoice ${invoice?.invoiceNumber ?? ''}`
      : <>Check {entry.checkId ? <Link component={RouterLink} to={`/ar/checks/${entry.checkId}`}>#{entry.checkNumber}</Link> : entry.checkNumber}{entry.receivedOn ? `, ${formatDay(entry.receivedOn)}` : ''}</>
  return (
    <Stack direction="row" spacing={1} sx={{ justifyContent: 'space-between' }}>
      <Typography variant="body2" color="textSecondary">
        {from}
        {entry.spread && <Tooltip title="The invoice was paid in part and nobody said which Lots that was for, so it is shared by all of them."><Box component="span" tabIndex={0} sx={{ borderBottom: '1px dotted', ml: 0.5 }}>shared by its Lots</Box></Tooltip>}
      </Typography>
      <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}><Money cents={entry.amount} color="success.dark" /></Typography>
    </Stack>
  )
}

/** One Lot: what each Draw, Options, Hardware… is worth, what paid it and what is missing. */
export default function ArLotDrawer({ ledger, lotId, canWork, onRemove, onChanged, onClose }) {
  const toast = useToast()
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const lot = ledger.lotById.get(lotId)
  const job = ledger.jobById.get(lot.jobId)
  const phase = ledger.phaseById.get(lot.phaseId)
  const undo = async (id) => {
    setBusy(true)
    setError(null)
    try {
      await undoAdjustment(id)
      toast(`Lot ${lot.number}: the difference counts again.`)
      onChanged()
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Drawer anchor="right" open onClose={onClose} slotProps={{ paper: { sx: { width: { xs: 1, sm: 520 } }, 'aria-label': `Lot ${lot.number}` } }}>
      <Stack direction="row" spacing={1} sx={{ px: 2.5, py: 2, alignItems: 'flex-start', borderBottom: 1, borderColor: 'divider' }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="h6" component="h2" sx={{ fontWeight: 800 }}>Lot {lot.number}</Typography>
          <Typography variant="body2" color="textSecondary">{[`${job.code} ${job.community}`, `Phase ${phase.code}`, lot.plan].filter(Boolean).join(' · ')}</Typography>
        </Box>
        <StateChip state={lot.state} />
        <IconButton size="small" onClick={onClose} aria-label="Close"><CloseRoundedIcon /></IconButton>
      </Stack>
      <Box sx={{ p: 2.5, overflowY: 'auto' }}>
        <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 2 }}>
          <Figure label="Worth"><Money cents={lot.expected} /></Figure>
          <Figure label="Received"><Money cents={lot.received} color="success.dark" /></Figure>
          <Figure label="Still missing" hint={lot.difference !== 0 ? <>Short: <Difference cents={lot.difference} /></> : null}><Money cents={lot.left} /></Figure>
        </Stack>
        {canWork && lot.difference !== 0 && <Button size="small" variant="outlined" sx={{ mt: 2 }} onClick={() => onRemove(lot)}>Remove the difference…</Button>}
        {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
        <Stack divider={<Divider />} spacing={1.5} sx={{ mt: 2.5 }}>
          {lot.parts.map((part) => {
            const invoices = part.sources.map((source) => ledger.packageById.get(source.packageId)).filter((item) => item?.invoiced).map((item) => item.invoiceNumber)
            return (
              <Box key={part.key}>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                  <Typography sx={{ fontWeight: 700, flex: 1 }}>{part.label}</Typography>
                  <StateChip state={part.state} />
                  <Typography sx={{ minWidth: 96, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}><Money cents={part.settles ? part.covers : part.expected} dash={false} /></Typography>
                </Stack>
                {invoices.length > 0 && <Typography variant="body2" color="textSecondary">Invoice {invoices.join(', ')}</Typography>}
                {part.kind === 'OPTIONS' && lot.options.map((option) => (
                  <Stack key={`${option.code}-${option.name}`} direction="row" spacing={1} sx={{ justifyContent: 'space-between' }}>
                    <Typography variant="body2" color="textSecondary">{[option.code, option.name].filter(Boolean).join(' ')}</Typography>
                    <Typography variant="body2" color="textSecondary" sx={{ fontVariantNumeric: 'tabular-nums' }}><Money cents={option.amount} /></Typography>
                  </Stack>
                ))}
                {part.money.map((entry, index) => <MoneyLine key={index} entry={entry} ledger={ledger} />)}
                {part.adjustments.map((item) => (
                  <Stack key={item.id} direction="row" spacing={1} sx={{ alignItems: 'baseline', justifyContent: 'space-between' }}>
                    <Typography variant="body2" color="textSecondary">
                      Difference removed: {item.reason}{item.by ? ` (${item.by})` : ''}
                      {canWork && <Button size="small" disabled={busy} onClick={() => undo(item.id)} sx={{ ml: 0.5, py: 0, textTransform: 'none' }}>Put it back</Button>}
                    </Typography>
                    <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}><Money cents={item.amount} /></Typography>
                  </Stack>
                ))}
                {part.difference !== 0 && !part.settles && (
                  <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
                    <Typography variant="body2">{part.difference > 0 ? 'Short' : 'Over'}</Typography>
                    <Typography variant="body2"><Difference cents={part.difference} /></Typography>
                  </Stack>
                )}
              </Box>
            )
          })}
          {lot.parts.length === 0 && <Typography variant="body2" color="textSecondary">This Lot has no prices and nothing billed yet.</Typography>}
        </Stack>
      </Box>
    </Drawer>
  )
}
