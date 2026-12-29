import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Link as RouterLink, useLocation, useNavigate, useParams } from 'react-router-dom'
import {
  Alert,
  Backdrop,
  Box,
  Button,
  Chip,
  CircularProgress,
  IconButton,
  Tooltip,
  MenuItem,
  Paper,
  Snackbar,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import ArrowBackRoundedIcon from '@mui/icons-material/ArrowBackRounded'
import SyncRoundedIcon from '@mui/icons-material/SyncRounded'
import MarkEmailReadRoundedIcon from '@mui/icons-material/MarkEmailReadRounded'
import LayersRoundedIcon from '@mui/icons-material/LayersRounded'
import { useAuth } from '../../../auth/context/useAuth.js'
import { DRAW_INVOICE_ROLES, canOpenPage, canWork } from '../../../auth/authorization/roleAccess.js'
import { useBuilderDrawSchedules } from '../../../builder-draw-schedules/context/useBuilderDrawSchedules.js'
import { displayInvoiceNumber } from '../../utils/packageInvoiceLabel.js'
import { usePackageSubmissions } from '../../hooks/usePackageSubmissions.js'
import { describeSentHistory, describeSentPackage } from '../../services/packageSubmissionRecord.js'
import { useProductionActivities } from '../../../calendar/context/useProductionActivities.js'
import JobModuleNavigation from '../../../jobs/components/JobModuleNavigation.jsx'
import { useJobs } from '../../../jobs/context/useJobs.js'
import {
  getJobBuilderId,
  jobBelongsToBuilder,
  jobDrawInvoicePath,
  jobPlanPricingPath,
  jobSequenceSheetPath,
} from '../../../jobs/utils/jobRoutes.js'
import { formatBuilding, formatPhase, formatPhaseBuilding } from '../../../sequence-sheets/utils/phaseBuildingCodes.js'
import { useDrawInvoicePackages } from '../../context/useDrawInvoicePackages.js'
import { useQuickbooksInvoiceSync } from '../../hooks/useQuickbooksInvoiceSync.js'
import { usePackageFinalReleaseSplit } from '../../hooks/usePackageFinalReleaseSplit.js'
import {
  createPackagesInOrder,
  describeCreatedPackages,
  packageCreator,
} from '../../utils/createPackagesInOrder.js'
import { describeSavedInvoiceSplit } from '../../utils/packageSplit.js'
import {
  applyInvoicedPackageEdit,
  previewInvoicedPackageEdit,
  refreshQuickbooksPayment,
} from '../../services/quickbooksRepository.js'
import {
  canCorrectDrawPackage,
  canChangeInvoiceDifference,
  canEditInvoicedDrawPackage,
  draftLockReason,
  invoicedEditLockReason,
} from '../../services/drawInvoicePackageRecord.js'
import { canAddPackageNotes } from '../../services/packageNotesRecord.js'
import {
  canCreateQuickbooksInvoice,
  quickbooksPackageStatusView,
} from '../../services/quickbooksRecord.js'
import {
  buildPackageOptionHistory,
  summarizeDrawPackage,
  summarizeRetentionSource,
} from '../../utils/drawPackages.js'
import { buildDrawWorksheet } from '../../utils/drawWorksheet.js'
import {
  isMultiPhasePackage,
  packagePhaseLabels,
  phaseScopeLabel,
} from '../../utils/packagePhaseScope.js'
import {
  formatCurrency,
  formatDate,
} from '../../utils/drawInvoiceFormatters.js'
import { differenceLedgerLine } from '../../utils/invoiceDifference.js'
import { canDeleteDraftPackage } from '../../utils/packageCatalog.js'
import {
  CancelDrawPackageDialog,
  EditDrawPackageDialog,
  TransferDrawPackageCellsDialog,
} from '../DrawPackageCorrectionDialogs.jsx'
import CreateDrawDialog from '../dialogs/CreateDrawDialog.jsx'
import QuickbooksInvoiceDialog from './QuickbooksInvoiceDialog.jsx'
import PackageFinalReleaseNotice from './PackageFinalReleaseNotice.jsx'
import PackageSingleInvoiceNotice from './PackageSingleInvoiceNotice.jsx'
import QuickbooksPackageNotice from './QuickbooksPackageNotice.jsx'
import HyphenPackageNotice from '../shared/HyphenPackageNotice.jsx'
import KbPackageNotice from '../shared/KbPackageNotice.jsx'
import { useHyphenDrawOrders } from '../../hooks/useHyphenDrawOrders.js'
import { useKbPackageOrders } from '../../hooks/useKbPackageOrders.js'
import { compareWithHyphen, savedPackageLines, suggestedDifference } from '../../utils/hyphenPackageCheck.js'
import { compareWithKb, kbReviewText } from '../../utils/kbPackageCheck.js'
import { DrawPackageDetailSkeleton } from '../shared/PackageSkeletons.jsx'
import QuickbooksStatusCard from '../shared/QuickbooksStatusCard.jsx'
import {
  PackageEnvironmentLabel,
  PackageStatusChip,
  PackageStatusControl,
  PackageSummaryPanel,
  ReadinessChip,
} from '../shared/PackageUi.jsx'
import PackageCorrectionHistory from './PackageCorrectionHistory.jsx'
import PackageNotes from './PackageNotes.jsx'
import PackagePriceAdjustmentTable from './PackagePriceAdjustmentTable.jsx'
import PackagePriceDifferenceNotice from './PackagePriceDifferenceNotice.jsx'
import PackageLotChangeOrdersNotice from '../../../change-orders/components/PackageLotChangeOrdersNotice.jsx'
import { usePackageLotChangeOrders } from '../../../change-orders/hooks/useChangeOrderData.js'
import { savedPackageLotIds } from '../../../change-orders/utils/packageLotChangeOrders.js'
import PackageHeaderActions from './PackageHeaderActions.jsx'
import {
  DrawWorksheetTable,
  PackageHardwareTable,
  PackageOptionsTable,
  PackageUtilityTable,
} from './PackageTables.jsx'
import { usePurchaseOrderBacking } from '../../../purchase-orders/hooks/usePurchaseOrders.js'
import { currentPackageOptions } from '../../utils/packagePurchaseOrders.js'
import ViewGeneratedPackageButton from './ViewGeneratedPackageButton.jsx'
import ChangeOrderLinesTable from '../../../change-orders/components/ChangeOrderLinesTable.jsx'

// Loaded on demand: it brings the Release generation screens.
const GeneratePackageDialog = lazy(() => import('./GeneratePackageDialog.jsx'))

// The same roles that can save Job documents can generate a Package's Release.
const RELEASE_ROLES = DRAW_INVOICE_ROLES

export default function DrawPackageDetail() {
  const navigate = useNavigate()
  const location = useLocation()
  const { builderId, jobId, phaseId, packageId } = useParams()
  // Whether the Job's Purchase Orders back the options of this Package (information only).
  const purchaseOrderBacking = usePurchaseOrderBacking(jobId ?? null)
  const {
    jobs,
    loading: jobsLoading,
    error: jobsError,
    refreshJobs,
  } = useJobs()
  const {
    builderDrawSchedules,
    jobBillingSetupVersions,
    loading: billingSetupsLoading,
    error: billingSetupsError,
    refreshBuilderBillingSetups,
  } = useBuilderDrawSchedules()
  const {
    activities: productionActivities,
    loading: productionActivitiesLoading,
    error: productionActivitiesError,
  } = useProductionActivities()
  const {
    drawInvoicePackages,
    loading: packagesLoading,
    error: packagesError,
    saving,
    canManageDrawInvoicePackages,
    refreshDrawInvoicePackages,
    createDrawInvoicePackage,
    createOptionsPackage,
    updateDrawInvoicePackageStatus,
    editDrawInvoicePackage,
    transferDrawPackageCells,
    cancelDrawInvoicePackage,
    addDrawPackageNote,
  } = useDrawInvoicePackages()
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  const [correctionDialog, setCorrectionDialog] = useState(null)
  // Opened with "Generate package" (from an Extra / CO), the page starts with the Package dialog open.
  const [packageDialogOpen, setPackageDialogOpen] = useState(Boolean(location.state?.openGenerate))
  const arrivedToGenerate = Boolean(location.state?.openGenerate)
  useEffect(() => {
    // Once: going back or reloading does not open it again.
    if (arrivedToGenerate) navigate('.', { replace: true, state: null })
  }, [arrivedToGenerate, navigate])
  const [quickbooksDialogOpen, setQuickbooksDialogOpen] = useState(false)
  const [createNotice, setCreateNotice] = useState(null)
  const { profile } = useAuth()
  const focusedPackageRecord = drawInvoicePackages.find(
    (record) =>
      String(record.id) === String(packageId) &&
      String(record.jobId) === String(jobId),
  )
  const [paymentRefresh, setPaymentRefresh] = useState(0)
  const [refreshingPayment, setRefreshingPayment] = useState(false)
  const [paymentError, setPaymentError] = useState(null)
  const quickbooksSync = useQuickbooksInvoiceSync(focusedPackageRecord, paymentRefresh)
  const finalReleaseSplit = usePackageFinalReleaseSplit(focusedPackageRecord)
  // The approved Extras / COs saved before the Sequence Sheet had a Lot this Package bills ("Lot 99"): only told.
  const lotChangeOrders = usePackageLotChangeOrders(jobId, savedPackageLotIds(focusedPackageRecord))
  // The builder's POs from Hyphen, or the orders of the KB Home portal, until the Package is invoiced.
  const comparesWithBuilder = focusedPackageRecord?.packageType === 'DRAW'
    && focusedPackageRecord.quickbooksStatus !== 'CREATED'
    && focusedPackageRecord.status !== 'CANCELLED'
    && canWork(profile?.roles, DRAW_INVOICE_ROLES)
  const hyphenOrders = useHyphenDrawOrders(jobId, { enabled: comparesWithBuilder })
  const kbOrders = useKbPackageOrders(jobId, { enabled: comparesWithBuilder })

  // Asks QuickBooks how the invoice stands (open, overdue, paid...). A Package
  // that is paid there becomes Paid / Closed here. The roles that work in Draw
  // & Invoice only: the same people who send the invoice.
  const checkedPackageId = focusedPackageRecord?.id ?? null
  const canCheckPayment = canWork(profile?.roles, DRAW_INVOICE_ROLES)
    && focusedPackageRecord?.quickbooksStatus === 'CREATED'
  const checkPayment = useCallback(async ({ silent = false } = {}) => {
    if (checkedPackageId == null) return
    if (!silent) {
      setRefreshingPayment(true)
      setPaymentError(null)
    }
    try {
      await refreshQuickbooksPayment(checkedPackageId)
      await refreshDrawInvoicePackages()
      setPaymentRefresh((count) => count + 1)
    } catch (error) {
      if (!silent) setPaymentError(error.message)
    } finally {
      if (!silent) setRefreshingPayment(false)
    }
  }, [checkedPackageId, refreshDrawInvoicePackages])

  // Once when a Package is opened, so what is shown is not stale.
  const autoCheckedRef = useRef(null)
  useEffect(() => {
    if (!canCheckPayment || autoCheckedRef.current === checkedPackageId) return
    autoCheckedRef.current = checkedPackageId
    checkPayment({ silent: true })
  }, [canCheckPayment, checkedPackageId, checkPayment])
  const { submissions, reload: reloadSubmissions } = usePackageSubmissions(
    focusedPackageRecord?.id ?? null,
  )

  const handleCreate = async (input) => {
    const record = await createDrawInvoicePackage(input)
    const job = jobs.find((candidate) => String(candidate.id) === String(record.jobId))
    setCreateDialogOpen(false)
    navigate(
      jobDrawInvoicePath(
        getJobBuilderId(job),
        record.jobId,
        record.phaseId,
        record.id,
      ),
    )
  }

  // A selection that has to be divided, or that bills Options on a Package of their own, becomes
  // several Packages, created one after the other. The page opens the first one and the notice says which were made; if one fails after the first, the
  // ones already made stay and Create Package offers what is left.
  const handleCreateMany = async (inputs) => {
    const result = await createPackagesInOrder(
      packageCreator({ createDraw: createDrawInvoicePackage, createOptions: createOptionsPackage }),
      inputs,
    )
    const [first] = result.created
    const job = jobs.find((candidate) => String(candidate.id) === String(first.jobId))
    setCreateDialogOpen(false)
    setCreateNotice(describeCreatedPackages(result))
    navigate(
      jobDrawInvoicePath(
        getJobBuilderId(job),
        first.jobId,
        first.phaseId,
        first.id,
      ),
    )
  }

  const handleRetry = () => {
    Promise.all([
      refreshJobs(),
      refreshDrawInvoicePackages(),
      refreshBuilderBillingSetups(),
    ]).catch(() => {})
  }

  const loading = jobsLoading || packagesLoading || billingSetupsLoading
  const error = jobsError || packagesError || billingSetupsError

  if (loading && (jobs.length === 0 || drawInvoicePackages.length === 0)) {
    return <DrawPackageDetailSkeleton onBack={() => navigate('/draw-invoice')} />
  }

  const focusedJob = jobs.find(
    (job) =>
      String(job.id) === String(jobId) && jobBelongsToBuilder(job, builderId),
  )

  if (!focusedJob) {
    return (
      <Box sx={{ p: { xs: 2.5, md: 4 } }}>
        <Alert
          severity="error"
          action={<Button color="inherit" onClick={() => navigate('/draw-invoice')}>All packages</Button>}
        >
          This Job does not exist or does not belong to the selected builder.
        </Alert>
      </Box>
    )
  }

  const phases = focusedJob.sequenceSheet?.phases ?? []
  const selectedPhase =
    phases.find((phase) => String(phase.id) === String(phaseId)) ?? phases[0]
  const focusedBuilderId = getJobBuilderId(focusedJob)
  const focusedPackage = drawInvoicePackages.find(
    (record) =>
      String(record.id) === String(packageId) &&
      String(record.jobId) === String(focusedJob.id),
  )
  const focusedInvoiceNumber = focusedPackage ? displayInvoiceNumber(focusedPackage) : null
  const jobBillingSetupIsAvailable = jobBillingSetupVersions.some(
    (version) => String(version.id) === String(focusedJob.billingSetupVersionId),
  )
  const scheduleVersionId = focusedPackage?.setupVersionId
    ?? focusedJob.billingSetupVersionId
  const schedule = jobBillingSetupVersions.find(
    (version) => String(version.id) === String(scheduleVersionId),
  ) ?? builderDrawSchedules.find(
    (item) => String(item.builderId) === String(focusedBuilderId),
  )
  // A draft that bills several Phases (or Buildings) although the Builder takes a single invoice for
  // each. That division is the one asked for, and the Packages made after it have one Phase each, so
  // the Final Release warning (which asks for a division of its own) is not shown.
  const savedInvoiceSplit = focusedPackage?.status === 'DRAFT'
    && (focusedPackage.packageType ?? 'DRAW') === 'DRAW'
    ? describeSavedInvoiceSplit(schedule, focusedJob, [
      ...(focusedPackage.persistedDrawLines ?? []),
      ...(focusedPackage.persistedHardwareLines ?? []),
      ...(focusedPackage.persistedUtilityLines ?? []),
    ].map(({ phaseId }) => phaseId))
    : null
  const finalReleaseSplitShown = schedule?.singleInvoiceScope ? null : finalReleaseSplit
  // What a Package bills stays with the setup it was made with. The documents it needs and how it
  // is delivered follow the setup the Job is on now: the same one, unless the Job was moved to
  // another version after it was billed.
  const jobSetup = jobBillingSetupVersions.find(
    (version) => String(version.id) === String(focusedJob.billingSetupVersionId),
  ) ?? schedule
  const worksheet = buildDrawWorksheet(focusedJob, selectedPhase, schedule)
  const focusedPackagePhaseIds = new Set(
    (focusedPackage?.phaseIds?.length
      ? focusedPackage.phaseIds
      : [focusedPackage?.phaseId])
      .filter((value) => value != null)
      .map(String),
  )
  const isRetentionRelease = focusedPackage?.packageType === 'RETENTION_RELEASE'
  const isPriceAdjustment = focusedPackage?.packageType === 'PRICE_ADJUSTMENT'
  const isOptionsPackage = focusedPackage?.packageType === 'OPTIONS'
  // The Package that invoices an Extra / Change Order: its lines are the lines of that Change Order.
  const isChangeOrderPackage = focusedPackage?.packageType === 'CHANGE_ORDER'
  const retentionSource = isRetentionRelease
    ? summarizeRetentionSource(focusedPackage.retentionRelease, drawInvoicePackages)
    : null
  // None has Lot / Draw cells: the Draw worksheet and its tables do not apply.
  const hasNoDrawCells = isRetentionRelease || isPriceAdjustment || isOptionsPackage || isChangeOrderPackage
  const focusedPackagePhases = focusedPackage?.retentionRelease?.scopeType === 'JOB'
    ? phases
    : phases.filter((phase) => focusedPackagePhaseIds.has(String(phase.id)))
  const chargedOptionRows = buildPackageOptionHistory(
    drawInvoicePackages,
    focusedPackage,
  )
  const packageSummary = focusedPackage
    ? summarizeDrawPackage(
        { ...focusedPackage, chargedOptionRows },
        focusedJob,
        focusedPackagePhases,
        schedule,
      )
    : null
  // What this Package charges now: the Purchase Orders behind these go into its PDF.
  const currentOptionRows = currentPackageOptions(
    packageSummary?.chargedOptionRows ?? packageSummary?.selectedOptionRows ?? [],
  )
  const isMultiPhase = Boolean(focusedPackage)
    && !hasNoDrawCells
    && isMultiPhasePackage(packageSummary?.phaseCount)
  const canCorrectFocusedPackage = canManageDrawInvoicePackages
    && canCorrectDrawPackage(focusedPackage)
  // A Package whose invoice is waiting for payment can still be edited: the same QuickBooks invoice is updated.
  const canEditInvoicedFocusedPackage = canManageDrawInvoicePackages
    && canEditInvoicedDrawPackage(focusedPackage)
  // The difference line of an invoice that exists can be changed under the same conditions.
  const canChangeFocusedInvoiceDifference = canManageDrawInvoicePackages
    && canChangeInvoiceDifference(focusedPackage)
  const canDeleteFocusedPackage = canManageDrawInvoicePackages
    && canDeleteDraftPackage(focusedPackage)
  const canSendToQuickbooks = canCreateQuickbooksInvoice(focusedPackage, profile?.roles)
  const hyphenCheck = comparesWithBuilder
    ? compareWithHyphen(savedPackageLines(focusedPackage), hyphenOrders.orders, jobSetup?.draws)
    : null
  const hyphen = {
    loading: hyphenOrders.loading,
    suggestion: suggestedDifference(hyphenCheck, focusedPackage?.persistedInvoice),
  }
  const kbCheck = comparesWithBuilder ? compareWithKb(savedPackageLines(focusedPackage), kbOrders.orders) : null
  const kb = { loading: kbOrders.loading, review: kbReviewText(kbCheck) }
  const quickbooksView = quickbooksPackageStatusView({
    record: focusedPackage,
    sync: quickbooksSync,
    canSend: canSendToQuickbooks,
  })

  // The edit of an invoiced Package: a preview first, then the change and the new lines in QuickBooks.
  // Past the checks the Package may be changed even if QuickBooks refused, so it is read again either way.
  const saveInvoicedEdit = async (request) => {
    try {
      return await applyInvoicedPackageEdit(request)
    } finally {
      setPaymentRefresh((value) => value + 1)
      await refreshDrawInvoicePackages().catch(() => {})
    }
  }

  const handlePhaseChange = (event) => {
    navigate(jobDrawInvoicePath(focusedBuilderId, focusedJob.id, event.target.value))
  }

  const handlePackageStatusChange = (event) => {
    updateDrawInvoicePackageStatus(focusedPackage.id, event.target.value)
      .catch(() => {})
  }

  const packageContext = isPriceAdjustment
    ? `Job #${focusedJob.code} · Price adjustment`
    : isChangeOrderPackage
    ? `Job #${focusedJob.code} · Extra / ${focusedPackage.changeOrder?.number ?? 'CO'}`
    : isOptionsPackage
    ? `Job #${focusedJob.code} · Options only`
    : isRetentionRelease
    ? `Job #${focusedJob.code} · ${focusedPackage.retentionRelease?.scopeType === 'JOB'
      ? 'Per Job'
      : formatPhaseBuilding(focusedPackage.retentionRelease?.phaseCode, focusedPackage.retentionRelease?.building)}`
    : selectedPhase
      ? `Job #${focusedJob.code} · ${isMultiPhase
        ? packagePhaseLabels(packageSummary.phaseSummaries).join(' · ')
        : formatPhaseBuilding(selectedPhase.name, selectedPhase.building)}`
      : null
  const canCreatePackage = canManageDrawInvoicePackages
    && !billingSetupsLoading
    && jobBillingSetupIsAvailable
  // Why a Draft cannot be edited, moved or deleted, so the button explains itself.
  const carriesPriceChanges = (focusedPackage?.priceDifferences?.lineCount ?? 0) > 0
  const editLockedReason = canManageDrawInvoicePackages && !canCorrectFocusedPackage
    && !canEditInvoicedFocusedPackage && !canDeleteFocusedPackage
    ? (focusedPackage?.status === 'AWAITING_PAYMENT' && focusedPackage.quickbooksStatus === 'CREATED'
      ? invoicedEditLockReason(focusedPackage)
      : draftLockReason(focusedPackage))
    : canManageDrawInvoicePackages && !canCorrectFocusedPackage && carriesPriceChanges
      ? 'This Package collects price changes, so its cells cannot be edited or moved. Cancel it to give them back as pending, then create it again.'
      : null

  return (
    <Box sx={{ minHeight: '100%', bgcolor: 'background.default' }}>
      <Box
        sx={{
          px: { xs: 2, md: 3 },
          pt: 1,
          pb: 2,
          bgcolor: 'background.paper',
          borderBottom: 1,
          borderColor: 'divider',
        }}
      >
        <Button
          color="inherit"
          size="small"
          startIcon={<ArrowBackRoundedIcon />}
          onClick={() => navigate('/draw-invoice')}
          sx={{ ml: -1, mb: 1, color: 'text.secondary' }}
        >
          All packages
        </Button>
        <Stack
          direction={{ xs: 'column', md: 'row' }}
          spacing={2}
          sx={{ alignItems: { md: 'flex-start' }, justifyContent: 'space-between' }}
        >
          {/* The Package number and its status keep their line; the actions wrap when there is no room. */}
          <Box sx={{ flex: { md: '1 0 380px' }, minWidth: 0 }}>
            <Typography variant="body2" color="textSecondary">
              {isPriceAdjustment
                ? `Price Adjustment · ${focusedJob.builder} / ${focusedJob.community}`
                : isChangeOrderPackage
                ? `Invoice of Extra / ${focusedPackage.changeOrder?.number ?? 'CO'} · ${focusedJob.builder} / ${focusedJob.community}`
                : isOptionsPackage
                ? `Options Package · ${focusedJob.builder} / ${focusedJob.community}`
                : isRetentionRelease
                ? `Retention Release · ${focusedJob.builder} / ${focusedJob.community}`
                : `${focusedJob.builder} / ${focusedJob.community}`}
            </Typography>
            {/* Each item of the first line is as tall as the status field, so the Test or
                Production label can hang under the status without moving the rest. */}
            <Stack
              direction="row"
              spacing={1.25}
              useFlexGap
              sx={{ alignItems: 'flex-start', flexWrap: 'wrap', mt: 1 }}
            >
              <Typography
                variant="h5"
                component="h1"
                sx={{ fontWeight: 850, letterSpacing: '-0.01em', lineHeight: '40px' }}
              >
                {focusedPackage?.packageNumber ?? `Job #${focusedJob.code} Draw worksheet`}
              </Typography>
              <Box>
                <Box sx={{ minHeight: 40, display: 'flex', alignItems: 'center' }}>
                  {focusedPackage ? (
                    canManageDrawInvoicePackages && focusedPackage.status !== 'CANCELLED' ? (
                      <PackageStatusControl
                        status={focusedPackage.status}
                        disabled={saving}
                        onChange={handlePackageStatusChange}
                      />
                    ) : (
                      <PackageStatusChip status={focusedPackage.status} />
                    )
                  ) : (
                    <ReadinessChip worksheet={worksheet} />
                  )}
                </Box>
                <PackageEnvironmentLabel record={focusedPackage} />
              </Box>
              {isMultiPhase && (
                <Box sx={{ minHeight: 40, display: 'flex', alignItems: 'center' }}>
                  <Chip
                    size="small"
                    color="warning"
                    icon={<LayersRoundedIcon />}
                    label={`Multi-phase · ${packageSummary.phaseCount} Phases / Buildings`}
                    sx={{ fontWeight: 750 }}
                  />
                </Box>
              )}
            </Stack>
            {(packageContext || focusedInvoiceNumber) && (
              <Typography variant="body2" color="textSecondary" sx={{ mt: 0.5 }}>
                {[packageContext, focusedInvoiceNumber ? `Invoice ${focusedInvoiceNumber}` : null]
                  .filter(Boolean)
                  .join(' · ')}
              </Typography>
            )}
          </Box>
          <Stack spacing={1} sx={{ alignItems: { xs: 'flex-start', md: 'flex-end' }, minWidth: 0 }}>
            <PackageHeaderActions
              leading={(
                <>
                  {quickbooksView && (
                    <QuickbooksStatusCard
                      compact
                      tone={quickbooksView.tone}
                      status={quickbooksView.status}
                      detail={quickbooksView.detail}
                      title={quickbooksView.href ? 'Open this invoice in QuickBooks' : undefined}
                      href={quickbooksView.href ?? undefined}
                      onClick={quickbooksView.action === 'send' && !saving
                        ? () => setQuickbooksDialogOpen(true)
                        : undefined}
                    />
                  )}
                  {canCheckPayment && (
                    <Tooltip
                      title={paymentError
                        ?? 'Check in QuickBooks whether this invoice is open, overdue or paid'}
                    >
                      <span>
                        <IconButton
                          size="small"
                          color={paymentError ? 'error' : 'default'}
                          aria-label="Check payment in QuickBooks"
                          disabled={refreshingPayment}
                          onClick={() => checkPayment()}
                        >
                          {refreshingPayment ? <CircularProgress size={18} /> : <SyncRoundedIcon fontSize="small" />}
                        </IconButton>
                      </span>
                    </Tooltip>
                  )}
                </>
              )}
              viewGenerated={focusedPackage && focusedJob && (
                <ViewGeneratedPackageButton
                  packageRecord={focusedPackage}
                  job={focusedJob}
                  optionRows={currentOptionRows}
                  reloadKey={packageDialogOpen}
                />
              )}
              lockedReason={editLockedReason}
              hasPackage={Boolean(focusedPackage)}
              canGenerate={canWork(profile?.roles, RELEASE_ROLES)}
              canEdit={canCorrectFocusedPackage || canEditInvoicedFocusedPackage}
              canMoveCells={canCorrectFocusedPackage}
              canDelete={canDeleteFocusedPackage}
              canCreate={canCreatePackage}
              saving={saving}
              onGenerate={() => setPackageDialogOpen(true)}
              onEdit={() => setCorrectionDialog('edit')}
              onMoveCells={() => setCorrectionDialog('transfer')}
              onDelete={() => setCorrectionDialog('delete')}
              onCreate={() => {
                setCreateDialogOpen(true)
                // Read again what is saved, so an Option added a moment ago is seen.
                Promise.all([refreshJobs(), refreshDrawInvoicePackages()]).catch(() => {})
              }}
            />
            {submissions.length > 0 && (
              <Tooltip
                arrow
                title={(
                  <Box sx={{ py: 0.5 }}>
                    {describeSentHistory(submissions).map((entry) => (
                      <Box key={entry.id} sx={{ mb: 1, '&:last-child': { mb: 0 } }}>
                        <Typography variant="caption" sx={{ fontWeight: 800, display: 'block' }}>
                          {entry.isLatest ? 'Last sent' : 'Sent earlier'} · {entry.when}
                        </Typography>
                        {entry.recipients.map((email) => (
                          <Typography key={email} variant="caption" sx={{ display: 'block' }}>
                            {email}
                          </Typography>
                        ))}
                      </Box>
                    ))}
                  </Box>
                )}
              >
                <Chip
                  color="success"
                  variant="outlined"
                  tabIndex={0}
                  icon={<MarkEmailReadRoundedIcon />}
                  label={describeSentPackage(submissions)}
                  sx={{ fontWeight: 650, height: 'auto', minHeight: 32 }}
                />
              </Tooltip>
            )}
          </Stack>
        </Stack>
      </Box>

      {packageId == null && (
        <JobModuleNavigation
          active="draw-invoice"
          builderId={focusedBuilderId}
          jobId={focusedJob.id}
        />
      )}

      <Stack spacing={2} sx={{ p: { xs: 2, md: 3 } }}>
        {error && (
          <Alert
            severity="error"
            action={<Button color="inherit" onClick={handleRetry}>Retry</Button>}
          >
            {error}
          </Alert>
        )}
        {focusedPackage?.status === 'CANCELLED' && (
          <Alert severity="info">
            This Package was cancelled on {formatDate(focusedPackage.cancelledAt?.slice(0, 10))}.
            {isPriceAdjustment
              ? ' Its price differences are pending again; the Package number remains for history.'
              : isChangeOrderPackage
              ? ' Its Extra / Change Order can be invoiced again; the Package number remains for history.'
              : isOptionsPackage
              ? ' Its Options can be billed again; the Package number remains for history.'
              : isRetentionRelease
              ? ' Its retained source amounts are available for a new release; the Package number remains for history.'
              : ' Its Lot / Draw cells were released; the Package number remains for history.'}
            {focusedPackage.cancellationReason && ` Reason: ${focusedPackage.cancellationReason}`}
          </Alert>
        )}
        {focusedPackage?.id != null && (
          <PackagePriceDifferenceNotice
            packageId={focusedPackage.id}
            builderId={focusedBuilderId}
            jobId={focusedJob?.id}
          />
        )}
        {comparesWithBuilder && (
          <HyphenPackageNotice check={hyphenCheck} error={hyphenOrders.error} willFill={hyphen.suggestion !== null} />
        )}
        {comparesWithBuilder && <KbPackageNotice check={kbCheck} error={kbOrders.error} />}
        <PackageLotChangeOrdersNotice rows={lotChangeOrders.rows} error={lotChangeOrders.error} />
        <PackageSingleInvoiceNotice split={savedInvoiceSplit} />
        <PackageFinalReleaseNotice split={finalReleaseSplitShown} />
        <QuickbooksPackageNotice
          record={focusedPackage}
          sync={quickbooksSync}
          href={quickbooksView?.href}
          canSend={canSendToQuickbooks}
          role={profile?.roles}
          onSend={() => setQuickbooksDialogOpen(true)}
          onChanged={() => {
            setPaymentRefresh((value) => value + 1)
            refreshDrawInvoicePackages()
          }}
        />
        {phases.length === 0 ? (
          <Alert
            severity="info"
            action={canOpenPage(profile?.roles, 'scheduling') ? (
              <Button component={RouterLink} to={jobSequenceSheetPath(focusedBuilderId, focusedJob.id)} color="inherit">
                Open Sequence Sheet
              </Button>
            ) : undefined}
          >
            This Job has no phases yet. Create a phase and assign its lots first.
          </Alert>
        ) : (
          <>
            {isRetentionRelease && focusedPackage.status !== 'CANCELLED' && (
              <Alert severity="success">
                This is a positive retention release. Retention and WRAP are not deducted again.
              </Alert>
            )}

            {isOptionsPackage && focusedPackage.status !== 'CANCELLED' && (
              <Alert severity="info">
                This Package bills Options of Lots that already reached the Options Draw, with no
                Lot / Draw cell. Retention and WRAP are deducted Option by Option, and the Retention
                Release includes what was retained here. Its Release is the Conditional Progress
                Release, like a Draw's, and it is sent to QuickBooks from the QuickBooks card, like
                any other Package.
              </Alert>
            )}

            {isPriceAdjustment && focusedPackage.status !== 'CANCELLED' && (
              <Alert severity="info">
                This Package invoices price differences of Packages that could not change. Retention
                and WRAP are deducted like in any Package, and the Retention Release includes what was
                retained here. It is sent to QuickBooks from the QuickBooks card, like any other
                Package.
              </Alert>
            )}

            {isChangeOrderPackage && focusedPackage.status !== 'CANCELLED' && (
              <Alert
                severity="info"
                action={focusedPackage.changeOrderId != null && (
                  <Button
                    color="inherit"
                    size="small"
                    component={RouterLink}
                    to={`/change-orders/${focusedPackage.changeOrderId}`}
                    sx={{ whiteSpace: 'nowrap' }}
                  >
                    Open {focusedPackage.changeOrder?.number ?? 'the Extra / CO'}
                  </Button>
                )}
              >
                <strong>This Package is the invoice of {focusedPackage.changeOrder?.number ?? 'an Extra / Change Order'}.</strong>{' '}
                Its page shows this same invoice, PDF and emails: what is done in one is seen in the other. The work and
                its approval are there; the invoice and its payment are here. It has no Retention or WRAP.
              </Alert>
            )}

            {isChangeOrderPackage ? (
              <PackageSummaryPanel
                facts={[
                  { label: 'Extra / CO', value: focusedPackage.changeOrder?.number ?? '' },
                  {
                    label: 'Lines',
                    value: focusedPackage.changeOrder?.lineCount ?? 0,
                    detail: focusedPackage.changeOrder?.poCoNumber
                      ? `PO / CO # ${focusedPackage.changeOrder.poCoNumber}`
                      : undefined,
                  },
                ]}
                lines={[
                  { label: 'Extra / CO', value: formatCurrency(packageSummary.grossAmount) },
                  { label: 'Retention', value: formatCurrency(0), tone: 'muted' },
                  { label: 'WRAP', value: formatCurrency(0), tone: 'muted' },
                ]}
                total={{
                  label: 'Invoice Amount',
                  value: formatCurrency(packageSummary.invoiceAmount),
                  detail: focusedInvoiceNumber ? `Invoice ${focusedInvoiceNumber}` : 'Invoice pending',
                }}
              />
            ) : isOptionsPackage ? (
              <PackageSummaryPanel
                facts={[
                  {
                    label: 'Options billed',
                    value: focusedPackage.persistedOptionLines.length,
                  },
                  {
                    label: 'Lots',
                    value: new Set(focusedPackage.persistedOptionLines.map(({ lotId }) => lotId)).size,
                  },
                ]}
                lines={[
                  { label: 'Options', value: formatCurrency(packageSummary.currentDraw) },
                  { label: 'Retention', value: formatCurrency(packageSummary.retention), tone: packageSummary.retention > 0 ? 'deduction' : 'muted' },
                  { label: 'WRAP', value: formatCurrency(packageSummary.wrapInsurance), tone: packageSummary.wrapInsurance > 0 ? 'deduction' : 'muted' },
                  ...[differenceLedgerLine(packageSummary)].filter(Boolean),
                ]}
                total={{
                  label: 'Invoice Amount',
                  value: formatCurrency(packageSummary.invoiceAmount),
                  detail: focusedInvoiceNumber ? `Invoice ${focusedInvoiceNumber}` : 'Invoice pending',
                }}
              />
            ) : isPriceAdjustment ? (
              <PackageSummaryPanel
                facts={[
                  {
                    label: 'Source Packages',
                    value: focusedPackage.priceAdjustment?.sourcePackageCount ?? 0,
                  },
                  {
                    label: 'Difference lines',
                    value: focusedPackage.priceAdjustment?.lineCount ?? 0,
                  },
                ]}
                lines={[
                  {
                    label: 'Price difference',
                    value: formatCurrency(focusedPackage.priceAdjustment?.grossAmount ?? 0),
                  },
                  {
                    label: 'Retention',
                    value: formatCurrency(focusedPackage.priceAdjustment?.retentionAmount ?? 0),
                    tone: (focusedPackage.priceAdjustment?.retentionAmount ?? 0) > 0 ? 'deduction' : 'muted',
                  },
                  {
                    label: 'WRAP',
                    value: formatCurrency(focusedPackage.priceAdjustment?.wrapAmount ?? 0),
                    tone: (focusedPackage.priceAdjustment?.wrapAmount ?? 0) > 0 ? 'deduction' : 'muted',
                  },
                ]}
                total={{
                  label: 'Invoice Amount',
                  value: formatCurrency(packageSummary.invoiceAmount),
                  detail: focusedInvoiceNumber ? `Invoice ${focusedInvoiceNumber}` : 'Invoice pending',
                }}
              />
            ) : isRetentionRelease ? (
              <PackageSummaryPanel
                facts={[
                  {
                    label: 'Release scope',
                    value: focusedPackage.retentionRelease?.scopeType === 'JOB'
                      ? 'Per Job'
                      : formatBuilding(focusedPackage.retentionRelease?.building) || 'No building',
                    detail: focusedPackage.retentionRelease?.scopeType === 'BUILDING'
                      ? formatPhase(focusedPackage.retentionRelease?.phaseCode)
                      : `Job #${focusedJob.code}`,
                  },
                  {
                    label: 'Lots billed',
                    value: retentionSource.lotCount,
                    detail: `Cutoff ${formatDate(focusedPackage.retentionRelease?.sourceCutoffDate)}`,
                  },
                  {
                    label: 'Options billed',
                    value: retentionSource.optionCount,
                  },
                ]}
                lines={[
                  {
                    label: 'Retention released',
                    value: formatCurrency(focusedPackage.retentionRelease?.retainedAmount),
                  },
                ]}
                total={{
                  label: 'Invoice Amount',
                  value: formatCurrency(packageSummary.invoiceAmount),
                  detail: [
                    focusedInvoiceNumber ? `Invoice ${focusedInvoiceNumber}` : 'Invoice pending',
                    `available ${formatDate(focusedPackage.retentionRelease?.availableDate)}`,
                  ].join(' · '),
                }}
              />
            ) : packageSummary ? (
              <PackageSummaryPanel
                facts={[
                  {
                    label: packageSummary.utilityCount > 0 && packageSummary.lotCount === 0
                      ? 'Utility rows'
                      : 'Lots in package',
                    value: packageSummary.utilityCount > 0 && packageSummary.lotCount === 0
                      ? packageSummary.utilityCount
                      : packageSummary.lotCount,
                  },
                  {
                    label: 'Draws in package',
                    value: focusedPackage.drawIndexes.length,
                    chips: focusedPackage.drawIndexes.map((drawIndex) => `Draw ${drawIndex + 1}`),
                  },
                ]}
                lines={[
                  { label: 'Current Draw', value: formatCurrency(packageSummary.currentDraw) },
                  { label: 'Retention', value: formatCurrency(packageSummary.retention), tone: packageSummary.retention > 0 ? 'deduction' : 'muted' },
                  { label: 'WRAP', value: formatCurrency(packageSummary.wrapInsurance), tone: packageSummary.wrapInsurance > 0 ? 'deduction' : 'muted' },
                  ...[differenceLedgerLine(packageSummary)].filter(Boolean),
                ]}
                total={{
                  label: 'Invoice Amount',
                  value: formatCurrency(packageSummary.invoiceAmount),
                  detail: focusedInvoiceNumber ? `Invoice ${focusedInvoiceNumber}` : 'Invoice pending',
                }}
                note={[
                  packageSummary.optionsTotal > 0 && `Options ${formatCurrency(packageSummary.optionsTotal)}`,
                  packageSummary.hardwareTotal > 0 && `Hardware ${formatCurrency(packageSummary.hardwareTotal)}`,
                  packageSummary.utilityTotal > 0 && `Utility ${formatCurrency(packageSummary.utilityTotal)}`,
                ].filter(Boolean).join(' · ') || null}
              />
            ) : (
              <Alert severity="info">
                This is the worksheet overview. Use New Package to select lots and
                one or more available draws for a new package.
              </Alert>
            )}

            {focusedPackage?.id != null && (
              <PackageNotes
                package={focusedPackage}
                canAdd={canAddPackageNotes(profile?.roles)}
                onAdd={(body) => addDrawPackageNote(focusedPackage.id, body)}
              />
            )}

            {isMultiPhase && (
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                spacing={1}
                useFlexGap
                sx={{
                  px: 2,
                  py: 1,
                  border: 1,
                  borderColor: 'divider',
                  borderRadius: 2,
                  bgcolor: 'background.paper',
                  alignItems: { sm: 'center' },
                }}
              >
                <Typography variant="body2" color="textSecondary">
                  {packageSummary.phaseCount} Phases / Buildings on one invoice. Jump to a worksheet:
                </Typography>
                <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap' }}>
                  {focusedPackagePhases.map((phase) => (
                    <Chip
                      key={phase.id}
                      size="small"
                      clickable
                      component="a"
                      href={`#package-phase-${phase.id}`}
                      label={phaseScopeLabel(phase.name, phase.building)}
                    />
                  ))}
                </Stack>
              </Stack>
            )}

            {!hasNoDrawCells && !worksheet.hasSchedule && (
              <Alert
                severity="warning"
                action={canOpenPage(profile?.roles, 'billing')
                  ? <Button component={RouterLink} to="/builder-draw-schedules" color="inherit">Configure schedule</Button>
                  : undefined}
              >
                {focusedJob.builder} does not have a Builder Setup.
              </Alert>
            )}
            {!hasNoDrawCells && (worksheet.missingPlanCount > 0 || worksheet.unpricedLotCount > 0) && (
              <Alert
                severity="warning"
                action={canOpenPage(profile?.roles, 'planning')
                  ? <Button component={RouterLink} to={jobPlanPricingPath(focusedBuilderId, focusedJob.id)} color="inherit">Open pricing</Button>
                  : undefined}
              >
                Complete missing plan assignments and prices before creating a package.
              </Alert>
            )}

            {!hasNoDrawCells && !isMultiPhase && (
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                spacing={1.5}
                sx={{ alignItems: { sm: 'center' }, justifyContent: 'space-between' }}
              >
                <Typography variant="body2" color="textSecondary">
                  Choose a Phase / Building to review which lot and draw combinations are available or already packaged.
                </Typography>
                <TextField
                  select
                  size="small"
                  label="Phase / Building"
                  value={selectedPhase?.id ?? ''}
                  onChange={handlePhaseChange}
                  sx={{ minWidth: { xs: '100%', sm: 280 }, bgcolor: 'background.paper' }}
                >
                  {phases.map((phase) => (
                    <MenuItem key={phase.id} value={phase.id}>
                      {formatPhaseBuilding(phase.name, phase.building)} ·{' '}
                      {(phase.lots ?? []).filter((row) => !row.isUtilityBuilding).length} lots
                      {(phase.lots ?? []).some((row) => row.isUtilityBuilding)
                        ? ` · ${(phase.lots ?? []).filter((row) => row.isUtilityBuilding).length} Utility`
                        : ''}
                    </MenuItem>
                  ))}
                </TextField>
              </Stack>
            )}

            {!hasNoDrawCells && !isMultiPhase && <DrawWorksheetTable
              job={focusedJob}
              phase={selectedPhase}
              worksheet={worksheet}
              packages={drawInvoicePackages}
              currentPackageId={focusedPackage?.id}
            />}
            {isMultiPhase && focusedPackagePhases.map((phase, index) => (
              <Box key={phase.id} id={`package-phase-${phase.id}`} sx={{ scrollMarginTop: 16 }}>
                <DrawWorksheetTable
                  job={focusedJob}
                  phase={phase}
                  worksheet={buildDrawWorksheet(focusedJob, phase, schedule)}
                  packages={drawInvoicePackages}
                  currentPackageId={focusedPackage.id}
                  phaseHeading={`${index + 1} of ${focusedPackagePhases.length} · ${phaseScopeLabel(phase.name, phase.building)}`}
                />
              </Box>
            ))}

            {focusedPackage && !hasNoDrawCells && <PackageHardwareTable summary={packageSummary} />}
            {focusedPackage && !hasNoDrawCells && <PackageUtilityTable summary={packageSummary} />}
            {focusedPackage && (isOptionsPackage || (!hasNoDrawCells && packageSummary.lotCount > 0)) && (
              <PackageOptionsTable summary={packageSummary} backing={purchaseOrderBacking} />
            )}
            {focusedPackage && isPriceAdjustment && (
              <PackagePriceAdjustmentTable adjustment={focusedPackage.priceAdjustment} />
            )}
            {focusedPackage && isChangeOrderPackage && focusedPackage.changeOrderId && (
              <Paper variant="outlined" component="section" aria-label="Lines of the Extra / CO" sx={{ borderRadius: 2, overflow: 'hidden' }}>
                <Box sx={{ px: 2, py: 1.5 }}>
                  <Typography sx={{ fontWeight: 800 }}>Lines of {focusedPackage.changeOrder?.number ?? 'the Extra / CO'}</Typography>
                  <Typography variant="body2" color="textSecondary">
                    What the invoice charges, Lot by Lot. On the invoice, Lots with the same Plan, Scope and price go on one line.
                  </Typography>
                </Box>
                <Box sx={{ overflowX: 'auto', borderTop: 1, borderColor: 'divider' }}>
                  <ChangeOrderLinesTable
                    changeOrderId={focusedPackage.changeOrderId}
                    number={focusedPackage.changeOrder?.number ?? 'the Extra / CO'}
                  />
                </Box>
              </Paper>
            )}
            {focusedPackage && carriesPriceChanges && (
              <PackagePriceAdjustmentTable
                adjustment={focusedPackage.priceDifferences}
                title="Change Price"
                description="What this Package also charges for earlier Packages whose Phases changed price: what the same Draws would have billed at the new price, minus what those Packages billed. Each one is a row of the invoice."
                totalLabel="Total of the price changes"
              />
            )}
            {focusedPackage?.corrections?.length > 0 && (
              <PackageCorrectionHistory package={focusedPackage} />
            )}
          </>
        )}
      </Stack>

      {createDialogOpen && (
        <CreateDrawDialog
          jobs={jobs}
          schedules={builderDrawSchedules}
          jobBillingSetupVersions={jobBillingSetupVersions}
          packages={drawInvoicePackages}
          productionActivities={productionActivities}
          productionActivitiesLoading={productionActivitiesLoading}
          productionActivitiesError={productionActivitiesError}
          initialJobId={focusedJob.id}
          initialPhaseId={selectedPhase?.id}
          onClose={() => setCreateDialogOpen(false)}
          onCreate={handleCreate}
          onCreateMany={handleCreateMany}
        />
      )}
      {packageDialogOpen && focusedPackage && (
        <Suspense
          fallback={(
            <Backdrop open sx={{ zIndex: 'modal' }}>
              <CircularProgress color="inherit" />
            </Backdrop>
          )}
        >
          <GeneratePackageDialog
            packageRecord={focusedPackage}
            job={focusedJob}
            packages={drawInvoicePackages}
            optionRows={currentOptionRows}
            canCreateInvoice={canSendToQuickbooks}
            hyphen={hyphen}
            kb={kb}
            onInvoiceCreated={refreshDrawInvoicePackages}
            canChangeDifference={canChangeFocusedInvoiceDifference}
            submission={{
              method: jobSetup?.submissionMethod,
              destination: jobSetup?.submissionDestination,
            }}
            requiresRelease={jobSetup ? jobSetup.requiresRelease : true}
            requiresPaymentSchedule={jobSetup ? jobSetup.requiresPaymentSchedule : true}
            submissions={submissions}
            onSent={() => {
              reloadSubmissions()
              refreshDrawInvoicePackages()
            }}
            onGenerated={refreshDrawInvoicePackages}
            onClose={() => setPackageDialogOpen(false)}
          />
        </Suspense>
      )}

      {quickbooksDialogOpen && focusedPackage && (
        <QuickbooksInvoiceDialog
          record={focusedPackage}
          hyphen={hyphen}
          kb={kb}
          onClose={() => setQuickbooksDialogOpen(false)}
          onSettled={refreshDrawInvoicePackages}
        />
      )}

      {correctionDialog === 'edit' && focusedPackage && (
        <EditDrawPackageDialog
          record={focusedPackage}
          job={focusedJob}
          phase={selectedPhase}
          phases={focusedPackagePhases}
          schedule={schedule}
          packages={drawInvoicePackages}
          productionActivities={productionActivities}
          submissions={submissions}
          onPreviewInvoiced={previewInvoicedPackageEdit}
          onSaveInvoiced={saveInvoicedEdit}
          onResend={() => {
            setCorrectionDialog(null)
            setPackageDialogOpen(true)
          }}
          onClose={() => setCorrectionDialog(null)}
          onSave={editDrawInvoicePackage}
        />
      )}
      {correctionDialog === 'transfer' && focusedPackage && (
        <TransferDrawPackageCellsDialog
          target={focusedPackage}
          job={focusedJob}
          schedule={schedule}
          packages={drawInvoicePackages}
          onClose={() => setCorrectionDialog(null)}
          onTransfer={transferDrawPackageCells}
        />
      )}
      {correctionDialog === 'delete' && focusedPackage && (
        <CancelDrawPackageDialog
          record={focusedPackage}
          onClose={() => setCorrectionDialog(null)}
          onCancel={cancelDrawInvoicePackage}
        />
      )}
      <Snackbar
        open={Boolean(createNotice)}
        autoHideDuration={createNotice?.severity === 'error' ? 12000 : 6000}
        onClose={() => setCreateNotice(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      >
        <Alert severity={createNotice?.severity ?? 'success'} onClose={() => setCreateNotice(null)} variant="filled">
          {createNotice?.message}
        </Alert>
      </Snackbar>
    </Box>
  )
}
