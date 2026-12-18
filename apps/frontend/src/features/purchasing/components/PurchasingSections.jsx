import {
  Box,
  Button,
  ButtonBase,
  Chip,
  CircularProgress,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material'
import { alpha } from '@mui/material/styles'

import { CatalogEmptyState, CatalogSkeletonRows } from '../../../components/common/CatalogPage'
import {
  REPORTS,
  REVIEW_KIND,
  dash,
  describeAlias,
  formatDay,
  lastReportEmails,
  reportCount,
  reviewEntries,
} from '../services/purchasingRecord.js'
import PurchasingAutomation from './PurchasingAutomation.jsx'
import PurchasingReport from './PurchasingReports.jsx'
import { EmailLog, RecipientsCard, ReportEmailBar } from './PurchasingEmails.jsx'

const boxSx = { border: 1, borderColor: 'divider', borderRadius: 1.5, bgcolor: 'background.paper' }

const dateTime = (value) => (value
  ? new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  : '—')

function SectionIntro({ title, children }) {
  return (
    <Box sx={{ mb: 2 }}>
      <Typography variant="h6" component="h2" sx={{ fontWeight: 800 }}>{title}</Typography>
      {children && <Typography variant="body2" color="text.secondary" sx={{ maxWidth: '75ch' }}>{children}</Typography>}
    </Box>
  )
}

// ---------------------------------------------------------------------------------------------------------
// Review

export function PurchasingReview({ result, onOpen, onApprove }) {
  const entries = reviewEntries(result)
  const corrections = entries.filter((entry) => entry.suggestion)
  const notices = entries.filter((entry) => !entry.suggestion)
  return (
    <Box>
      <SectionIntro title="Review">
        Rows the PO Check would not match on its own. Open an event to compare it with the Purchasing Log side by side;
        approving a correction applies it to this and every later run, and it can be removed in Setup.
      </SectionIntro>
      {!entries.length ? (
        <Box sx={boxSx}><CatalogEmptyState title="Nothing to review" description="Every event matched without a doubt." /></Box>
      ) : (
        <Stack spacing={1.5}>
          {[...corrections, ...notices].map((entry) => (
            <Box
              key={entry.key}
              sx={(theme) => ({
                ...boxSx,
                p: 2,
                boxShadow: `inset 3px 0 0 ${entry.suggestion ? theme.palette.warning.main : theme.palette.info.main}`,
              })}
            >
              <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ justifyContent: 'space-between' }}>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>{REVIEW_KIND[entry.kind] ?? entry.kind}</Typography>
                  <Typography variant="body2" sx={{ maxWidth: '80ch' }}>{entry.message}</Typography>
                  <Stack direction="row" spacing={0.75} useFlexGap sx={{ mt: 1.25, flexWrap: 'wrap' }}>
                    {entry.events.map((event) => (
                      <Chip
                        key={event.scheduleId}
                        size="small"
                        variant="outlined"
                        label={`${formatDay(event.date)}  ${event.title}`}
                        onClick={() => onOpen(event.scheduleId)}
                        sx={{ height: 'auto', maxWidth: '100%', '& .MuiChip-label': { whiteSpace: 'normal', py: 0.5 } }}
                      />
                    ))}
                  </Stack>
                </Box>
                <Stack direction="row" spacing={1} sx={{ flexShrink: 0, alignItems: 'flex-start' }}>
                  <Button size="small" variant="outlined" onClick={() => onOpen(entry.events[0].scheduleId)}>Compare</Button>
                  {entry.suggestion && (
                    <Button size="small" variant="contained" onClick={() => onApprove(entry.suggestion, entry.events[0])}>
                      Approve
                    </Button>
                  )}
                </Stack>
              </Stack>
            </Box>
          ))}
        </Stack>
      )}
    </Box>
  )
}

// ---------------------------------------------------------------------------------------------------------
// Reports

function ReportPicker({ result, value, onChange }) {
  return (
    <>
      {/* Below large screens: the reports as a row of choices. */}
      <Stack
        component="nav"
        aria-label="Reports"
        direction="row"
        spacing={1}
        useFlexGap
        sx={{ display: { xs: 'flex', lg: 'none' }, flexWrap: 'wrap' }}
      >
        {REPORTS.map((report) => {
          const count = reportCount(result, report.key)
          const selected = report.key === value
          return (
            <Chip
              key={report.key}
              label={`${report.label} ${count}`}
              color={selected ? 'primary' : 'default'}
              variant={selected ? 'filled' : 'outlined'}
              onClick={() => onChange(report.key)}
              aria-current={selected ? 'page' : undefined}
              sx={{ fontWeight: selected ? 800 : 600, opacity: count || selected ? 1 : 0.7 }}
            />
          )
        })}
      </Stack>
      <ReportList result={result} value={value} onChange={onChange} />
    </>
  )
}

function ReportList({ result, value, onChange }) {
  return (
    <Box component="nav" aria-label="Reports" sx={{ ...boxSx, overflow: 'hidden', alignSelf: 'start', display: { xs: 'none', lg: 'block' } }}>
      {REPORTS.map((report, index) => {
        const count = reportCount(result, report.key)
        const selected = report.key === value
        return (
          <ButtonBase
            key={report.key}
            onClick={() => onChange(report.key)}
            aria-current={selected ? 'page' : undefined}
            sx={(theme) => ({
              width: '100%',
              justifyContent: 'space-between',
              gap: 1,
              px: 2,
              py: 1.25,
              textAlign: 'left',
              borderTop: index ? 1 : 0,
              borderColor: 'divider',
              bgcolor: selected ? alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.18 : 0.08) : 'transparent',
              boxShadow: selected ? `inset 3px 0 0 ${theme.palette.primary.main}` : 'none',
              '&:hover': { bgcolor: selected ? undefined : 'action.hover' },
              '&.Mui-focusVisible': { bgcolor: 'action.focus' },
            })}
          >
            <Typography variant="body2" sx={{ fontWeight: selected ? 800 : 600, color: count ? 'text.primary' : 'text.secondary' }}>
              {report.label}
            </Typography>
            <Typography
              variant="body2"
              sx={{ fontWeight: 800, fontVariantNumeric: 'tabular-nums', color: count ? 'text.primary' : 'text.disabled' }}
            >
              {count}
            </Typography>
          </ButtonBase>
        )
      })}
    </Box>
  )
}

export function PurchasingReportsSection({ result, reportKey, onReport, runId, runDay, settings, emails, onEmailsChanged, onOpenEvent }) {
  const report = REPORTS.find((item) => item.key === reportKey) ?? REPORTS[0]
  const rows = result.exceptions?.[report.key] ?? []
  const lastEmail = lastReportEmails(emails, runDay)[report.key]
  return (
    <Box>
      <SectionIntro title="Reports">
        The purchasing exception reports of this run, as they are emailed. Click a row to see its event.
      </SectionIntro>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '240px minmax(0, 1fr)' }, gap: 2 }}>
        <ReportPicker result={result} value={report.key} onChange={onReport} />
        <Stack spacing={1.5} sx={{ minWidth: 0 }}>
          {runId && (
            <ReportEmailBar
              key={report.key}
              runId={runId}
              report={report}
              rowCount={rows.length}
              settings={settings}
              lastEmail={lastEmail}
              onSent={onEmailsChanged}
            />
          )}
          <PurchasingReport report={report} rows={rows} onOpenEvent={onOpenEvent} />
        </Stack>
      </Box>
    </Box>
  )
}

// ---------------------------------------------------------------------------------------------------------
// Setup

function CorrectionsTable({ aliases, onRemove }) {
  if (aliases === null) return <CircularProgress size={24} />
  if (!aliases.length) {
    return <Box sx={boxSx}><CatalogEmptyState title="No corrections yet" description="Corrections approved in Review appear here and apply to every later run." /></Box>
  }
  return (
    <TableContainer sx={boxSx}>
      <Table size="small" sx={{ '& th': { whiteSpace: 'nowrap' } }}>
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
                <TableCell sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{dateTime(alias.created_at)}</TableCell>
                <TableCell align="right"><Button size="small" color="error" onClick={() => onRemove(alias)}>Remove</Button></TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </TableContainer>
  )
}

export function PurchasingSetup({ runs, settings, onSettings, aliases, onRemoveAlias }) {
  return (
    <Stack spacing={4}>
      <Box>
        <SectionIntro title="Automation">
          Who writes the purchasing lines and sends the reports, and when the PO Check runs by itself.
        </SectionIntro>
        <PurchasingAutomation runs={runs} onChanged={onSettings} />
      </Box>
      <Box>
        <SectionIntro title="Email" />
        <RecipientsCard settings={settings} onSaved={(saved) => onSettings({ ...settings, report_recipients: saved })} />
      </Box>
      <Box>
        <SectionIntro title="Corrections">
          How the Purchasing Log writes a community or a phase differently from the app, approved in Review.
        </SectionIntro>
        <CorrectionsTable aliases={aliases} onRemove={onRemoveAlias} />
      </Box>
    </Stack>
  )
}

// ---------------------------------------------------------------------------------------------------------
// History

function RunsTable({ runs }) {
  return (
    <TableContainer sx={boxSx}>
      <Table size="small" sx={{ '& th': { whiteSpace: 'nowrap' } }}>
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
              <TableRow key={run.id} sx={{ verticalAlign: 'top', '& td': { fontVariantNumeric: 'tabular-nums' } }}>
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

export function PurchasingHistory({ runs, emails }) {
  return (
    <Stack spacing={4}>
      <Box>
        <SectionIntro title="Runs">Every PO Check run, by a person or scheduled, newest first.</SectionIntro>
        <RunsTable runs={runs} />
      </Box>
      <Box>
        <SectionIntro title="Emails sent">Every purchasing report and test copy, newest first.</SectionIntro>
        <EmailLog emails={emails} />
      </Box>
    </Stack>
  )
}
