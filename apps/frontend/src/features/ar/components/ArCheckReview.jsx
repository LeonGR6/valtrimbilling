import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Alert, Box, Button, Checkbox, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, FormControlLabel,
  LinearProgress, MenuItem, Stack, TextField, Typography,
} from '@mui/material'
import { useToast } from '../../../components/common/Toasts'

import DateField from '../../../components/common/DateField.jsx'
import { CatalogEmptyState, CatalogPageHeader } from '../../../components/common/CatalogPage'
import { formatDay, formatMoment, formatUsd } from '../../../utils/format.js'
import { useArData, useCanWorkAr } from '../hooks/useArData.js'
import { checkState, checkTotals, parseAmount } from '../services/arRecord.js'
import {
  applyCheck, deleteCheck, findReferences, getCheck, readCheck, reopenCheck, saveCheck, voidCheck,
} from '../services/arRepository.js'
import { builderOptions, guessBuilder, proposeLines, referenceNumbers } from '../utils/arMatch.js'
import { ReasonDialog } from './ArBits.jsx'
import ArCheckFiles from './ArCheckFiles.jsx'
import ArCompare from './ArCompare.jsx'
import ArTargetDialog from './ArTargetDialog.jsx'

let lineCount = 0
const editableLines = (lines) => lines.map((line) => ({ ...line, amount: Number(line.amount).toFixed(2), key: `line-${lineCount += 1}` }))
const formOf = (check) => ({
  builderId: check.builderId ?? '', checkNumber: check.checkNumber, checkDate: check.checkDate, receivedOn: check.receivedOn,
  amount: check.amount === null ? '' : check.amount.toFixed(2), payer: check.payer, notes: check.notes, inQuickbooks: check.inQuickbooks,
})

/** One check: its file, what was read on it, and what it pays. */
export default function ArCheckReview({ checkId }) {
  const toast = useToast()
  const { ledger, error: loadError, reload: reloadLedger } = useArData({ withChecks: false })
  const canWork = useCanWorkAr()
  const navigate = useNavigate()
  const [check, setCheck] = useState(undefined)
  const [references, setReferences] = useState([])
  const [version, setVersion] = useState(0)
  const [draft, setDraft] = useState(null)
  const [picking, setPicking] = useState(null)
  const [asking, setAsking] = useState(null)
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState(null)
  const [saved, setSaved] = useState(false)
  const [hidden, setHidden] = useState(false)

  const reload = useCallback(() => { setVersion((value) => value + 1); reloadLedger() }, [reloadLedger])

  useEffect(() => {
    let active = true
    getCheck(checkId).then(async (row) => {
      const found = row?.status === 'DRAFT' && row.reading ? await findReferences(referenceNumbers(row.reading)) : []
      if (!active) return
      setReferences(found)
      setCheck(row)
    }).catch((failure) => { if (active) { setCheck((current) => current ?? null); setError(failure.message) } })
    return () => { active = false }
  }, [checkId, version])

  // The AI may still be reading it (the upload was left, or another person started it).
  const reading = check?.readStatus === 'READING'
  useEffect(() => {
    if (!reading) return undefined
    const timer = setInterval(() => setVersion((value) => value + 1), 5000)
    return () => clearInterval(timer)
  }, [reading])

  // What is on screen starts from the check, and starts again when the check in the database is another one.
  const propose = (form) => {
    const builderId = form.builderId || guessBuilder(ledger, check.reading, references) || null
    const source = check.reading ?? { payer: form.payer, memo: form.notes, lines: [] }
    return {
      form: { ...form, builderId: builderId ?? '' },
      lines: editableLines(proposeLines({ ledger, reading: { ...source, amount: parseAmount(form.amount) }, references, builderId })),
    }
  }
  if (ledger && check && draft?.of !== `${check.id}-${check.updatedAt}`) {
    const form = formOf(check)
    const start = check.status === 'DRAFT' && check.reading && check.lines.length === 0 ? propose(form) : { form, lines: editableLines(check.lines) }
    setDraft({ of: `${check.id}-${check.updatedAt}`, ...start })
  }

  const crumbs = [{ label: 'AR', to: '/ar' }, { label: check?.checkNumber ? `Check #${check.checkNumber}` : 'Check' }]
  if (check === null) {
    return (
      <Box><CatalogPageHeader breadcrumbs={crumbs} title="Check" />
        {error ? <Alert severity="error" sx={{ m: 3 }}>{error}</Alert> : <CatalogEmptyState title="This check is no longer here" description="It was deleted." action={<Button onClick={() => navigate('/ar')}>Go to AR</Button>} />}
      </Box>
    )
  }
  if (!check || !ledger || !draft) {
    return <Box><CatalogPageHeader breadcrumbs={crumbs} title="Check" />{loadError ? <Alert severity="error" sx={{ m: 3 }}>{loadError}</Alert> : <LinearProgress />}</Box>
  }

  const { form, lines } = draft
  const state = checkState(check)
  const editable = canWork && check.status === 'DRAFT' && !reading && !busy
  const amount = parseAmount(form.amount)
  const numbers = lines.map((line) => ({ ...line, amount: parseAmount(line.amount) ?? 0 }))
  const totals = checkTotals(amount ?? 0, numbers)
  const badLine = lines.some((line) => !parseAmount(line.amount))
  const setForm = (change) => { setSaved(false); setDraft((current) => ({ ...current, form: { ...current.form, ...change } })) }
  const setLines = (next) => { setSaved(false); setDraft((current) => ({ ...current, lines: next })) }

  const run = async (name, work) => {
    setBusy(name)
    setError(null)
    try {
      await work()
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(null)
    }
  }
  const save = () => saveCheck(check.id, { ...form, builderId: form.builderId || null, amount }, numbers, check.updatedAt)
  const saveDraft = () => run('save', async () => { await save(); setSaved(true); toast('Check saved as a draft.'); reload() })
  const apply = (acceptUnassigned) => run('apply', async () => {
    setAsking(null)
    const updatedAt = await save()
    try {
      await applyCheck(check.id, { acceptUnassigned, updatedAt })
      toast(`Check #${form.checkNumber} applied.`)
    } finally {
      // Saved, even when it could not be applied: what is on screen has to be of that version.
      reload()
    }
  })
  const chooseBuilder = (builderId) => {
    const next = { ...form, builderId }
    if (check.reading) setDraft((current) => ({ ...current, ...propose(next) }))
    else setDraft((current) => ({ ...current, form: next, lines: current.lines.filter((line) => ledger.jobById.get(line.jobId)?.builderId === builderId) }))
  }
  const missing = [!form.builderId && 'the Builder', !form.checkNumber.trim() && 'the check number', !(amount > 0) && 'the amount'].filter(Boolean)

  return (
    <Box>
      <CatalogPageHeader
        breadcrumbs={crumbs} title={check.checkNumber ? `Check #${check.checkNumber}` : 'New check'} titleAdornment={<Chip size="small" label={state.label} color={state.color} />}
        subtitle={check.status === 'APPLIED' ? `Applied ${formatMoment(check.appliedAt)}` : check.status === 'VOIDED' ? `Voided: ${check.voidReason}` : check.payer || 'Review what it pays, then apply it.'}
        actions={canWork && (
          <>
            {check.status === 'DRAFT' && <Button color="error" disabled={Boolean(busy) || reading} onClick={() => setAsking('delete')}>Delete</Button>}
            {check.status !== 'DRAFT' && <Button disabled={Boolean(busy)} onClick={() => run('reopen', async () => { await reopenCheck(check.id); toast(`Check #${check.checkNumber} is open again to correct.`); reload() })}>Open again to correct</Button>}
            {check.status === 'APPLIED' && <Button color="error" disabled={Boolean(busy)} onClick={() => setAsking('void')}>Void…</Button>}
          </>
        )}
      />
      <Stack spacing={2.5} sx={{ px: { xs: 2, md: 4 }, pt: 2.5 }}>
        {(error || loadError) && <Alert severity="error">{error || loadError}</Alert>}
        {(reading || busy === 'read') && <Alert severity="info" icon={<CircularProgress size={18} />}>The AI is reading the check. It can take a minute.</Alert>}
        {check.readStatus === 'FAILED' && <Alert severity="warning">{check.readError} You can type it in below.</Alert>}
        {check.status === 'DRAFT' && check.reading?.warnings?.length > 0 && (
          <Alert severity="warning"><Box component="ul" sx={{ m: 0, pl: 2 }}>{check.reading.warnings.map((warning) => <li key={warning}>{warning}</li>)}</Box></Alert>
        )}
        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(3, minmax(0, 1fr))', xl: 'minmax(0, 1.6fr) repeat(4, minmax(0, 1fr)) minmax(0, 1.4fr)' } }}>
          <TextField select size="small" label="Builder" value={form.builderId} disabled={!editable} onChange={(event) => chooseBuilder(event.target.value)} helperText={form.payer ? `Printed: ${form.payer}` : undefined}>
            {builderOptions(ledger).map(({ id, name }) => <MenuItem key={id} value={id}>{name}</MenuItem>)}
          </TextField>
          <TextField size="small" label="Check number" value={form.checkNumber} disabled={!editable} onChange={(event) => setForm({ checkNumber: event.target.value })} slotProps={{ htmlInput: { maxLength: 60 } }} />
          <TextField size="small" label="Amount" value={form.amount} disabled={!editable} onChange={(event) => setForm({ amount: event.target.value })} error={form.amount !== '' && !(amount > 0)} slotProps={{ htmlInput: { inputMode: 'decimal' } }} />
          <DateField size="small" label="Check date" value={form.checkDate} disabled={!editable} onChange={(checkDate) => setForm({ checkDate })} />
          <DateField size="small" label="Received on" value={form.receivedOn} disabled={!editable} onChange={(receivedOn) => setForm({ receivedOn })} />
          <TextField size="small" label="Notes" value={form.notes} disabled={!editable} onChange={(event) => setForm({ notes: event.target.value })} slotProps={{ htmlInput: { maxLength: 1000 } }} />
        </Box>
        <Box sx={{ display: 'grid', gap: 3, alignItems: 'start', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: check.files.length > 0 && !hidden ? 'minmax(0, 5fr) minmax(0, 8fr)' : 'minmax(0, 1fr)' } }}>
          {check.files.length > 0 && !hidden && <Box sx={{ position: { lg: 'sticky' }, top: 16 }}><ArCheckFiles files={check.files} page={check.reading?.page} onHide={() => setHidden(true)} /></Box>}
          <Box sx={{ minWidth: 0 }}>
            <Stack direction="row" useFlexGap sx={{ mb: 1.5, gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
              <Typography variant="h6" component="h2" sx={{ fontWeight: 700, flex: 1 }}>What it pays</Typography>
              {hidden && <Button size="small" onClick={() => setHidden(false)}>Show the check</Button>}
              {editable && check.files.length > 0 && <Button size="small" onClick={() => run('read', async () => { try { await readCheck(check.id) } finally { reload() } })}>{check.reading ? 'Read again with AI' : 'Read with AI'}</Button>}
              {editable && <Button size="small" disabled={!form.builderId || !(amount > 0)} onClick={() => setDraft((current) => ({ ...current, ...propose(form) }))}>Find what it pays</Button>}
            </Stack>
            <ArCompare
              ledger={ledger} check={check} form={form} lines={lines} editable={editable} showAfter={check.status === 'DRAFT' && !form.inQuickbooks}
              onChange={setLines} onInQuickbooks={(inQuickbooks) => setForm({ inQuickbooks })}
              onPick={(line) => (form.builderId ? setPicking({ line }) : setError('Choose the Builder first.'))}
            />
            {check.status === 'DRAFT' && (
              <FormControlLabel
                sx={{ mt: 1 }} control={<Checkbox size="small" checked={form.inQuickbooks} disabled={!editable} onChange={(event) => setForm({ inQuickbooks: event.target.checked })} />}
                label="This payment is already in QuickBooks" slotProps={{ typography: { variant: 'body2' } }}
              />
            )}
          </Box>
        </Box>
      </Stack>
      {/* Always in view: how much of the check has a place, and what to do with it. */}
      <Stack
        direction={{ xs: 'column', sm: 'row' }} spacing={2}
        sx={{ position: 'sticky', bottom: -1, zIndex: 2, mt: 2.5, px: { xs: 2, md: 4 }, py: 1.5, bgcolor: 'background.paper', borderTop: 1, borderColor: 'divider', alignItems: { sm: 'center' }, justifyContent: 'space-between' }}
      >
        <Box sx={{ flex: 1, maxWidth: 420 }}>
          <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums', mb: 0.75 }}>
            <b>{formatUsd(totals.assigned / 100)}</b> of {formatUsd(amount ?? 0)} has a place
            {totals.rest !== 0 && <Box component="span" sx={{ color: totals.rest > 0 ? 'warning.main' : 'error.main', fontWeight: 700 }}> · {totals.rest > 0 ? `${formatUsd(totals.rest / 100)} left` : `${formatUsd(-totals.rest / 100)} more than the check`}</Box>}
          </Typography>
          <LinearProgress variant="determinate" aria-label="How much of the check has a place" color={totals.rest === 0 ? 'success' : totals.rest > 0 ? 'warning' : 'error'} value={totals.total > 0 ? Math.max(0, Math.min(100, (totals.assigned / totals.total) * 100)) : 0} sx={{ borderRadius: 1 }} />
        </Box>
        {check.status !== 'DRAFT' && <Typography variant="body2" color="textSecondary">Received {formatDay(check.receivedOn, { empty: '—' })}</Typography>}
        {canWork && check.status === 'DRAFT' && (
          <Stack direction="row" useFlexGap sx={{ gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
            {saved && <Typography variant="body2" color="textSecondary" role="status">Saved</Typography>}
            {editable && missing.length > 0 && <Typography variant="body2" color="textSecondary">To apply it, fill in {missing.join(', ')}.</Typography>}
            <Button disabled={!editable || badLine} onClick={saveDraft}>Save draft</Button>
            <Button
              variant="contained" disabled={!editable || badLine || missing.length > 0 || totals.rest < 0} startIcon={busy === 'apply' ? <CircularProgress size={16} color="inherit" /> : null}
              onClick={() => (totals.rest > 0 ? setAsking('apply') : apply(false))}
            >
              Apply check
            </Button>
          </Stack>
        )}
      </Stack>

      {picking && (
        <ArTargetDialog
          ledger={ledger} builderId={form.builderId} line={picking.line} amount={picking.line ? parseAmount(picking.line.amount) : totals.rest > 0 ? totals.rest / 100 : null}
          onClose={() => setPicking(null)}
          onChoose={(chosen) => {
            const next = editableLines(chosen)
            setLines(picking.line ? lines.flatMap((line) => (line.key === picking.line.key ? next : [line])) : [...lines, ...next])
            setPicking(null)
          }}
        />
      )}
      {asking === 'void' && (
        <ReasonDialog title="Void this check" confirm="Void check" color="error" onClose={() => setAsking(null)} onConfirm={async (reason) => { await voidCheck(check.id, reason); toast(`Check #${check.checkNumber} voided.`); reload() }}>
          For a check that bounced or was never cashed. It stays in the list and no longer pays anything.
        </ReasonDialog>
      )}
      <Dialog open={asking === 'apply' || asking === 'delete'} onClose={() => setAsking(null)} maxWidth="xs">
        <DialogTitle>{asking === 'delete' ? 'Delete this check?' : 'Apply it with money left?'}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {asking === 'delete' ? 'Its file and what was read are deleted too. This cannot be undone.' : `${formatUsd(totals.rest / 100)} of the check has no place. It will be kept on the check, and does not count for any Lot or Phase.`}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAsking(null)}>Cancel</Button>
          {asking === 'delete'
            ? <Button variant="contained" color="error" onClick={() => run('delete', async () => { setAsking(null); await deleteCheck(check.id); toast('Check deleted.'); navigate('/ar') })}>Delete check</Button>
            : <Button variant="contained" onClick={() => apply(true)}>Apply anyway</Button>}
        </DialogActions>
      </Dialog>
    </Box>
  )
}
