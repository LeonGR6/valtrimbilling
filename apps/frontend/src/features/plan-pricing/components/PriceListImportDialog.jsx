import { Fragment, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Checkbox,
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
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tabs,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'
import { formatMoment, formatMoney } from '../../../utils/format.js'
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
  billingTermEntries,
  cleanPlanRenames,
  defaultExcluded,
  describeImportCounts,
  importChangesSomething,
  methodLabel,
  notInDocuments,
  planRenamesProblem,
  priceListFileProblem,
  reviewRows,
  rowNeedsReview,
  statusLabel,
  worstFlag,
} from '../utils/priceListImport.js'
import PriceListDownloadButton from './PriceListDownloadButton.jsx'
import PriceListFilePicker from './PriceListFilePicker.jsx'

// Import prices from documents: upload a Job's pricing documents (or paste a price list JSON), review
// the rows, findings and questions next to what the Job has, and apply the rows you keep. Nothing
// reaches the catalog before Apply, and Apply saves exactly the read that was reviewed.

const LEVEL_COLORS = { error: 'error', warning: 'warning', info: 'info' }
const ACTION_LABELS = { new: 'New', price_change: 'Changes', same: 'Same' }
const ACTION_COLORS = { new: 'success', price_change: 'warning', same: 'default' }

function money(value) {
  if (value === null || value === undefined || value === '') return '—'
  const number = Number(value)
  return Number.isFinite(number) ? formatMoney(number) : String(value)
}

function LevelChip({ level }) {
  return <Chip size="small" color={LEVEL_COLORS[level] ?? 'default'} variant="outlined" label={level} sx={{ textTransform: 'capitalize', minWidth: 72 }} />
}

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

function RowsTable({ rows, excluded, onToggle, onToggleAll, filter }) {
  const visible = rows.filter((row) => {
    if (filter === 'changes') return row.action === 'new' || row.action === 'price_change' || row.rename
    if (filter === 'review') return rowNeedsReview(row)
    return true
  })
  const selectable = rows.filter((row) => !row.blocked)
  const keptCount = selectable.filter((row) => !excluded.has(row.index)).length
  return (
    <TableContainer sx={{ maxHeight: '58vh', border: 1, borderColor: 'divider', borderRadius: 1 }}>
      <Table size="small" stickyHeader>
        <TableHead>
          <TableRow>
            <TableCell padding="checkbox">
              <Checkbox
                size="small"
                checked={selectable.length > 0 && keptCount === selectable.length}
                indeterminate={keptCount > 0 && keptCount < selectable.length}
                onChange={(event) => onToggleAll(event.target.checked)}
                slotProps={{ input: { 'aria-label': 'Keep every row' } }}
              />
            </TableCell>
            <TableCell>Plan</TableCell>
            <TableCell>OPT #</TableCell>
            <TableCell sx={{ minWidth: 200 }}>Description / Plan name</TableCell>
            <TableCell align="right">Price</TableCell>
            <TableCell align="right">Hardware</TableCell>
            <TableCell align="right">In the Job now</TableCell>
            <TableCell>Change</TableCell>
            <TableCell sx={{ minWidth: 260 }}>Checks</TableCell>
            <TableCell sx={{ minWidth: 160 }}>Source</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {visible.map((row) => {
            const kept = !row.blocked && !excluded.has(row.index)
            const isPlan = row.kind !== 'option'
            const worst = worstFlag(row.flags)
            return (
              <TableRow
                key={row.index}
                hover
                sx={{
                  bgcolor: isPlan ? 'action.hover' : undefined,
                  opacity: kept ? 1 : 0.55,
                  '& td': { verticalAlign: 'top' },
                }}
              >
                <TableCell padding="checkbox">
                  <Tooltip title={row.blocked ? 'This row has an error and cannot be applied' : ''}>
                    <span>
                      <Checkbox
                        size="small"
                        checked={kept}
                        disabled={row.blocked}
                        onChange={() => onToggle(row.index)}
                        slotProps={{ input: { 'aria-label': `Keep row ${row.index + 1}` } }}
                      />
                    </span>
                  </Tooltip>
                </TableCell>
                <TableCell sx={{ fontWeight: isPlan ? 700 : 400, whiteSpace: 'nowrap' }}>
                  {row.plan}
                  {row.kind === 'utility' && <Chip size="small" label="Utility" sx={{ ml: 1 }} />}
                </TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{row.option}</TableCell>
                <TableCell>{isPlan ? row.planName : row.description}</TableCell>
                <TableCell align="right" sx={{ fontWeight: isPlan ? 700 : 400, whiteSpace: 'nowrap' }}>{money(row.price)}</TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>{isPlan ? money(row.hardwarePrice) : ''}</TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap', color: 'text.secondary' }}>
                  {row.action === 'new' || row.action === null
                    ? '—'
                    : row.currentNotApplicable
                      ? 'NA'
                      : `${money(row.currentPrice)}${isPlan && row.currentHardwarePrice != null ? ` + ${money(row.currentHardwarePrice)}` : ''}`}
                </TableCell>
                <TableCell>
                  {!kept ? (
                    <Chip size="small" label="Left out" variant="outlined" />
                  ) : row.action ? (
                    <Chip size="small" label={ACTION_LABELS[row.action]} color={ACTION_COLORS[row.action]} variant={row.action === 'same' ? 'outlined' : 'filled'} />
                  ) : null}
                  {row.rename && kept && <Typography variant="caption" sx={{ display: 'block' }}>Name filled in</Typography>}
                </TableCell>
                <TableCell>
                  {row.flags.map((flag, at) => (
                    <Typography key={at} variant="caption" sx={{ display: 'block' }} color={LEVEL_COLORS[flag.level] ?? 'textPrimary'}>
                      {flag.message}
                    </Typography>
                  ))}
                  {row.check && (
                    <Typography variant="caption" sx={{ display: 'block' }} color={worst ? 'textSecondary' : 'textPrimary'}>
                      Reader: {row.check}
                    </Typography>
                  )}
                  {row.note && <Typography variant="caption" sx={{ display: 'block' }} color="textSecondary">{row.note}</Typography>}
                </TableCell>
                <TableCell>
                  <Typography variant="caption" color="textSecondary">{row.source}</Typography>
                </TableCell>
              </TableRow>
            )
          })}
          {visible.length === 0 && (
            <TableRow>
              <TableCell colSpan={10}>
                <Typography variant="body2" color="textSecondary">
                  {filter === 'review' ? 'The checks found nothing to review in these rows.' : 'No rows to show.'}
                </Typography>
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </TableContainer>
  )
}

function FindingsList({ item }) {
  const findings = [
    ...item.checks.map((finding) => ({ ...finding, by: 'Code' })),
    ...item.findings.map((finding) => ({ ...finding, by: 'Reader' })),
  ].sort((a, b) => ['error', 'warning', 'info'].indexOf(a.level) - ['error', 'warning', 'info'].indexOf(b.level))
  return (
    <Stack spacing={2}>
      {item.questions.length > 0 && (
        <Alert severity="info">
          <Typography variant="subtitle2">Questions for Valtrim</Typography>
          <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
            {item.questions.map((question, index) => <li key={index}><Typography variant="body2">{question}</Typography></li>)}
          </Box>
          <Typography variant="caption">Answer them in the Job settings notes and read again, or decide row by row here.</Typography>
        </Alert>
      )}
      {item.readFiles.length > 0 && (
        <Box>
          <Typography variant="subtitle2" sx={{ mb: 1 }}>Files, as the reader identified them</Typography>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>File</TableCell>
                <TableCell>Type</TableCell>
                <TableCell>Date / revision</TableCell>
                <TableCell>Used for</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {item.readFiles.map((file, index) => (
                <TableRow key={index}>
                  <TableCell>{file.name}</TableCell>
                  <TableCell>{file.type}</TableCell>
                  <TableCell>{file.date}</TableCell>
                  <TableCell>{file.used_for}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      )}
      <Box>
        <Typography variant="subtitle2" sx={{ mb: 1 }}>Findings</Typography>
        {findings.length === 0 ? (
          <Typography variant="body2" color="textSecondary">No findings.</Typography>
        ) : (
          <Table size="small">
            <TableBody>
              {findings.map((finding, index) => (
                <TableRow key={index}>
                  <TableCell sx={{ width: 90 }}><LevelChip level={finding.level} /></TableCell>
                  <TableCell sx={{ width: 70 }}><Typography variant="caption" color="textSecondary">{finding.by}</Typography></TableCell>
                  <TableCell sx={{ width: 200 }}>{finding.where}</TableCell>
                  <TableCell>{finding.message}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Box>
    </Stack>
  )
}

function TermsTable({ terms }) {
  return (
    <Stack spacing={1}>
      <Typography variant="body2" color="textSecondary">
        What the documents say about billing, for comparing with the Builder Billing Setup. Nothing here is saved to the setup.
      </Typography>
      <Table size="small">
        <TableBody>
          {billingTermEntries(terms).map((entry) => (
            <TableRow key={entry.key}>
              <TableCell sx={{ width: 200, fontWeight: 600 }}>{entry.label}</TableCell>
              <TableCell sx={{ whiteSpace: 'pre-wrap' }}>{entry.value || '—'}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Stack>
  )
}

function SimpleList({ rows, empty, columns }) {
  if (rows.length === 0) return <Typography variant="body2" color="textSecondary">{empty}</Typography>
  return (
    <Table size="small">
      <TableHead>
        <TableRow>{columns.map((column) => <TableCell key={column.key}>{column.label}</TableCell>)}</TableRow>
      </TableHead>
      <TableBody>
        {rows.map((row, index) => (
          <TableRow key={index}>{columns.map((column) => <TableCell key={column.key}>{row[column.key] ?? ''}</TableCell>)}</TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

function ReviewStep({ item, jobCode, preview, previewLoading, previewError, excluded, setExcluded }) {
  const [tab, setTab] = useState('rows')
  const [filter, setFilter] = useState('all')
  const rows = useMemo(() => reviewRows(item.rows, preview), [item.rows, preview])
  const blockedCount = rows.filter((row) => row.blocked).length
  const reviewCount = rows.filter(rowNeedsReview).length
  const findingCount = item.checks.length + item.findings.length
  const { missing, onlyOptions } = notInDocuments(rows, preview)

  const toggle = (index) => setExcluded((current) => {
    const next = new Set(current)
    if (next.has(index)) next.delete(index)
    else next.add(index)
    return next
  })
  const toggleAll = (keep) => setExcluded(keep ? new Set(defaultExcluded(item.rows)) : new Set(rows.map((row) => row.index)))

  return (
    <Stack spacing={2}>
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
        <Chip size="small" label={methodLabel(item.method)} color="primary" variant="outlined" />
        {item.model && <Chip size="small" label={item.model} variant="outlined" />}
        <Chip size="small" label={`${item.files.length} ${item.files.length === 1 ? 'file' : 'files'}`} variant="outlined" />
        {previewLoading ? (
          <CircularProgress size={16} />
        ) : preview ? (
          <Typography variant="body2" sx={{ fontWeight: 600 }}>{describeImportCounts(preview.counts)}</Typography>
        ) : null}
        <Box sx={{ ml: 'auto' }}>
          <PriceListDownloadButton
            item={item}
            jobCode={jobCode}
            preview={preview}
            excluded={excluded}
            disabled={previewLoading}
            variant="outlined"
          />
        </Box>
      </Stack>
      {previewError && <Alert severity="error">{previewError}</Alert>}
      {blockedCount > 0 && (
        <Alert severity="error">
          {blockedCount} {blockedCount === 1 ? 'row has' : 'rows have'} errors and {blockedCount === 1 ? 'is' : 'are'} left out. Fix the documents or the Job settings and read again, or apply without {blockedCount === 1 ? 'it' : 'them'}.
        </Alert>
      )}
      {(item.method === 'ai' || item.method === 'code_and_ai') && (
        <Alert severity="warning">
          Read with AI: check the rows under To review before applying, especially prices read from scans.
        </Alert>
      )}

      <Tabs value={tab} onChange={(_, value) => setTab(value)} variant="scrollable">
        <Tab value="rows" label={`Rows (${item.rows.length})`} sx={{ textTransform: 'none' }} />
        <Tab value="findings" label={`Findings & questions (${findingCount + item.questions.length})`} sx={{ textTransform: 'none' }} />
        <Tab value="terms" label="Billing terms" sx={{ textTransform: 'none' }} />
        <Tab value="removed" label={`Left out by the reader (${item.removed.length})`} sx={{ textTransform: 'none' }} />
        <Tab value="missing" label={`In the Job, not in the documents (${missing.length})`} sx={{ textTransform: 'none' }} />
      </Tabs>

      {tab === 'rows' && (
        <Stack spacing={1}>
          <ToggleButtonGroup size="small" exclusive value={filter} onChange={(_, value) => value && setFilter(value)}>
            <ToggleButton value="all" sx={{ textTransform: 'none' }}>All</ToggleButton>
            <ToggleButton value="changes" sx={{ textTransform: 'none' }}>Changes only</ToggleButton>
            <ToggleButton value="review" sx={{ textTransform: 'none' }}>To review ({reviewCount})</ToggleButton>
          </ToggleButtonGroup>
          <RowsTable rows={rows} excluded={excluded} onToggle={toggle} onToggleAll={toggleAll} filter={filter} />
        </Stack>
      )}
      {tab === 'findings' && <FindingsList item={item} />}
      {tab === 'terms' && <TermsTable terms={item.billingTerms} />}
      {tab === 'removed' && (
        <SimpleList
          rows={item.removed}
          empty="The reader left nothing out."
          columns={[
            { key: 'plan', label: 'Plan' },
            { key: 'option', label: 'OPT #' },
            { key: 'description', label: 'Description' },
            { key: 'reason', label: 'Why' },
          ]}
        />
      )}
      {tab === 'missing' && (
        <Stack spacing={1}>
          <Typography variant="body2" color="textSecondary">
            Plans the documents do not mention, and Options of the Plans they do mention that no row matches. Applying never deletes them.
          </Typography>
          {onlyOptions && (
            <Typography variant="body2" color="textSecondary">
              The documents have no base price for some Plans: the Options the Job charges for there and the documents do not mention are under Findings.
            </Typography>
          )}
          <SimpleList
            rows={missing.map((entry) => ({ ...entry, kind: entry.kind === 'plan' ? 'Plan' : 'Option' }))}
            empty={onlyOptions ? 'Nothing else to list.' : 'Everything the Job has is in the documents.'}
            columns={[
              { key: 'kind', label: '' },
              { key: 'plan', label: 'Plan' },
              { key: 'option', label: 'OPT #' },
              { key: 'description', label: 'Description' },
            ]}
          />
        </Stack>
      )}
    </Stack>
  )
}

const EMPTY_SETTINGS = { planRenames: [], keepZeroOptions: false, notes: '' }

// `initialImport`: a read to open right away (the one a new Job was created from).
export default function PriceListImportDialog({ job, initialImport = null, onClose, onApplied }) {
  const jobId = job?.id
  const [files, setFiles] = useState([])
  const [pasteMode, setPasteMode] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [settings, setSettings] = useState(EMPTY_SETTINGS)
  const [savedSettings, setSavedSettings] = useState(EMPTY_SETTINGS)
  const [imports, setImports] = useState([])
  const [current, setCurrent] = useState(initialImport)
  const [excluded, setExcluded] = useState(() => new Set(defaultExcluded(initialImport?.rows ?? [])))
  // The comparison with the Job, for the read and the rows kept it was asked for.
  const [comparison, setComparison] = useState({ key: null, data: null, error: null })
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
        .then((data) => active && setComparison({ key, data, error: null }))
        .catch((caught) => active && setComparison({ key, data: null, error: caught.message }))
    }, 250)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [current, excludedKey])
  const previewLoading = Boolean(current) && comparison.key !== comparisonKey
  const preview = previewLoading ? null : comparison.data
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

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="xl" scroll="paper">
      <DialogTitle sx={{ pr: 6 }}>
        Import prices from documents · Job {job?.code}
        <IconButton aria-label="Close" onClick={onClose} disabled={Boolean(busy)} sx={{ position: 'absolute', right: 12, top: 12 }}>
          <CloseRoundedIcon />
        </IconButton>
      </DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          {error && <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>}
          {notice && <Alert severity="success" onClose={() => setNotice(null)}>{notice}</Alert>}
          {renameProblem && <Alert severity="warning">{renameProblem}</Alert>}
          {busy === 'reading' && (
            <Alert severity="info" icon={<CircularProgress size={18} />}>
              {pasteMode ? 'Checking the price list…' : 'Reading the documents. With AI this can take a few minutes…'}
            </Alert>
          )}
          {current ? (
            <ReviewStep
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
              Apply to the Job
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
        <DialogTitle>Apply to Job {job?.code}?</DialogTitle>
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
