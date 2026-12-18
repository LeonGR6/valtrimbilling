import { useMemo, useState } from 'react'
import { Alert, Box, Button, Paper, Skeleton, Stack, Typography } from '@mui/material'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'
import { RECEIVABLES_ROLES, isRoleAllowed } from '../../features/auth/authorization/roleAccess.js'
import { useAuth } from '../../features/auth/context/useAuth.js'
import { useBuilderDrawSchedules } from '../../features/builder-draw-schedules/context/useBuilderDrawSchedules.js'
import { useProductionActivities } from '../../features/calendar/context/useProductionActivities.js'
import { usePhaseCalendarCoverage } from '../../features/calendar/hooks/usePhaseCalendarCoverage.js'
import CollectionSummary from '../../features/dashboard/components/CollectionSummary.jsx'
import NeedsActionQueue from '../../features/dashboard/components/NeedsActionQueue.jsx'
import PackagePipeline from '../../features/dashboard/components/PackagePipeline.jsx'
import ProductionSchedule from '../../features/dashboard/components/ProductionSchedule.jsx'
import { buildActionQueue, summarizeActionQueue } from '../../features/dashboard/utils/actionQueue.js'
import { formatFullDay, pluralize } from '../../features/dashboard/utils/dashboardDates.js'
import {
  buildCollectionMetrics, buildDashboardMetrics,
} from '../../features/dashboard/utils/dashboardMetrics.js'
import { useDrawInvoicePackages } from '../../features/draw-invoice/context/useDrawInvoicePackages.js'
import { useReceivables } from '../../features/draw-invoice/hooks/useReceivables.js'
import {
  buildUpcomingCutoffSuggestions,
} from '../../features/draw-invoice/utils/packageSuggestions.js'
import {
  buildReceivableInvoices, californiaDateKey,
} from '../../features/draw-invoice/utils/receivablesAging.js'
import { useJobs } from '../../features/jobs/context/useJobs.js'
import { useCurrentDate } from '../../hooks/useCurrentDate.js'

function actionSummary({ cutoffs, overdueInvoices, phases }, incomplete) {
  const parts = [
    cutoffs > 0 && `${pluralize(cutoffs, 'cutoff')} to bill`,
    overdueInvoices > 0 && `${pluralize(overdueInvoices, 'invoice')} overdue`,
    phases > 0 && `${pluralize(phases, 'Phase')} without Calendar events`,
  ].filter(Boolean)

  if (parts.length === 0) {
    return incomplete ? 'Some data did not load.' : 'Nothing needs action today.'
  }
  if (parts.length === 1) return `${parts[0]}.`
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}.`
}

export default function HomePage() {
  const [days, setDays] = useState(7)
  const [now, refreshNow] = useCurrentDate()
  const { profile } = useAuth()
  // What is owed is only for the roles that see A/R; for the rest it is not even read.
  const canSeeReceivables = isRoleAllowed(profile?.roles, RECEIVABLES_ROLES)
  const receivables = useReceivables({ enabled: canSeeReceivables })
  const {
    activities: productionActivities,
    events,
    loading: productionLoading,
    error: productionError,
    refreshProductionActivities,
  } = useProductionActivities()
  const {
    drawInvoicePackages, loading: packagesLoading, error: packagesError, refreshDrawInvoicePackages,
  } = useDrawInvoicePackages()
  const { jobs, loading: jobsLoading, error: jobsError, refreshJobs } = useJobs()
  const phaseCoverage = usePhaseCalendarCoverage()
  const {
    builderDrawSchedules,
    jobBillingSetupVersions,
    loading: billingSetupsLoading,
    error: billingSetupsError,
    refreshBuilderBillingSetups,
  } = useBuilderDrawSchedules()

  const metrics = useMemo(() => (
    buildDashboardMetrics(events, drawInvoicePackages, now, days)
  ), [events, drawInvoicePackages, now, days])
  const cutoffSuggestions = useMemo(() => buildUpcomingCutoffSuggestions({
    jobs,
    schedules: builderDrawSchedules,
    jobBillingSetupVersions,
    packages: drawInvoicePackages,
    productionActivities,
    asOfDate: metrics.startKey,
  }), [
    builderDrawSchedules,
    drawInvoicePackages,
    jobBillingSetupVersions,
    jobs,
    metrics.startKey,
    productionActivities,
  ])
  // The same list, aged on the same day, as the A/R screen, so their amounts agree.
  const receivablesDate = californiaDateKey(now)
  const openInvoices = useMemo(() => (
    buildReceivableInvoices(receivables.records, { reportDate: receivablesDate, jobs })
  ), [receivables.records, receivablesDate, jobs])
  const collection = useMemo(() => buildCollectionMetrics(openInvoices), [openInvoices])
  const jobsById = useMemo(() => new Map(jobs.map((job) => [String(job.id), job])), [jobs])
  const actionItems = useMemo(() => buildActionQueue({
    cutoffSuggestions,
    openInvoices,
    unscheduledPhases: phaseCoverage.ready ? phaseCoverage.unscheduled : [],
    jobsById,
    todayKey: metrics.startKey,
  }), [
    cutoffSuggestions,
    jobsById,
    metrics.startKey,
    openInvoices,
    phaseCoverage.ready,
    phaseCoverage.unscheduled,
  ])

  const productionPending = productionLoading || jobsLoading
  const queueLoading = productionLoading
    || jobsLoading
    || packagesLoading
    || billingSetupsLoading
    || receivables.loading
    || (!phaseCoverage.ready && !phaseCoverage.error)
  const queueIncomplete = Boolean(
    productionError || jobsError || packagesError || billingSetupsError || receivables.error
      || phaseCoverage.error,
  )

  const refresh = async () => {
    refreshNow()
    receivables.reload()
    await Promise.allSettled([
      refreshJobs(), refreshProductionActivities(), refreshDrawInvoicePackages(),
      refreshBuilderBillingSetups(),
    ])
  }

  return (
    <Box sx={{ p: { xs: 2, sm: 3, lg: 4 }, maxWidth: 1400, mx: 'auto', fontVariantNumeric: 'tabular-nums' }}>
      <Stack
        direction={{ xs: 'column', sm: 'row' }} spacing={2}
        sx={{ alignItems: { sm: 'flex-end' }, justifyContent: 'space-between', mb: 3 }}
      >
        <Box>
          <Typography variant="h4" component="h1" sx={{ fontWeight: 700, letterSpacing: '-0.015em' }}>
            {formatFullDay(now)}
          </Typography>
          {queueLoading
            ? <Skeleton variant="text" width={360} sx={{ maxWidth: '100%', fontSize: '1rem' }} />
            : (
              <Typography color="text.secondary" sx={{ maxWidth: '60ch' }}>
                {actionSummary(summarizeActionQueue(actionItems), queueIncomplete)}
              </Typography>
            )}
        </Box>
        <Button
          size="small" variant="outlined" startIcon={<RefreshRoundedIcon />}
          onClick={refresh}
          disabled={productionLoading || packagesLoading || jobsLoading || billingSetupsLoading
            || receivables.loading}
          sx={{ alignSelf: { xs: 'flex-start', sm: 'auto' } }}
        >
          Refresh data
        </Button>
      </Stack>

      {[jobsError, productionError, packagesError, billingSetupsError].filter(Boolean).map((error) => (
        <Alert key={error} severity="error" sx={{ mb: 2 }}>{error}</Alert>
      ))}

      <Paper
        variant="outlined"
        sx={{
          display: 'grid', mb: 2.5, borderRadius: 3, overflow: 'hidden',
          gridTemplateColumns: { xs: '1fr', lg: 'minmax(0, 1.65fr) minmax(300px, 1fr)' },
        }}
      >
        <NeedsActionQueue
          items={actionItems}
          loading={queueLoading}
          incomplete={queueIncomplete}
          includesInvoices={canSeeReceivables}
        />
        <Box sx={{ borderTop: { xs: 1, lg: 0 }, borderLeft: { lg: 1 }, borderColor: 'divider' }}>
          {canSeeReceivables && (
            <Box sx={{ p: 2.5, borderBottom: 1, borderColor: 'divider' }}>
              <CollectionSummary
                collection={collection}
                ready={receivables.hasLoaded}
                loading={receivables.loading}
                error={receivables.error}
                onRetry={receivables.reload}
              />
            </Box>
          )}
          <Box sx={{ p: 2.5 }}>
            <PackagePipeline statusCounts={metrics.packageStatusCounts} loading={packagesLoading} />
          </Box>
        </Box>
      </Paper>

      <Paper variant="outlined" sx={{ borderRadius: 3 }}>
        <ProductionSchedule
          timeline={metrics.timeline}
          startKey={metrics.startKey}
          endKey={metrics.endKey}
          days={days}
          onDaysChange={setDays}
          loading={productionPending}
          tentativeCount={metrics.tentativeCount}
        />
      </Paper>
    </Box>
  )
}
