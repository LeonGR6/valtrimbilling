import { useMemo, useState } from 'react'
import {
  Alert, Autocomplete, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, FormGroup, MenuItem, Stack,
  TextField, ToggleButton, ToggleButtonGroup, Typography,
} from '@mui/material'

import { parseAmount } from '../services/arRecord.js'
import { toDollars } from '../utils/arLedger.js'
import { linesForParts } from '../utils/arMatch.js'
import { Money } from './ArBits.jsx'

const KINDS = [{ value: 'LOTS', label: 'Lots' }, { value: 'INVOICE', label: 'Invoice' }, { value: 'CHANGE_ORDER', label: 'Extra / CO' }, { value: 'PHASE', label: 'Phase' }]
const sameId = (option, value) => option.id === value.id
const phaseName = (phase) => `Phase ${phase.code}${phase.building ? `, Building ${phase.building}` : ''}`

function firstKind(line) {
  if (!line || line.kind === 'UNASSIGNED') return 'LOTS'
  return ['INVOICE', 'CHANGE_ORDER', 'PHASE'].includes(line.kind) ? line.kind : 'LOTS'
}

/** Chooses what an amount pays. `line` is the one to change, or null for a new one; `onChoose(lines)` gets the result. */
export default function ArTargetDialog({ ledger, builderId, line, amount: startAmount, onChoose, onClose }) {
  const [kind, setKind] = useState(firstKind(line))
  const [jobId, setJobId] = useState(line?.jobId ?? null)
  const [phaseId, setPhaseId] = useState(line?.phaseId ?? '')
  const [lotIds, setLotIds] = useState(line?.lotId ? [line.lotId] : [])
  const [groups, setGroups] = useState(line?.lotId && line.kind !== 'CHANGE_ORDER' ? [[line.kind, line.draw ?? '', line.event ?? ''].join('|')] : [])
  const [invoiceId, setInvoiceId] = useState(line?.kind === 'INVOICE' ? line.packageId : null)
  const [orderId, setOrderId] = useState(line?.changeOrderId ?? null)
  const [amountText, setAmountText] = useState(startAmount ? startAmount.toFixed(2) : '')

  const jobs = useMemo(() => ledger.jobs.filter((job) => job.builderId === builderId), [ledger, builderId])
  const jobIds = useMemo(() => new Set(jobs.map((job) => job.id)), [jobs])
  const job = jobIds.has(jobId) ? ledger.jobById.get(jobId) : null
  const phase = job?.phases.find((item) => item.id === phaseId) ?? null
  const lots = phase?.lots.filter((lot) => lotIds.includes(lot.id)) ?? []
  // The Draws, Options… of the Lots chosen, with what they still owe together.
  const choices = new Map()
  for (const part of lots.flatMap((lot) => lot.parts)) {
    if (part.kind === 'CHANGE_ORDER') continue
    const key = [part.kind, part.draw ?? '', part.event ?? ''].join('|')
    const known = choices.get(key) ?? { label: part.label, left: 0, parts: [] }
    choices.set(key, { ...known, left: known.left + part.left, parts: [...known.parts, part] })
  }
  const parts = groups.flatMap((key) => choices.get(key)?.parts ?? [])
  const invoices = useMemo(() => [...ledger.packageById.values()].filter((item) => item.invoiced && jobIds.has(item.jobId))
    .sort((a, b) => Number(b.left > 0) - Number(a.left > 0) || String(b.invoiceNumber).localeCompare(String(a.invoiceNumber), 'en', { numeric: true })), [ledger, jobIds])
  const orders = useMemo(() => [...ledger.orderById.values()].filter((order) => jobIds.has(order.jobId)), [ledger, jobIds])
  const invoice = invoices.find((item) => item.id === invoiceId) ?? null
  const order = orders.find((item) => item.id === orderId) ?? null

  const owed = kind === 'LOTS' ? parts.reduce((sum, part) => sum + part.left, 0)
    : kind === 'INVOICE' ? invoice?.left ?? 0
      : kind === 'CHANGE_ORDER' ? order?.parts.reduce((sum, part) => sum + (part.settles ? part.covers - part.received - part.removed : part.left), 0) ?? 0 : 0
  const amount = amountText.trim() ? parseAmount(amountText) : owed > 0 ? toDollars(owed) : null
  const ready = { LOTS: parts.length > 0, INVOICE: invoice, CHANGE_ORDER: order, PHASE: phase }[kind] && amount

  const choose = () => {
    const base = { printed: line?.printed ?? '', phaseId: null, lotId: null, draw: null, event: null, packageId: null, changeOrderId: null, amount, level: 'CHOSEN' }
    if (kind === 'LOTS') onChoose(linesForParts(parts, amount).map((item) => ({ ...item, printed: base.printed })))
    if (kind === 'INVOICE') onChoose([{ ...base, kind, jobId: invoice.jobId, phaseId: invoice.phaseId ?? null, packageId: invoice.id }])
    if (kind === 'CHANGE_ORDER') onChoose([{ ...base, kind, jobId: order.jobId, phaseId: order.phaseId ?? null, changeOrderId: order.id, packageId: order.parts[0]?.sources[0]?.packageId ?? null }])
    if (kind === 'PHASE') onChoose([{ ...base, kind, jobId: job.id, phaseId: phase.id }])
  }

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>What does it pay?</DialogTitle>
      <DialogContent>
        {line?.printed && <Typography variant="body2" color="textSecondary" sx={{ mb: 2 }}>Printed on the check: “{line.printed}”</Typography>}
        <ToggleButtonGroup exclusive size="small" value={kind} onChange={(event, value) => value && setKind(value)} aria-label="Kind of payment" sx={{ mb: 2.5 }}>
          {KINDS.map(({ value, label }) => <ToggleButton key={value} value={value} sx={{ px: 2, textTransform: 'none' }}>{label}</ToggleButton>)}
        </ToggleButtonGroup>
        <Stack spacing={2}>
          {(kind === 'LOTS' || kind === 'PHASE') && (
            <>
              <Autocomplete
                size="small" options={jobs} value={job} isOptionEqualToValue={sameId} getOptionLabel={(item) => `${item.code} ${item.community}`}
                onChange={(event, next) => { setJobId(next?.id ?? null); setPhaseId(next?.phases.length === 1 ? next.phases[0].id : ''); setLotIds([]); setGroups([]) }}
                renderInput={(params) => <TextField {...params} label="Job" />}
              />
              <TextField select size="small" label="Phase" value={phase ? phaseId : ''} disabled={!job} onChange={(event) => { setPhaseId(event.target.value); setLotIds([]); setGroups([]) }}>
                {(job?.phases ?? []).map((item) => <MenuItem key={item.id} value={item.id}>{phaseName(item)}</MenuItem>)}
              </TextField>
            </>
          )}
          {kind === 'LOTS' && (
            <>
              <Autocomplete
                multiple disableCloseOnSelect size="small" disabled={!phase} options={phase?.lots ?? []} value={lots} isOptionEqualToValue={sameId}
                getOptionLabel={(lot) => lot.number} onChange={(event, next) => setLotIds(next.map((lot) => lot.id))}
                renderInput={(params) => <TextField {...params} label="Lots" />}
              />
              {phase && lots.length < phase.lots.length && <Button size="small" onClick={() => setLotIds(phase.lots.map((lot) => lot.id))} sx={{ alignSelf: 'flex-start', mt: '4px !important' }}>All the Lots of the Phase</Button>}
              {choices.size > 0 && (
                <FormGroup aria-label="What it pays of these Lots">
                  {[...choices].map(([key, { label, left }]) => (
                    <FormControlLabel
                      key={key} control={<Checkbox size="small" checked={groups.includes(key)} onChange={(event) => setGroups((list) => (event.target.checked ? [...list, key] : list.filter((item) => item !== key)))} />}
                      label={<Typography variant="body2">{label} · {left > 0 ? <>owes <Money cents={left} /></> : 'nothing missing'}</Typography>}
                    />
                  ))}
                </FormGroup>
              )}
            </>
          )}
          {kind === 'INVOICE' && (
            <Autocomplete
              size="small" options={invoices} value={invoice} isOptionEqualToValue={sameId} onChange={(event, next) => setInvoiceId(next?.id ?? null)}
              getOptionLabel={(item) => `${item.invoiceNumber} · ${ledger.jobById.get(item.jobId).code} ${ledger.jobById.get(item.jobId).community}`}
              renderOption={(props, item) => (
                <li {...props} key={item.id}><Typography variant="body2">Invoice {item.invoiceNumber} · {ledger.jobById.get(item.jobId).code} {ledger.jobById.get(item.jobId).community} · {item.left > 0 ? <>owes <Money cents={item.left} /></> : 'paid'}</Typography></li>
              )}
              renderInput={(params) => <TextField {...params} label="Invoice" />}
            />
          )}
          {kind === 'CHANGE_ORDER' && (
            <Autocomplete
              size="small" options={orders} value={order} isOptionEqualToValue={sameId} onChange={(event, next) => setOrderId(next?.id ?? null)}
              getOptionLabel={(item) => [item.number, item.poNumber && `PO ${item.poNumber}`, item.title, ledger.jobById.get(item.jobId).code].filter(Boolean).join(' · ')}
              renderInput={(params) => <TextField {...params} label="Extra / CO" />}
            />
          )}
          {kind === 'PHASE' && <Alert severity="info">Money of the Phase with no Lot. It covers what its Lots came short.</Alert>}
          <TextField
            size="small" label="Amount" value={amountText} onChange={(event) => setAmountText(event.target.value)} placeholder={owed > 0 ? toDollars(owed).toFixed(2) : ''}
            error={amountText.trim() !== '' && parseAmount(amountText) === null} sx={{ maxWidth: 220 }}
            helperText={kind === 'LOTS' && parts.length > 1 ? 'Shared by what each one owes' : owed > 0 ? <>It owes <Money cents={owed} /></> : ' '}
          />
        </Stack>
      </DialogContent>
      <DialogActions><Button onClick={onClose}>Cancel</Button><Button variant="contained" disabled={!ready} onClick={choose}>Use this</Button></DialogActions>
    </Dialog>
  )
}
