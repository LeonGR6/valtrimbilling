import { useCallback, useEffect, useMemo, useState } from 'react'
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
  FormControlLabel,
  InputAdornment,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import EventBusyRoundedIcon from '@mui/icons-material/EventBusyRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'

import {
  CatalogEmptyState,
  CatalogPageHeader,
  CatalogSkeletonRows,
  FigureStrip,
  StatusTabs,
} from '../../../components/common/CatalogPage'
import {
  EVENT_STATUS,
  GOOGLE_COMPARISON,
  GOOGLE_KEPT_HELP,
  GOOGLE_TODAY_HELP,
  REPORTS,
  REVIEW_KIND,
  dash,
  describeAlias,
  describeSuggestion,
  eventCounts,
  formatDay,
  calendarAction,
  googleNotice,
  pickRuns,
  reportCount,
  reviewEntries,
  visibleEvents,
} from '../services/purchasingRecord.js'
import {
  approvePurchasingAlias,
  getPurchasingRunResult,
  getPurchasingSettings,
  listPurchasingAliases,
  listPurchasingRuns,
  removePurchasingAlias,
  runPurchasingCheck,
} from '../services/purchasingRepository.js'
import PurchasingEventDrawer from './PurchasingEventDrawer.jsx'
import PurchasingAutomation from './PurchasingAutomation.jsx'
import PurchasingEmails from './PurchasingEmails.jsx'
import PurchasingReport from './PurchasingReports.jsx'

const dateTime = (value) => (value
  ? new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  : '—')

const tableSx = { border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }

function EventsTab({ result, onOpen }) {
  const [status, setStatus] = useState('all')
  const [search, setSearch] = useState('')
  const [includeLaterDm, setIncludeLaterDm] = useState(false)
  const [onlyDiffering, setOnlyDiffering] = useState(false)
  const compared = result.google?.status === 'READ'
  const counts = eventCounts(result, { includeLaterDm })
  const events = visibleEvents(result, { includeLaterDm, status, search, onlyDiffering: compared && onlyDiffering })

  return (
    <Box>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ mb: 2, alignItems: { md: 'center' }, justifyContent: 'space-between' }}>
        <StatusTabs
          value={status}
          onChange={setStatus}
          label="Match status"
          options={[
            { value: 'all', label: 'All', count: counts.all },
            { value: 'MATCHED', label: 'Matched', count: counts.MATCHED },
            { value: 'REVIEW', label: 'Review', count: counts.REVIEW },
            { value: 'MISSING', label: 'No records', count: counts.MISSING },
          ]}
        />
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { sm: 'center' } }}>
          {compared && (
            <FormControlLabel
              control={<Switch checked={onlyDiffering} onChange={(event) => setOnlyDiffering(event.target.checked)} />}
              label="Only differing from Google"
            />
          )}
          <FormControlLabel
            control={<Switch checked={includeLaterDm} onChange={(event) => setIncludeLaterDm(event.target.checked)} />}
            label="DM events after 21 days"
          />
          <TextField
            size="small"
            placeholder="Search community, PO, Lot…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            sx={{ minWidth: { md: 300 } }}
            slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchRoundedIcon fontSize="small" /></InputAdornment> } }}
          />
        </Stack>
      </Stack>
      <TableContainer sx={tableSx}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Date</TableCell>
              <TableCell>Event</TableCell>
              <TableCell>Match</TableCell>
              <TableCell>Calendar purchasing lines (preview)</TableCell>
              {compared && (
                <TableCell sx={{ whiteSpace: 'nowrap' }}>
                  <Tooltip title={GOOGLE_TODAY_HELP} arrow>
                    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', display: 'inline-flex' }} tabIndex={0}>
                      <span>Google today</span>
                      <InfoOutlinedIcon sx={{ fontSize: 16, color: 'text.secondary' }} aria-hidden="true" />
                    </Stack>
                  </Tooltip>
                </TableCell>
              )}
            </TableRow>
          </TableHead>
          <TableBody>
            {events.length === 0 && (
              <TableRow>
                <TableCell colSpan={compared ? 5 : 4}>
                  <CatalogEmptyState
                    icon={<EventBusyRoundedIcon color="disabled" sx={{ fontSize: 36 }} aria-hidden="true" />}
                    title="No events"
                    description="Try another status or search."
                  />
                </TableCell>
              </TableRow>
            )}
            {events.map((event) => {
              const status = EVENT_STATUS[event.status]
              return (
                <TableRow key={event.scheduleId} hover onClick={() => onOpen(event.scheduleId)} sx={{ cursor: 'pointer', verticalAlign: 'top' }}>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{formatDay(event.date)}</TableCell>
                  <TableCell>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>{event.title}</Typography>
                    <Typography variant="caption" color="text.secondary">{event.builderName} · job {event.jobCode}</Typography>
                  </TableCell>
                  <TableCell>
                    <Chip size="small" color={status.color} variant={event.status === 'MATCHED' ? 'outlined' : 'filled'} label={status.label} />
                    <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
                      {event.pos.length} row{event.pos.length === 1 ? '' : 's'}
                    </Typography>
                  </TableCell>
                  <TableCell>
                    {event.lines.length
                      ? event.lines.map((line) => (
                        <Typography key={`${line.poNumber}-${line.display}`} variant="body2" sx={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5 }}>
                          {line.text}
                        </Typography>
                      ))
                      : <Typography variant="body2" color="text.secondary">No line</Typography>}
                  </TableCell>
                  {compared && (
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      {event.google ? (
                        <Tooltip title={GOOGLE_COMPARISON[event.google.comparison]?.help ?? ''} arrow placement="left">
                          <Chip
                            size="small"
                            variant="outlined"
                            color={GOOGLE_COMPARISON[event.google.comparison]?.color ?? 'default'}
                            label={GOOGLE_COMPARISON[event.google.comparison]?.label ?? event.google.comparison}
                          />
                        </Tooltip>
                      ) : <Typography variant="body2" color="text.secondary">—</Typography>}
                      {calendarAction(event) === 'KEEP' && event.inWindow && (
                        <Tooltip title={GOOGLE_KEPT_HELP} arrow placement="left">
                          <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5, width: 'fit-content' }}>
                            Google kept until reviewed
                          </Typography>
                        </Tooltip>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </TableContainer>
    </Box>
  )
}

function ReviewTab({ result, onApprove, onOpen }) {
  const entries = reviewEntries(result)
  if (!entries.length) {
    return <Box sx={tableSx}><CatalogEmptyState title="Nothing to review" description="Every event matched without a doubt." /></Box>
  }
  return (
    <Stack spacing={1.5}>
      {entries.map((entry) => (
        <Alert
          key={entry.key}
          severity={entry.suggestion ? 'warning' : 'info'}
          action={entry.suggestion && (
            <Button color="inherit" size="small" onClick={() => onApprove(entry.suggestion, entry.events[0])}>Approve</Button>
          )}
        >
          <Typography variant="body2" sx={{ fontWeight: 700 }}>{REVIEW_KIND[entry.kind] ?? entry.kind}</Typography>
          <Typography variant="body2">{entry.message}</Typography>
          <Stack direction="row" spacing={1} sx={{ mt: 0.75, flexWrap: 'wrap', rowGap: 0.5 }}>
            {entry.events.map((event) => (
              <Chip key={event.scheduleId} size="small" variant="outlined" label={`${formatDay(event.date)} · ${event.title}`} onClick={() => onOpen(event.scheduleId)} />
            ))}
          </Stack>
        </Alert>
      ))}
    </Stack>
  )
}

function CorrectionsTab({ aliases, onRemove }) {
  if (aliases === null) return <CircularProgress size={24} />
  if (!aliases.length) {
    return <Box sx={tableSx}><CatalogEmptyState title="No corrections yet" description="Corrections approved from the Review tab appear here and apply to every later run." /></Box>
  }
  return (
    <TableContainer sx={tableSx}>
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>Correction</TableCell>
            <TableCell>In the app</TableCell>
            <TableCell>In the Purchasing Log</TableCell>
            <TableCell>Approved</TableCell>
            <TableCell />
          </TableRow>
        </TableHead>
        <TableBody>
          {aliases.map((alias) => {
            const text = describeAlias(alias)
            return (
              <TableRow key={alias.id}>
                <TableCell>{text.what}</TableCell>
                <TableCell>{text.app}</TableCell>
                <TableCell sx={{ fontWeight: 700 }}>{text.sheet}</TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{dateTime(alias.created_at)}</TableCell>
                <TableCell align="right"><Button size="small" color="error" onClick={() => onRemove(alias)}>Remove</Button></TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </TableContainer>
  )
}

function HistoryTab({ runs }) {
  return (
    <TableContainer sx={tableSx}>
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>Started</TableCell>
            <TableCell>By</TableCell>
            <TableCell>Result</TableCell>
            <TableCell>Source</TableCell>
            <TableCell align="right">Log rows</TableCell>
            <TableCell align="right">Events</TableCell>
            <TableCell align="right">Exceptions</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {runs === null && <CatalogSkeletonRows columns={7} />}
          {runs?.map((run) => {
            const counts = run.counts ?? {}
            const exceptions = REPORTS.reduce((sum, report) => sum + (counts[report.key] ?? 0), 0)
            return (
              <TableRow key={run.id} sx={{ verticalAlign: 'top' }}>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{dateTime(run.started_at)}</TableCell>
                <TableCell>{run.trigger === 'SCHEDULED' ? 'Scheduled' : dash(run.started_by_user?.name)}</TableCell>
                <TableCell>
                  <Chip
                    size="small"
                    color={run.status === 'SUCCESS' ? 'success' : run.status === 'FAILED' ? 'error' : 'default'}
                    variant="outlined"
                    label={run.status === 'SUCCESS' ? 'Done' : run.status === 'FAILED' ? 'Stopped' : 'Running'}
                  />
                  {run.error && <Typography variant="caption" color="error" component="div">{run.error}</Typography>}
                </TableCell>
                <TableCell>{run.source === 'LOCAL_TEST' ? 'Local test' : run.source === 'GOOGLE_SHEETS' ? 'Google Sheets' : '—'}</TableCell>
                <TableCell align="right">{dash(run.purchasing_rows)}</TableCell>
                <TableCell align="right">{dash(counts.events)}</TableCell>
                <TableCell align="right">{run.status === 'SUCCESS' ? exceptions : '—'}</TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </TableContainer>
  )
}

export default function PurchasingControl() {
  const [runs, setRuns] = useState(null)
  const [result, setResult] = useState(null)
  const [aliases, setAliases] = useState(null)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [running, setRunning] = useState(false)
  const [tab, setTab] = useState('events')
  const [openId, setOpenId] = useState(null)
  const [approval, setApproval] = useState(null)
  const [removal, setRemoval] = useState(null)
  const [saving, setSaving] = useState(false)
  const [settings, setSettings] = useState(null)

  const load = useCallback(async () => {
    try {
      const [list, saved, switches] = await Promise.all([listPurchasingRuns(), listPurchasingAliases(), getPurchasingSettings()])
      setRuns(list)
      setAliases(saved)
      setSettings(switches)
      const { latestSuccess } = pickRuns(list)
      setResult(latestSuccess ? await getPurchasingRunResult(latestSuccess.id) : null)
      setError(null)
    } catch (loadError) {
      setError(loadError.message)
      setRuns((current) => current ?? [])
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first load of the page's data
    load()
  }, [load])

  const { latestSuccess, failedAfter } = useMemo(() => pickRuns(runs), [runs])
  const openEvent = result?.events?.find((event) => event.scheduleId === openId) ?? null
  const counts = result?.counts ?? {}
  const googleAlert = googleNotice(result?.google)

  // Runs the PO Check and reloads the page. `done` is the notice once it finished: a correction approved or
  // removed is applied at once by this run (it only reads the Purchasing Log and Google).
  const runCheck = async (done) => {
    setRunning(true)
    setNotice(null)
    try {
      const answer = await runPurchasingCheck()
      setNotice(answer.status === 'SUCCESS' ? done : null)
    } catch (runError) {
      setError(runError.message)
    } finally {
      await load()
      setRunning(false)
    }
  }

  const runNow = () => runCheck(
    'PO Check finished. Google Calendar was only read, nothing was written there by this run, and no email was sent.',
  )

  const approve = async () => {
    setSaving(true)
    try {
      await approvePurchasingAlias(approval.suggestion)
      setApproval(null)
    } catch (saveError) {
      setError(saveError.message)
      return
    } finally {
      setSaving(false)
    }
    await runCheck('Correction approved and applied: the PO Check ran again with it.')
  }

  const remove = async () => {
    setSaving(true)
    try {
      await removePurchasingAlias(removal.id)
      setRemoval(null)
    } catch (saveError) {
      setError(saveError.message)
      return
    } finally {
      setSaving(false)
    }
    await runCheck('Correction removed: the PO Check ran again without it.')
  }

  const reviewCount = reviewEntries(result).length
  const automationOn = settings
    ? [settings.scheduled_runs_enabled, settings.calendar_writes_enabled, settings.report_emails_enabled].filter(Boolean).length
    : 0
  const tabs = [
    { value: 'events', label: 'Events', count: counts.events ?? 0 },
    { value: 'review', label: 'Review', count: reviewCount },
    ...REPORTS.map((report) => ({ value: report.key, label: report.label, count: reportCount(result, report.key) })),
    { value: 'emails', label: 'Emails', count: REPORTS.filter((item) => reportCount(result, item.key) > 0).length },
    { value: 'automation', label: 'Automation', count: automationOn },
    { value: 'corrections', label: 'Corrections', count: aliases?.length ?? 0 },
    { value: 'history', label: 'Run history', count: runs?.length ?? 0 },
  ]
  const report = REPORTS.find((item) => item.key === tab)

  return (
    <Box>
      <CatalogPageHeader
        title="Purchasing (PO Check)"
        subtitle="Matches the Purchasing Log with the DM, HW and WS events, compares the purchasing lines with Google Calendar and prepares the purchasing report emails. A run only reads Google and the Purchasing Log, and sends no email."
        actions={(
          <Button
            variant="contained"
            startIcon={running ? <CircularProgress size={18} color="inherit" /> : <PlayArrowRoundedIcon />}
            onClick={runNow}
            disabled={running}
          >
            {running ? 'Running…' : 'Run PO check'}
          </Button>
        )}
        meta={result && (
          <>
            <FigureStrip
              figures={[
                { label: 'events in 21 days', value: counts.events ?? 0 },
                { label: 'matched', value: counts.matched ?? 0 },
                { label: 'to review', value: reviewCount },
                { label: 'Calendar lines', value: counts.lines ?? 0 },
                { label: 'complete ✓', value: counts.completeLines ?? 0 },
              ]}
            />
            <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
              Last run {dateTime(latestSuccess?.finished_at)} by {dash(latestSuccess?.started_by_user?.name)} ·
              {' '}{latestSuccess?.purchasing_rows ?? '—'} Purchasing Log rows, {latestSuccess?.back_order_rows ?? '—'} BACK ORDER rows ·
              {' '}window {formatDay(result.today)} to {formatDay(result.windowEnd)}
            </Typography>
          </>
        )}
      />
      <Box sx={{ px: { xs: 2.5, md: 4 }, py: 2 }}>
        {googleAlert && <Alert severity={googleAlert.severity} sx={{ mb: 2 }}>{googleAlert.text}</Alert>}
        {latestSuccess?.source === 'LOCAL_TEST' && (
          <Alert severity="info" sx={{ mb: 2 }}>Local test: this run read a local copy of the Purchasing Log, not the live Google spreadsheet.</Alert>
        )}
        {failedAfter && (
          <Alert severity="error" sx={{ mb: 2 }}>
            The last run ({dateTime(failedAfter.started_at)}) stopped: {failedAfter.error}
            {latestSuccess ? ' The results below are from the last run that finished.' : ''}
          </Alert>
        )}
        {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}
        {notice && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice(null)}>{notice}</Alert>}

        {runs !== null && !latestSuccess && !error && (
          <Box sx={tableSx}>
            <CatalogEmptyState
              title="The PO Check has not run yet"
              description="Run it to see the purchase orders of each scheduled DM and HW event."
              action={<Button variant="contained" onClick={runNow} disabled={running}>Run PO check</Button>}
            />
          </Box>
        )}

        {(result || runs === null) && (
          <>
            <Box sx={{ mb: 2, borderBottom: 1, borderColor: 'divider' }}>
              <StatusTabs value={tab} onChange={setTab} label="PO Check sections" options={tabs} />
            </Box>
            {runs === null && <CircularProgress size={24} />}
            {result && tab === 'events' && <EventsTab result={result} onOpen={setOpenId} />}
            {result && tab === 'review' && <ReviewTab result={result} onOpen={setOpenId} onApprove={(suggestion, event) => setApproval({ suggestion, event })} />}
            {result && report && <PurchasingReport report={report} rows={result.exceptions[report.key] ?? []} onOpenEvent={setOpenId} />}
            {result && latestSuccess && tab === 'emails' && (
              <PurchasingEmails runId={latestSuccess.id} runDay={latestSuccess.run_date} result={result} />
            )}
          </>
        )}
        {tab === 'automation' && <PurchasingAutomation runs={runs} onChanged={setSettings} />}
        {tab === 'corrections' && <CorrectionsTab aliases={aliases} onRemove={setRemoval} />}
        {tab === 'history' && <HistoryTab runs={runs} />}
      </Box>

      {openEvent && (
        <PurchasingEventDrawer
          key={openEvent.scheduleId}
          event={openEvent}
          writesEnabled={Boolean(result?.google?.writesEnabled)}
          onClose={() => setOpenId(null)}
          onApprove={(suggestion, event) => setApproval({ suggestion, event })}
        />
      )}

      <Dialog open={Boolean(approval)} onClose={() => !saving && setApproval(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Approve this correction?</DialogTitle>
        <DialogContent>
          <DialogContentText>{approval && describeSuggestion(approval.suggestion, approval.event)}</DialogContentText>
          <DialogContentText sx={{ mt: 1.5 }}>
            It changes nothing in the Purchasing Log or the Calendar. It can be removed later from Corrections.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setApproval(null)} disabled={saving}>Cancel</Button>
          <Button variant="contained" onClick={approve} disabled={saving}>Approve</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(removal)} onClose={() => !saving && setRemoval(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Remove this correction?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {removal && `${describeAlias(removal).app} will no longer match Purchasing Log value "${removal.sheet_value}".`}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRemoval(null)} disabled={saving}>Cancel</Button>
          <Button color="error" variant="contained" onClick={remove} disabled={saving}>Remove</Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}
