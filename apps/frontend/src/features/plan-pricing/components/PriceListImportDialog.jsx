import { Fragment, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Divider,
  FormControlLabel,
  IconButton,
  Stack,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  useMediaQuery,
} from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'
import { formatMoment } from '../../../utils/format.js'
import {
  applyPriceListImport,
  discardPriceListImport,
  getPriceListSettings,
  listPriceListImports,
  pastePriceList,
  previewPriceListImport,
  readPriceListDocuments,
  savePriceListSettings,
} from '../services/priceListImportRepository.js'
import {
  cleanPlanRenames,
  defaultExcluded,
  describeImportCounts,
  importChangesSomething,
  methodLabel,
  planRenamesProblem,
  priceListFileProblem,
  statusLabel,
} from '../utils/priceListImport.js'
import { changeCount, mergeComparedRows } from '../utils/priceListReviewLines.js'
import PriceListDownloadButton from './PriceListDownloadButton.jsx'
import PriceListFilePicker from './PriceListFilePicker.jsx'
import PriceListReview from './PriceListReview.jsx'

// Import prices from documents: upload a Job's pricing documents (or paste a price list JSON), review
// the rows, findings and questions next to what the Job has, and apply the rows you keep. Nothing
// reaches the catalog before Apply, and Apply saves exactly the read that was reviewed.

function SettingsPanel({ settings, onChange, disabled }) {
  const renames = settings.planRenames.length > 0 ? settings.planRenames : []
  const setRename = (index, key, value) => {
    const next = renames.map((rename, at) => (at === index ? { ...rename, [key]: value } : rename))
    onChange({ ...settings, planRenames: next })
  }
  return (
    <Stack spacing={1.5}>
      <Typography variant="subtitle2">Job settings</Typography>
      <Typography variant="body2" color="textSecondary">
        Decisions for this Job, used on every read: the code applies the renames and the $0 rule, and the AI follows the notes.
      </Typography>
      {renames.map((rename, index) => (
        <Stack key={index} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <TextField
            size="small"
            label="Plan in the documents"
            value={rename.from}
            onChange={(event) => setRename(index, 'from', event.target.value)}
            disabled={disabled}
            slotProps={{ htmlInput: { maxLength: 40 } }}
          />
          <Typography color="textSecondary">is now</Typography>
          <TextField
            size="small"
            label="Plan in the Job"
            value={rename.to}
            onChange={(event) => setRename(index, 'to', event.target.value)}
            disabled={disabled}
            slotProps={{ htmlInput: { maxLength: 40 } }}
          />
          <IconButton
            aria-label="Remove rename"
            size="small"
            disabled={disabled}
            onClick={() => onChange({ ...settings, planRenames: renames.filter((_, at) => at !== index) })}
          >
            <DeleteOutlineRoundedIcon fontSize="small" />
          </IconButton>
        </Stack>
      ))}
      <Box>
        <Button
          size="small"
          startIcon={<AddRoundedIcon />}
          disabled={disabled}
          onClick={() => onChange({ ...settings, planRenames: [...renames, { from: '', to: '' }] })}
          sx={{ textTransform: 'none' }}
        >
          Add Plan rename
        </Button>
      </Box>
      <FormControlLabel
        control={(
          <Switch
            checked={settings.keepZeroOptions}
            disabled={disabled}
            onChange={(event) => onChange({ ...settings, keepZeroOptions: event.target.checked })}
          />
        )}
        label="Keep $0 Options (standard, included, N/C)"
      />
      <TextField
        label="Notes for the reader"
        placeholder={'e.g. Plans 2 and 2X are one Plan. Split the $407 deadbolt out as its own Option.'}
        multiline
        minRows={3}
        value={settings.notes}
        onChange={(event) => onChange({ ...settings, notes: event.target.value })}
        disabled={disabled}
        slotProps={{ htmlInput: { maxLength: 4000 } }}
      />
    </Stack>
  )
}

function StartStep({
  files,
  setFiles,
  pasteMode,
  setPasteMode,
  pasteText,
  setPasteText,
  settings,
  setSettings,
  imports,
  jobCode,
  onOpenImport,
  busy,
}) {
  const problems = files.filter((file) => priceListFileProblem(file))
  return (
    <Stack direction={{ xs: 'column', md: 'row' }} spacing={3} divider={<Divider flexItem orientation="vertical" />}>
      <Stack spacing={2} sx={{ flex: 3, minWidth: 0 }}>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={pasteMode ? 'paste' : 'read'}
          onChange={(_, value) => value && setPasteMode(value === 'paste')}
        >
          <ToggleButton value="read" sx={{ textTransform: 'none' }}>Read documents</ToggleButton>
          <ToggleButton value="paste" sx={{ textTransform: 'none' }}>Paste JSON</ToggleButton>
        </ToggleButtonGroup>

        <PriceListFilePicker
          files={files}
          setFiles={setFiles}
          busy={busy}
          prompt={pasteMode
            ? 'Optional: add the documents too, so the code can look for each price in them.'
            : 'Drop the Job’s proposals, builder Excel sheets, contracts, exhibits, option lists and scans here.'}
        />

        {problems.length > 0 && <Alert severity="warning">Remove the files that cannot be read first.</Alert>}

        {pasteMode && (
          <TextField
            label="Price list JSON"
            placeholder='{"job": "", "files": [...], "rows": [...], ...}'
            helperText="The JSON the instructions return, run by hand in any AI chat. It goes through the same checks."
            multiline
            minRows={8}
            maxRows={16}
            value={pasteText}
            onChange={(event) => setPasteText(event.target.value)}
            disabled={busy}
            slotProps={{ input: { sx: { fontFamily: 'monospace', fontSize: 13 } } }}
          />
        )}

        {imports.length > 0 && (
          <Stack spacing={1}>
            <Typography variant="subtitle2">Earlier reads</Typography>
            {imports.map((item) => (
              <Stack key={item.id} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <Typography variant="body2" sx={{ minWidth: 150 }}>{formatMoment(item.createdAt)}</Typography>
                <Chip size="small" label={statusLabel(item.status)} color={item.status === 'needs_review' ? 'primary' : 'default'} variant="outlined" />
                <Typography variant="caption" color="textSecondary" sx={{ flex: 1, minWidth: 0 }} noWrap>
                  {item.status === 'failed' ? item.error : `${methodLabel(item.method)} · ${item.rows.length} ${item.rows.length === 1 ? 'row' : 'rows'} · ${item.files.length} ${item.files.length === 1 ? 'file' : 'files'}`}
                </Typography>
                {item.rows.length > 0 && <PriceListDownloadButton item={item} jobCode={jobCode} label="Excel" disabled={busy} />}
                {item.status === 'needs_review' && (
                  <Button size="small" disabled={busy} onClick={() => onOpenImport(item)} sx={{ textTransform: 'none' }}>
                    Review
                  </Button>
                )}
              </Stack>
            ))}
          </Stack>
        )}
      </Stack>
      <Box sx={{ flex: 2, minWidth: 0 }}>
        <SettingsPanel settings={settings} onChange={setSettings} disabled={busy} />
      </Box>
    </Stack>
  )
}

const EMPTY_SETTINGS = { planRenames: [], keepZeroOptions: false, notes: '' }

// `initialImport`: a read to open right away (the one a new Job was created from).
export default function PriceListImportDialog({ job, initialImport = null, onClose, onApplied }) {
  const jobId = job?.id
  const isPhone = useMediaQuery((theme) => theme.breakpoints.down('sm'))
  const [files, setFiles] = useState([])
  const [pasteMode, setPasteMode] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [settings, setSettings] = useState(EMPTY_SETTINGS)
  const [savedSettings, setSavedSettings] = useState(EMPTY_SETTINGS)
  const [imports, setImports] = useState([])
  const [current, setCurrent] = useState(initialImport)
  const [excluded, setExcluded] = useState(() => new Set(defaultExcluded(initialImport?.rows ?? [])))
  // The comparison with the Job, for the read and the rows kept it was asked for.
  const [comparison, setComparison] = useState({ key: null, id: null, data: null, error: null, rows: new Map() })
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [confirming, setConfirming] = useState(false)

  // The dialog is mounted when it opens, so every open starts clean.
  useEffect(() => {
    if (jobId == null) return undefined
    let active = true
    Promise.all([getPriceListSettings(jobId), listPriceListImports(jobId)])
      .then(([loaded, list]) => {
        if (!active) return
        const next = { planRenames: loaded.planRenames, keepZeroOptions: loaded.keepZeroOptions, notes: loaded.notes ?? '' }
        setSettings(next)
        setSavedSettings(next)
        setImports(list)
      })
      .catch((caught) => active && setError(caught.message))
    return () => {
      active = false
    }
  }, [jobId])

  // The comparison with the Job follows the rows that are kept.
  const excludedKey = useMemo(() => [...excluded].sort((a, b) => a - b).join(','), [excluded])
  const comparisonKey = current ? `${current.id}|${excludedKey}` : null
  useEffect(() => {
    if (!current) return undefined
    let active = true
    const key = `${current.id}|${excludedKey}`
    const list = excludedKey ? excludedKey.split(',').map(Number) : []
    const timer = setTimeout(() => {
      previewPriceListImport(current.id, list)
        .then((data) => active && setComparison((last) => ({
          key,
          id: current.id,
          data,
          error: null,
          rows: mergeComparedRows(last.id === current.id ? last.rows : new Map(), data),
        })))
        .catch((caught) => active && setComparison((last) => ({
          ...(last.id === current.id ? last : { id: current.id, data: null, rows: new Map() }),
          key,
          error: caught.message,
        })))
    }, 250)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [current, excludedKey])
  const previewLoading = Boolean(current) && comparison.key !== comparisonKey
  // The last comparison stays on screen while the next one is asked for; Apply waits for it.
  const preview = useMemo(
    () => (comparison.id === current?.id && comparison.data ? { ...comparison.data, rows: [...comparison.rows.values()] } : null),
    [comparison, current?.id],
  )
  const previewError = previewLoading ? null : comparison.error

  const openImport = (item) => {
    setCurrent(item)
    setExcluded(new Set(defaultExcluded(item.rows)))
    setError(null)
  }

  const settingsChanged = JSON.stringify({ ...settings, planRenames: cleanPlanRenames(settings.planRenames) })
    !== JSON.stringify({ ...savedSettings, planRenames: cleanPlanRenames(savedSettings.planRenames) })
  const renameProblem = planRenamesProblem(settings.planRenames)
  const fileProblem = files.some((file) => priceListFileProblem(file))

  const saveSettingsIfChanged = async () => {
    if (!settingsChanged) return
    const clean = { ...settings, planRenames: cleanPlanRenames(settings.planRenames) }
    await savePriceListSettings(jobId, clean)
    setSettings(clean)
    setSavedSettings(clean)
  }

  const run = async (label, action) => {
    setBusy(label)
    setError(null)
    setNotice(null)
    try {
      await action()
    } catch (caught) {
      setError(caught.message)
      listPriceListImports(jobId).then(setImports).catch(() => {})
    } finally {
      setBusy(null)
    }
  }

  const read = () => run('reading', async () => {
    await saveSettingsIfChanged()
    const item = pasteMode
      ? await pastePriceList(jobId, pasteText, files)
      : await readPriceListDocuments(jobId, files)
    openImport(item)
    setImports(await listPriceListImports(jobId))
  })

  const saveSettingsOnly = () => run('settings', async () => {
    await saveSettingsIfChanged()
    setNotice('Job settings saved. They apply from the next read.')
  })

  const discard = () => run('discarding', async () => {
    await discardPriceListImport(current.id)
    setCurrent(null)
    setImports(await listPriceListImports(jobId))
  })

  const apply = () => run('applying', async () => {
    const list = [...excluded].sort((a, b) => a - b)
    const result = await applyPriceListImport(current.id, list)
    setConfirming(false)
    await onApplied?.()
    setCurrent(null)
    setFiles([])
    setPasteText('')
    setImports(await listPriceListImports(jobId))
    setNotice(`Applied: ${describeImportCounts(result?.counts)}.`)
  })

  const canRead = !busy && !renameProblem && !fileProblem && (pasteMode ? pasteText.trim().length > 0 : files.length > 0)
  const canApply = !busy && !previewLoading && !previewError && preview && importChangesSomething(preview.counts)
  const changes = changeCount(preview?.counts)
  const changesLabel = `${changes} ${changes === 1 ? 'change' : 'changes'}`

  return (
    <Dialog
      open
      onClose={busy ? undefined : onClose}
      fullWidth
      fullScreen={isPhone}
      maxWidth="xl"
      scroll="paper"
      // The review fills the window, so its table scrolls and not the whole dialog.
      slotProps={{ paper: { sx: current ? { height: { sm: 'calc(100% - 64px)' } } : undefined } }}
    >
      <DialogTitle sx={{ pr: 6 }}>
        Import prices from documents · Job {job?.code}
        <IconButton aria-label="Close" onClick={onClose} disabled={Boolean(busy)} sx={{ position: 'absolute', right: 12, top: 12 }}>
          <CloseRoundedIcon />
        </IconButton>
      </DialogTitle>
      <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column' }}>
        <Stack spacing={2} sx={{ flex: 1, minHeight: { md: current ? 0 : undefined } }}>
          {error && <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>}
          {notice && <Alert severity="success" onClose={() => setNotice(null)}>{notice}</Alert>}
          {renameProblem && <Alert severity="warning">{renameProblem}</Alert>}
          {busy === 'reading' && (
            <Alert severity="info" icon={<CircularProgress size={18} />}>
              {pasteMode ? 'Checking the price list…' : 'Reading the documents. With AI this can take a few minutes…'}
            </Alert>
          )}
          {current ? (
            <PriceListReview
              key={current.id}
              item={current}
              jobCode={job?.code}
              preview={preview}
              previewLoading={previewLoading}
              previewError={previewError}
              excluded={excluded}
              setExcluded={setExcluded}
            />
          ) : (
            <StartStep
              files={files}
              setFiles={setFiles}
              pasteMode={pasteMode}
              setPasteMode={setPasteMode}
              pasteText={pasteText}
              setPasteText={setPasteText}
              settings={settings}
              setSettings={setSettings}
              imports={imports}
              jobCode={job?.code}
              onOpenImport={openImport}
              busy={Boolean(busy)}
            />
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 1.5 }}>
        {current ? (
          <Fragment>
            <Button color="error" onClick={discard} disabled={Boolean(busy)} sx={{ textTransform: 'none', mr: 'auto' }}>
              Set this read aside
            </Button>
            <Button onClick={() => setCurrent(null)} disabled={Boolean(busy)} sx={{ textTransform: 'none' }}>
              Back
            </Button>
            <Button variant="contained" disableElevation onClick={() => setConfirming(true)} disabled={!canApply} sx={{ textTransform: 'none' }}>
              {previewLoading ? 'Comparing…' : canApply || busy ? `Apply ${changesLabel}` : 'Nothing to apply'}
            </Button>
          </Fragment>
        ) : (
          <Fragment>
            <Button onClick={saveSettingsOnly} disabled={Boolean(busy) || !settingsChanged || Boolean(renameProblem)} sx={{ textTransform: 'none', mr: 'auto' }}>
              Save Job settings
            </Button>
            <Button onClick={onClose} disabled={Boolean(busy)} sx={{ textTransform: 'none' }}>
              Close
            </Button>
            <Button variant="contained" disableElevation onClick={read} disabled={!canRead} sx={{ textTransform: 'none' }}>
              {pasteMode ? 'Check the price list' : 'Read documents'}
            </Button>
          </Fragment>
        )}
      </DialogActions>

      <Dialog open={confirming} onClose={busy ? undefined : () => setConfirming(false)}>
        <DialogTitle>Apply {changesLabel} to Job {job?.code}?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {describeImportCounts(preview?.counts)}. Prices are saved the same way Edit prices saves them. Nothing is deleted.
          </DialogContentText>
          {excluded.size > 0 && (
            <DialogContentText sx={{ mt: 1 }}>
              {excluded.size} {excluded.size === 1 ? 'row is' : 'rows are'} left out.
            </DialogContentText>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirming(false)} disabled={Boolean(busy)} sx={{ textTransform: 'none' }}>Cancel</Button>
          <Button variant="contained" disableElevation onClick={apply} disabled={Boolean(busy)} sx={{ textTransform: 'none' }}>
            {busy === 'applying' ? 'Applying…' : 'Apply'}
          </Button>
        </DialogActions>
      </Dialog>
    </Dialog>
  )
}
