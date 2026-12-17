import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Stack,
  Tab,
  Tabs,
  Tooltip,
  Typography,
} from '@mui/material'
import { alpha } from '@mui/material/styles'
import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded'

import { CatalogEmptyState, CatalogPageHeader } from '../../../components/common/CatalogPage'
import {
  AUTOMATION_SWITCHES,
  SECTIONS,
  attentionItems,
  dash,
  describeAlias,
  describeSuggestion,
  formatDay,
  pickRuns,
  reviewEntries,
  sectionKey,
} from '../services/purchasingRecord.js'
import {
  approvePurchasingAlias,
  getPurchasingRunResult,
  getPurchasingSettings,
  listPurchasingAliases,
  listPurchasingRuns,
  listReportEmails,
  removePurchasingAlias,
  runPurchasingCheck,
} from '../services/purchasingRepository.js'
import PurchasingEventDrawer from './PurchasingEventDrawer.jsx'
import PurchasingEvents from './PurchasingEvents.jsx'
import PurchasingToday from './PurchasingToday.jsx'
import { PurchasingHistory, PurchasingReportsSection, PurchasingReview, PurchasingSetup } from './PurchasingSections.jsx'

// The Purchasing (PO Check) page. One question drives it: is the material for the next 21 days of
// installations on track? Today answers it at a glance; Review, Events and Reports are where the work is done;
// Setup and History hold the switches, recipients, corrections and the record of runs and emails. The section,
// report and day live in the address, so the browser's back button and a shared link keep them.

const dateTime = (value) => (value
  ? new Date(value).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  : '—')

function AutomationStatus({ settings, onOpen }) {
  if (!settings) return null
  return (
    <Stack direction="row" spacing={1.5} useFlexGap sx={{ flexWrap: 'wrap', mt: 1 }}>
      {AUTOMATION_SWITCHES.map((item) => {
        const on = Boolean(settings[item.key])
        return (
          <Tooltip key={item.key} title={on ? item.on : item.off} arrow>
            <ButtonBase
              onClick={onOpen}
              sx={{ borderRadius: 1, px: 0.5, gap: 0.75, '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.main' } }}
              aria-label={`${item.label} ${on ? 'on' : 'off'}: open Setup`}
            >
              <Box
                sx={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  bgcolor: on ? 'success.main' : 'transparent',
                  border: 2,
                  borderColor: on ? 'success.main' : 'text.disabled',
                }}
              />
              <Typography variant="caption" sx={{ color: on ? 'text.primary' : 'text.secondary', fontWeight: 600 }}>
                {item.label} {on ? 'on' : 'off'}
              </Typography>
            </ButtonBase>
          </Tooltip>
        )
      })}
    </Stack>
  )
}

function SectionNav({ value, counts, onChange }) {
  return (
    <>
      {/* Wide screens: a column of sections beside the content. */}
      <Box
        component="nav"
        aria-label="PO Check sections"
        sx={{ display: { xs: 'none', md: 'block' }, position: 'sticky', top: 16, alignSelf: 'start' }}
      >
        {SECTIONS.map((section) => {
          const selected = section.key === value
          const count = counts[section.key]
          return (
            <Box key={section.key} sx={section.key === 'setup' ? { mt: 1.5, pt: 1.5, borderTop: 1, borderColor: 'divider' } : undefined}>
              <ButtonBase
                onClick={() => onChange(section.key)}
                aria-current={selected ? 'page' : undefined}
                sx={(theme) => ({
                  width: '100%',
                  justifyContent: 'space-between',
                  px: 1.5,
                  py: 1,
                  mb: 0.25,
                  borderRadius: 1,
                  bgcolor: selected ? alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.2 : 0.1) : 'transparent',
                  color: selected ? 'primary.main' : 'text.primary',
                  '&:hover': { bgcolor: selected ? undefined : 'action.hover' },
                  '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}` },
                })}
              >
                <Typography variant="body2" sx={{ fontWeight: selected ? 800 : 600 }}>{section.label}</Typography>
                {count ? (
                  <Typography
                    variant="caption"
                    sx={{ fontWeight: 800, fontVariantNumeric: 'tabular-nums', color: selected ? 'primary.main' : 'text.secondary' }}
                  >
                    {count}
                  </Typography>
                ) : null}
              </ButtonBase>
            </Box>
          )
        })}
      </Box>
      {/* Narrow screens: the same sections as a row above the content. */}
      <Box sx={{ display: { xs: 'block', md: 'none' }, borderBottom: 1, borderColor: 'divider', mb: 2 }}>
        <Tabs
          value={value}
          onChange={(_, next) => onChange(next)}
          variant="scrollable"
          scrollButtons="auto"
          aria-label="PO Check sections"
          sx={{ minHeight: 44, '& .MuiTab-root': { minHeight: 44, textTransform: 'none', fontWeight: 600, px: 1.5, minWidth: 0 } }}
        >
          {SECTIONS.map((section) => (
            <Tab key={section.key} value={section.key} label={counts[section.key] ? `${section.label} ${counts[section.key]}` : section.label} />
          ))}
        </Tabs>
      </Box>
    </>
  )
}

export default function PurchasingControl() {
  const [params, setParams] = useSearchParams()
  const [runs, setRuns] = useState(null)
  const [result, setResult] = useState(null)
  const [aliases, setAliases] = useState(null)
  const [settings, setSettings] = useState(null)
  const [emails, setEmails] = useState(null)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [running, setRunning] = useState(false)
  const [openId, setOpenId] = useState(null)
  const [approval, setApproval] = useState(null)
  const [removal, setRemoval] = useState(null)
  const [saving, setSaving] = useState(false)

  const section = sectionKey(params.get('view'))
  const reportKey = params.get('report') ?? 'dmVendorDateGaps'
  const day = params.get('day')
  const differing = params.get('filter') === 'differing'

  const go = useCallback((next, extra = {}) => {
    const search = { view: next, ...extra }
    setParams(Object.fromEntries(Object.entries(search).filter(([, value]) => value)))
  }, [setParams])

  const loadEmails = useCallback(async () => {
    try {
      setEmails(await listReportEmails())
    } catch {
      setEmails((current) => current ?? [])
    }
  }, [])

  const load = useCallback(async () => {
    try {
      const [list, saved, switches] = await Promise.all([listPurchasingRuns(), listPurchasingAliases(), getPurchasingSettings()])
      const { latestSuccess } = pickRuns(list)
      // The result first, so the page never says "has not run yet" while the result of a run is on its way.
      const latest = latestSuccess ? await getPurchasingRunResult(latestSuccess.id) : null
      setResult(latest)
      setRuns(list)
      setAliases(saved)
      setSettings(switches)
      setError(null)
    } catch (loadError) {
      setError(loadError.message)
      setRuns((current) => current ?? [])
    }
    loadEmails()
  }, [loadEmails])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first load of the page's data
    load()
  }, [load])

  const { latestSuccess, failedAfter } = useMemo(() => pickRuns(runs), [runs])
  const openEvent = result?.events?.find((event) => event.scheduleId === openId) ?? null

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

  const runNow = () => runCheck('PO Check finished. It only read the Purchasing Log and Google Calendar, and sent no email.')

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

  // The same count as "matches to review" in Today: everything waiting for a person except PO numbers not
  // confirmed yet (those clear by themselves once the Purchasing Log has them).
  const reviewCount = reviewEntries(result).filter((entry) => entry.kind !== 'PO_NOT_CONFIRMED').length
  const counts = {
    today: attentionItems(result).length,
    review: reviewCount,
    events: result?.counts?.events ?? 0,
    reports: result ? Object.values(result.exceptions ?? {}).filter((rows) => rows?.length).length : 0,
  }

  const runLine = latestSuccess && result && (
    <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, fontVariantNumeric: 'tabular-nums' }}>
      Checked {dateTime(latestSuccess.finished_at)}
      {latestSuccess.trigger === 'SCHEDULED' ? ', scheduled' : ` by ${dash(latestSuccess.started_by_user?.name)}`}
      {` — installations ${formatDay(result.today)} to ${formatDay(result.windowEnd)}, ${latestSuccess.purchasing_rows?.toLocaleString('en-US') ?? '—'} Purchasing Log rows`}
    </Typography>
  )

  return (
    <Box>
      <CatalogPageHeader
        title="Purchasing (PO Check)"
        actions={(
          <Button
            variant="contained"
            startIcon={running ? <CircularProgress size={18} color="inherit" /> : <PlayArrowRoundedIcon />}
            onClick={runNow}
            disabled={running}
          >
            {running ? 'Checking…' : 'Run PO check'}
          </Button>
        )}
        meta={(
          <>
            {runLine}
            <AutomationStatus settings={settings} onOpen={() => go('setup')} />
          </>
        )}
      />

      <Box
        sx={{
          px: { xs: 2.5, md: 4 },
          py: 3,
          display: 'grid',
          gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: '180px minmax(0, 1fr)' },
          columnGap: 4,
        }}
      >
        <SectionNav value={section} counts={counts} onChange={(next) => go(next)} />

        <Box sx={{ minWidth: 0 }}>
          {latestSuccess?.source === 'LOCAL_TEST' && (
            <Alert severity="info" sx={{ mb: 2 }}>Local test: this run read a local copy of the Purchasing Log, not the live Google spreadsheet.</Alert>
          )}
          {failedAfter && (
            <Alert severity="error" sx={{ mb: 2 }}>
              The last run ({dateTime(failedAfter.started_at)}) stopped: {failedAfter.error}
              {latestSuccess ? ' What you see is from the last run that finished.' : ''}
            </Alert>
          )}
          {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}
          {notice && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice(null)}>{notice}</Alert>}

          {runs === null && <CircularProgress size={24} />}

          {runs !== null && !result && ['today', 'review', 'events', 'reports'].includes(section) && (
            <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1.5 }}>
              <CatalogEmptyState
                title="The PO Check has not run yet"
                description="Run it to see the purchase orders of each DM, HW and WS event of the next 21 days."
                action={<Button variant="contained" onClick={runNow} disabled={running}>Run PO check</Button>}
              />
            </Box>
          )}

          {result && section === 'today' && (
            <PurchasingToday
              result={result}
              onPickDay={(picked) => go('events', { day: picked })}
              onGo={(item) => go(item.section, { report: item.report, filter: item.filter })}
            />
          )}
          {result && section === 'review' && (
            <PurchasingReview result={result} onOpen={setOpenId} onApprove={(suggestion, event) => setApproval({ suggestion, event })} />
          )}
          {result && section === 'events' && (
            <PurchasingEvents
              key={`${day ?? ''}-${differing}`}
              result={result}
              day={day}
              initialDiffering={differing}
              onClearDay={() => go('events')}
              onOpen={setOpenId}
            />
          )}
          {result && section === 'reports' && (
            <PurchasingReportsSection
              result={result}
              reportKey={reportKey}
              onReport={(key) => go('reports', { report: key })}
              runId={latestSuccess?.id}
              runDay={latestSuccess?.run_date}
              settings={settings}
              emails={emails}
              onEmailsChanged={loadEmails}
              onOpenEvent={setOpenId}
            />
          )}
          {section === 'setup' && (
            <PurchasingSetup
              runs={runs}
              settings={settings}
              onSettings={setSettings}
              aliases={aliases}
              onRemoveAlias={setRemoval}
            />
          )}
          {section === 'history' && <PurchasingHistory runs={runs} emails={emails} />}
        </Box>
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
            It changes nothing in the Purchasing Log or the Calendar. It can be removed later in Setup.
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
