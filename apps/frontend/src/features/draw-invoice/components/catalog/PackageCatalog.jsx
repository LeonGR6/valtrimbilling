import { useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  CircularProgress,
  IconButton,
  InputAdornment,
  MenuItem,
  Stack,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import AccountBalanceWalletRoundedIcon from '@mui/icons-material/AccountBalanceWalletRounded'
import PostAddRoundedIcon from '@mui/icons-material/PostAddRounded'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import AttachMoneyRoundedIcon from '@mui/icons-material/AttachMoneyRounded'
import FolderOpenRoundedIcon from '@mui/icons-material/FolderOpenRounded'
import LockRoundedIcon from '@mui/icons-material/LockRounded'
import LinkRoundedIcon from '@mui/icons-material/LinkRounded'
import PeopleAltRoundedIcon from '@mui/icons-material/PeopleAltRounded'
import ReceiptLongRoundedIcon from '@mui/icons-material/ReceiptLongRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import { useCurrentDate } from '../../../../hooks/useCurrentDate.js'
import { usePersistentState, isStoredString } from '../../../../hooks/usePersistentState.js'
import { DRAW_INVOICE_ROLES, RECEIVABLES_ROLES, canWork, isRoleAllowed } from '../../../auth/authorization/roleAccess.js'
import { useAuth } from '../../../auth/context/useAuth.js'
import { getJobBuilderId } from '../../../jobs/utils/jobRoutes.js'
import { useJobDocuments } from '../../hooks/useJobDocuments.js'
import { useKbReadyToBill } from '../../hooks/useKbReadyToBill.js'
import { usePackagesByPo } from '../../hooks/usePackagesByPo.js'
import { useQuickbooksConnection } from '../../hooks/useQuickbooksConnection.js'
import { countPackagesMissingRequiredDocuments } from '../../services/jobDocumentRecord.js'
import {
  CancelDrawPackageDialog,
  EditDrawPackageDialog,
  TransferDrawPackageCellsDialog,
} from '../DrawPackageCorrectionDialogs.jsx'
import JobDocumentsCatalog from '../documents/JobDocumentsCatalog.jsx'
import ReceivablesCatalog from '../receivables/ReceivablesCatalog.jsx'
import BillableChangeOrdersCatalog from '../../../change-orders/components/BillableChangeOrdersCatalog.jsx'
import { CHANGE_ORDERS_ENABLED } from '../../../../config/appConfig.js'
import { DRAW_PACKAGE_STATUS_LABELS } from '../../services/drawInvoicePackageRecord.js'
import { localDateKey } from '../../utils/calendarDrawSuggestions.js'
import { summarizeDrawPackage } from '../../utils/drawPackages.js'
import { formatCurrency } from '../../utils/drawInvoiceFormatters.js'
import { buildKbReadySuggestions } from '../../utils/kbReadyToBill.js'
import { buildPackageSuggestions } from '../../utils/packageSuggestions.js'
import { buildRetentionSuggestions } from '../../utils/retentionSuggestions.js'
import {
  PACKAGE_CATALOG_TABS,
  PARTIALLY_PAID_TAB,
  countPartiallyPaidPackages,
  filterPackageCatalogContexts,
  isValidPackageSort,
  nextPackageSort,
  packageCatalogBuilderOptions,
  packageCatalogCommunityOptions,
  sortPackageCatalogContexts,
  summarizePackageCatalogStatuses,
} from '../../utils/packageCatalog.js'
import CatalogSection from './CatalogSection.jsx'
import KbReadyPanel from './KbReadyPanel.jsx'
import MissedCutoffsPanel from './MissedCutoffsPanel.jsx'
import PackageSuggestionsPanel from './PackageSuggestionsPanel.jsx'
import RetentionSuggestionsPanel from './RetentionSuggestionsPanel.jsx'
import ChangeOrderSuggestionsPanel from './ChangeOrderSuggestionsPanel.jsx'
import HyphenChanges from '../../../hyphen-orders/components/HyphenChanges.jsx'
import { useHyphenChanges } from '../../../hyphen-orders/hooks/useHyphenChanges.js'
import { useChangeOrderSuggestionData } from '../../../change-orders/hooks/useChangeOrderData.js'
import { buildChangeOrderSuggestions } from '../../../change-orders/utils/changeOrderSuggestions.js'
import PackageTable from './PackageTable.jsx'
import QuickbooksConnectButton from './QuickbooksConnectButton.jsx'
import QuickbooksConnectionsDialog from './QuickbooksConnectionsDialog.jsx'
import QuickbooksCustomersDialog from './QuickbooksCustomersDialog.jsx'
import QuickbooksModeSwitch from './QuickbooksModeSwitch.jsx'

const packageSummaryCards = [
  { status: 'DRAFT', icon: <ReceiptLongRoundedIcon />, color: 'primary.main' },
  { status: 'AWAITING_PAYMENT', icon: <AttachMoneyRoundedIcon />, color: 'info.main' },
  { status: 'PAID_CLOSED', icon: <LockRoundedIcon />, color: 'success.main' },
]

function getPackageContext(record, jobs, schedules, jobBillingSetupVersions) {
  const job = jobs.find((candidate) => String(candidate.id) === String(record.jobId))
  const jobPhases = job?.sequenceSheet?.phases ?? []
  const phaseIds = new Set(
    (record.phaseIds?.length ? record.phaseIds : [record.phaseId])
      .filter((value) => value != null)
      .map(String),
  )
  const phases = record.retentionRelease?.scopeType === 'JOB'
    ? jobPhases
    : jobPhases.filter((candidate) => phaseIds.has(String(candidate.id)))
  const phase = phases[0] ?? jobPhases[0]
  const schedule = jobBillingSetupVersions.find(
    (candidate) => String(candidate.id) === String(record.setupVersionId),
  ) ?? schedules.find(
    (candidate) =>
      String(candidate.builderId) === String(getJobBuilderId(job)),
  )

  if (!job || !phase) return null
  return {
    record,
    job,
    phase,
    phases,
    schedule,
    summary: summarizeDrawPackage(record, job, phases, schedule),
  }
}

const summaryCardSx = (color, selected, interactive) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 1.25,
  minWidth: 0,
  width: '100%',
  px: 1.5,
  py: 1,
  textAlign: 'left',
  border: 1,
  borderColor: selected ? color : 'divider',
  borderRadius: 2,
  bgcolor: 'background.paper',
  boxShadow: selected ? (theme) => `inset 0 0 0 1px ${theme.palette.primary.main}` : 'none',
  transition: 'border-color 120ms, background-color 120ms',
  cursor: interactive ? 'pointer' : 'default',
  '&:hover': interactive ? { bgcolor: 'action.hover' } : undefined,
  '&.Mui-focusVisible': { outline: 2, outlineStyle: 'solid', outlineColor: 'primary.main' },
})

function SummaryIcon({ children, color, bgcolor }) {
  return (
    <Box sx={{
      width: 34, height: 34, flexShrink: 0, borderRadius: 1.5,
      display: 'grid', placeItems: 'center', '& svg': { fontSize: 20 },
      bgcolor: bgcolor ?? 'action.hover', color,
    }}>
      {children}
    </Box>
  )
}

function PackageSummaryCard({ status, icon, color, count, total, owed, selected, onSelect }) {
  // Awaiting payment says what is still owed when an invoice was partly paid.
  const partlyOwed = status === 'AWAITING_PAYMENT' && Math.round(owed * 100) < Math.round(total * 100)

  return (
    <ButtonBase
      onClick={onSelect}
      aria-pressed={selected}
      aria-label={`Show ${DRAW_PACKAGE_STATUS_LABELS[status]} Packages`}
      sx={summaryCardSx(color, selected, true)}
    >
      <SummaryIcon color={color}>{icon}</SummaryIcon>
      <Box sx={{ minWidth: 0 }}>
        <Stack direction="row" spacing={0.75} sx={{ alignItems: 'baseline' }}>
          <Typography variant="h6" sx={{ fontWeight: 850, lineHeight: 1.2 }}>
            {count}
          </Typography>
          <Typography variant="body2" sx={{ fontWeight: 750 }} color="textSecondary" noWrap>
            {DRAW_PACKAGE_STATUS_LABELS[status]}
          </Typography>
        </Stack>
        <Typography variant="caption" color="textSecondary" noWrap component="div" sx={{ fontVariantNumeric: 'tabular-nums' }}>
          {partlyOwed
            ? `${formatCurrency(owed)} owed · ${formatCurrency(total)} invoiced`
            : `${formatCurrency(total)} invoice total`}
        </Typography>
      </Box>
    </ButtonBase>
  )
}

function MissingDocumentsSummaryCard({ count, loading, unavailable }) {
  return (
    <Box sx={summaryCardSx('divider', false, false)}>
      <SummaryIcon color="warning.dark" bgcolor="warning.light">
        <FolderOpenRoundedIcon />
      </SummaryIcon>
      <Box sx={{ minWidth: 0 }}>
        <Stack direction="row" spacing={0.75} sx={{ alignItems: 'baseline' }}>
          {loading ? (
            <CircularProgress size={16} aria-label="Loading missing document Jobs" />
          ) : (
            <Typography variant="h6" sx={{ fontWeight: 850, lineHeight: 1.2 }}>
              {unavailable ? '—' : count}
            </Typography>
          )}
          <Typography variant="body2" sx={{ fontWeight: 750 }} color="textSecondary" noWrap>
            Missing Documents
          </Typography>
        </Stack>
        <Typography variant="caption" color="textSecondary" noWrap component="div">
          {unavailable ? 'Document status unavailable' : 'Packages with pending requirements'}
        </Typography>
      </Box>
    </Box>
  )
}

export default function PackageCatalog({
  jobs,
  schedules,
  jobBillingSetupVersions,
  packages,
  productionActivities,
  productionActivitiesLoading,
  productionActivitiesError,
  canManage,
  createDisabled,
  error,
  onRetry,
  onOpen,
  onCreate,
  onReviewSuggestion,
  onReviewRetention,
  onEdit,
  onTransfer,
  onDelete,
}) {
  const { profile } = useAuth()
  // The Draw & Invoice role works with Packages and Documents; A/R is not for it.
  const canSeeReceivables = isRoleAllowed(profile?.roles, RECEIVABLES_ROLES)
  const [storedCatalogTab, setCatalogTab] = usePersistentState(
    'draw-invoice:section',
    'packages',
    (value) => value === 'packages' || value === 'documents' || value === 'ar' || value === 'co',
  )
  // A tab remembered from before (or from another user of this browser) that this role cannot open, or the
  // Extras / COs tab while Extras / COs are closed.
  const catalogTab = (storedCatalogTab === 'ar' && !canSeeReceivables)
    || (storedCatalogTab === 'co' && !CHANGE_ORDERS_ENABLED)
    ? 'packages'
    : storedCatalogTab
  const [search, setSearch] = usePersistentState('draw-invoice:packages:search', '', isStoredString)
  const [statusTab, setStatusTab] = usePersistentState(
    'draw-invoice:packages:status',
    'ALL',
    (value) => PACKAGE_CATALOG_TABS.some((tab) => tab.value === value),
  )
  const [storedBuilderFilter, setBuilderFilter] = usePersistentState(
    'draw-invoice:packages:builder',
    'ALL',
    isStoredString,
  )
  const [storedCommunityFilter, setCommunityFilter] = usePersistentState(
    'draw-invoice:packages:community',
    'ALL',
    isStoredString,
  )
  const [packageSort, setPackageSort] = usePersistentState(
    'draw-invoice:packages:sort',
    null,
    isValidPackageSort,
  )
  const [catalogAction, setCatalogAction] = useState(null)
  const [customersDialogOpen, setCustomersDialogOpen] = useState(false)
  const [connectionsDialogOpen, setConnectionsDialogOpen] = useState(false)
  const [today] = useCurrentDate()
  const asOfDate = localDateKey(today)
  const jobDocuments = useJobDocuments(jobs)
  const quickbooks = useQuickbooksConnection()
  const packageSuggestions = useMemo(
    () => buildPackageSuggestions({
      jobs,
      schedules,
      jobBillingSetupVersions,
      packages,
      productionActivities,
      asOfDate,
    }),
    [
      asOfDate,
      jobBillingSetupVersions,
      jobs,
      packages,
      productionActivities,
      schedules,
    ],
  )
  // What KB Home already pays and no Package bills, read again when the Packages change.
  const kbReady = useKbReadyToBill({ enabled: canWork(profile?.roles, DRAW_INVOICE_ROLES), refreshKey: packages })
  const kbReadySuggestions = useMemo(
    () => buildKbReadySuggestions({ rows: kbReady.ready, jobs, packages }),
    [jobs, kbReady.ready, packages],
  )
  const retentionSuggestions = useMemo(
    () => buildRetentionSuggestions({
      jobs,
      schedules,
      jobBillingSetupVersions,
      packages,
      asOfDate,
    }),
    [asOfDate, jobBillingSetupVersions, jobs, packages, schedules],
  )
  // The approved Extras / COs whose Calendar events fall by the Builder cutoff, like the Package Suggestions.
  const changeOrderData = useChangeOrderSuggestionData(CHANGE_ORDERS_ENABLED)
  const changeOrderSuggestions = useMemo(
    () => buildChangeOrderSuggestions({
      orders: changeOrderData.orders,
      lineDates: changeOrderData.lineDates,
      jobs,
      schedules,
      jobBillingSetupVersions,
      asOfDate,
    }),
    [asOfDate, changeOrderData.lineDates, changeOrderData.orders, jobBillingSetupVersions, jobs, schedules],
  )
  const contexts = useMemo(
    () => packages.map((record) => getPackageContext(
      record,
      jobs,
      schedules,
      jobBillingSetupVersions,
    )).filter(Boolean),
    [jobBillingSetupVersions, jobs, packages, schedules],
  )
  const activeContexts = useMemo(
    () => filterPackageCatalogContexts(contexts),
    [contexts],
  )
  const builderOptions = useMemo(
    () => packageCatalogBuilderOptions(contexts),
    [contexts],
  )
  // A remembered Builder or Community that no longer exists falls back to "All".
  const builderFilter = storedBuilderFilter === 'ALL'
    || builderOptions.some(({ id }) => id === storedBuilderFilter)
    ? storedBuilderFilter
    : 'ALL'
  const communityOptions = useMemo(
    () => packageCatalogCommunityOptions(contexts, builderFilter),
    [contexts, builderFilter],
  )
  const communityFilter = storedCommunityFilter === 'ALL'
    || communityOptions.includes(storedCommunityFilter)
    ? storedCommunityFilter
    : 'ALL'
  // The Builder's PO number finds the Packages that bill it, too.
  const poSearch = usePackagesByPo(search)
  const scopedContexts = useMemo(
    () => filterPackageCatalogContexts(activeContexts, {
      search, poMatches: poSearch.matches, builderId: builderFilter, community: communityFilter,
    }),
    [activeContexts, search, poSearch.matches, builderFilter, communityFilter],
  )
  const partiallyPaidCount = useMemo(
    () => countPartiallyPaidPackages(scopedContexts),
    [scopedContexts],
  )
  const statusSummary = useMemo(
    () => summarizePackageCatalogStatuses(scopedContexts),
    [scopedContexts],
  )
  const tabCount = (value) => {
    if (value === 'ALL') return scopedContexts.length
    if (value === PARTIALLY_PAID_TAB) return partiallyPaidCount
    return statusSummary[value].count
  }
  const missingDocumentsPackageCount = useMemo(() => {
    if (!jobDocuments.initialized) return null

    return countPackagesMissingRequiredDocuments(
      scopedContexts.map(({ record }) => record.jobId),
      jobDocuments.documentsByJob,
      jobDocuments.requiredTypeKeysByJob,
    )
  }, [
    jobDocuments.documentsByJob,
    jobDocuments.initialized,
    jobDocuments.requiredTypeKeysByJob,
    scopedContexts,
  ])
  const filteredContexts = useMemo(
    () => sortPackageCatalogContexts(
      filterPackageCatalogContexts(scopedContexts, { status: statusTab }),
      packageSort,
    ),
    [packageSort, scopedContexts, statusTab],
  )
  const selectedContext = contexts.find(
    ({ record }) => String(record.id) === String(catalogAction?.packageId),
  )
  const clearFilters = () => {
    setSearch('')
    setBuilderFilter('ALL')
    setCommunityFilter('ALL')
    setStatusTab('ALL')
  }

  // Orders the builder changed or cancelled in Hyphen that are already on a Package.
  const hyphenChanges = useHyphenChanges('billing', { enabled: canWork(profile?.roles, DRAW_INVOICE_ROLES) })
  const location = useLocation()
  const navigate = useNavigate()
  const [suggestionsOpen, setSuggestionsOpen] = usePersistentState(
    'draw-invoice:packages:suggestions-open',
    true,
    (value) => typeof value === 'boolean',
  )
  const [missedOpen, setMissedOpen] = usePersistentState(
    'draw-invoice:packages:missed-open',
    true,
    (value) => typeof value === 'boolean',
  )
  const [kbReadyOpen, setKbReadyOpen] = usePersistentState(
    'draw-invoice:packages:kb-ready-open',
    true,
    (value) => typeof value === 'boolean',
  )
  const [retentionOpen, setRetentionOpen] = usePersistentState(
    'draw-invoice:packages:retention-open',
    true,
    (value) => typeof value === 'boolean',
  )
  const [changeOrdersOpen, setChangeOrdersOpen] = usePersistentState(
    'draw-invoice:packages:change-orders-open',
    true,
    (value) => typeof value === 'boolean',
  )
  const [listOpen, setListOpen] = usePersistentState(
    'draw-invoice:packages:list-open',
    true,
    (value) => typeof value === 'boolean',
  )
  // A link to the suggestions (from Home) always shows them.
  const linkedToSuggestions = location.hash === '#package-suggestions'
  const showSuggestions = suggestionsOpen || linkedToSuggestions
  const toggleSuggestions = () => {
    // Folding the list must also drop the link's hash, or it would stay forced open.
    if (linkedToSuggestions) navigate({ hash: '' }, { replace: true })
    setSuggestionsOpen(!showSuggestions)
  }
  const missedCutoffSuggestions = packageSuggestions.filter((suggestion) => suggestion.isMissedCutoff)
  const upcomingSuggestions = packageSuggestions.filter((suggestion) => !suggestion.isMissedCutoff)
  const packageListHint = [
    `${statusSummary.DRAFT.count} Draft`,
    `${statusSummary.AWAITING_PAYMENT.count} Awaiting payment`,
    `${statusSummary.PAID_CLOSED.count} Paid / Closed`,
  ].join(' · ')
  // "Show only this section": the others fold, so it can take the whole screen, and a second
  // click gives every section back the state it had.
  const [layoutBeforeFocus, setLayoutBeforeFocus] = useState(null)
  const sectionOpen = {
    kbReady: kbReadySuggestions.length > 0 && kbReadyOpen,
    missed: missedCutoffSuggestions.length > 0 && missedOpen,
    suggestions: showSuggestions,
    retention: retentionSuggestions.length > 0 && retentionOpen,
    changeOrders: CHANGE_ORDERS_ENABLED && changeOrdersOpen,
    list: listOpen,
  }
  const setSectionOpen = {
    kbReady: setKbReadyOpen,
    missed: setMissedOpen,
    suggestions: setSuggestionsOpen,
    retention: setRetentionOpen,
    changeOrders: setChangeOrdersOpen,
    list: setListOpen,
  }
  const isOnlyOpenSection = (key) => sectionOpen[key]
    && Object.entries(sectionOpen).every(([other, isOpen]) => other === key || !isOpen)
  const focusSection = (key) => {
    // A link to the suggestions would keep them open whatever is chosen here.
    if (linkedToSuggestions) navigate({ hash: '' }, { replace: true })
    if (isOnlyOpenSection(key)) {
      const previous = layoutBeforeFocus ?? { kbReady: true, missed: true, suggestions: true, retention: true, changeOrders: true, list: true }
      for (const [section, setOpen] of Object.entries(setSectionOpen)) setOpen(previous[section])
      setLayoutBeforeFocus(null)
      return
    }
    // Moving the focus from one section to another keeps the layout from before the first one.
    const alreadyFocused = Object.keys(sectionOpen).some(isOnlyOpenSection)
    if (!alreadyFocused || layoutBeforeFocus == null) {
      setLayoutBeforeFocus({ ...sectionOpen, kbReady: kbReadyOpen, missed: missedOpen, retention: retentionOpen, changeOrders: changeOrdersOpen })
    }
    for (const [section, setOpen] of Object.entries(setSectionOpen)) setOpen(section === key)
  }
  const filtersActive = search !== '' || builderFilter !== 'ALL'
    || communityFilter !== 'ALL' || statusTab !== 'ALL'

  return (
    <Box sx={{ minHeight: '100%', bgcolor: 'background.default' }}>
      <Box
        sx={{
          px: { xs: 2, md: 3 },
          pt: 1.5,
          bgcolor: 'background.paper',
          borderBottom: 1,
          borderColor: 'divider',
        }}
      >
        <Stack
          direction="row"
          sx={{ alignItems: 'center', flexWrap: 'wrap', columnGap: 3, rowGap: 0.5 }}
        >
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="h6" component="h1" sx={{ fontWeight: 800, letterSpacing: '-0.01em', lineHeight: 1.2 }}>
              Draw & Invoice
            </Typography>
            <Typography variant="caption" color="textSecondary" sx={{ display: { xs: 'none', sm: 'block' } }}>
              {catalogTab === 'packages'
                ? 'Review active Packages by status and manage their billing workflow.'
                : catalogTab === 'documents'
                  ? 'Keep each Job’s releases, purchase orders, and payment schedules together.'
                  : 'See what is owed on QuickBooks invoices and how long it has been past due.'}
            </Typography>
          </Box>
          {catalogTab === 'packages' && (
            <Stack
              direction="row"
              spacing={1}
              sx={{ ml: 'auto', alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}
            >
              <QuickbooksModeSwitch
                activeEnvironment={quickbooks.activeEnvironment}
                connections={quickbooks.connections}
                canSwitch={quickbooks.canSwitch}
                canConnect={quickbooks.canConnect}
                switching={quickbooks.switching}
                loading={quickbooks.loading}
                onSwitch={quickbooks.switchMode}
              />
              <QuickbooksConnectButton
                compact
                connection={quickbooks.connection}
                loading={quickbooks.loading}
                canConnect={quickbooks.canConnect}
                lastInvoiceAt={quickbooks.lastInvoiceAt}
                onConnect={quickbooks.connect}
              />
              {quickbooks.canManageCustomers && (
                <Tooltip title="QuickBooks connections">
                  <IconButton
                    aria-label="QuickBooks connections"
                    onClick={() => setConnectionsDialogOpen(true)}
                    sx={{ border: 1, borderColor: 'divider', borderRadius: 2 }}
                  >
                    <LinkRoundedIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              )}
              {quickbooks.connection?.status === 'CONNECTED' && quickbooks.canManageCustomers && (
                <Tooltip title="QuickBooks customers">
                  <IconButton
                    aria-label="QuickBooks customers"
                    onClick={() => setCustomersDialogOpen(true)}
                    sx={{ border: 1, borderColor: 'divider', borderRadius: 2 }}
                  >
                    <PeopleAltRoundedIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              )}
              <Button
                variant="contained"
                startIcon={<AddRoundedIcon />}
                onClick={onCreate}
                disabled={!canManage || createDisabled}
                disableElevation
              >
                New Package
              </Button>
            </Stack>
          )}
        </Stack>

        <Tabs
          value={catalogTab}
          onChange={(_event, value) => setCatalogTab(value)}
          aria-label="Draw and Invoice sections"
          sx={{ mt: 0.5, minHeight: 40, '& .MuiTab-root': { minHeight: 40, py: 0 } }}
        >
          <Tab
            value="packages"
            icon={<ReceiptLongRoundedIcon />}
            iconPosition="start"
            label="Packages"
          />
          <Tab
            value="documents"
            icon={<FolderOpenRoundedIcon />}
            iconPosition="start"
            label="Documents"
          />
          {canSeeReceivables && (
            <Tab
              value="ar"
              icon={<AccountBalanceWalletRoundedIcon />}
              iconPosition="start"
              label="A/R"
            />
          )}
          {CHANGE_ORDERS_ENABLED && (
            <Tab
              value="co"
              icon={<PostAddRoundedIcon />}
              iconPosition="start"
              label="Change Orders"
            />
          )}
        </Tabs>
      </Box>

      {catalogTab === 'documents' ? (
        <JobDocumentsCatalog jobs={jobs} documentState={jobDocuments} />
      ) : catalogTab === 'ar' ? (
        <ReceivablesCatalog jobs={jobs} />
      ) : catalogTab === 'co' ? (
        <BillableChangeOrdersCatalog onOpenDocuments={() => setCatalogTab('documents')} />
      ) : (
        <Stack spacing={1.5} sx={{ p: { xs: 2, md: 3 } }}>
          <HyphenChanges area="billing" {...hyphenChanges} />
          {error && (
            <Alert
              severity="error"
              action={<Button color="inherit" onClick={onRetry}>Retry</Button>}
            >
              {error}
            </Alert>
          )}
          {quickbooks.error && (
            <Alert severity="error" onClose={quickbooks.dismissError}>
              {quickbooks.error}
            </Alert>
          )}
          {quickbooks.notice && (
            <Alert severity="success" onClose={quickbooks.dismissNotice}>
              {quickbooks.notice}
            </Alert>
          )}
          <KbReadyPanel
            suggestions={kbReadySuggestions}
            waiting={kbReady.waiting}
            error={kbReady.error}
            disabled={!canManage || createDisabled}
            open={kbReadyOpen}
            onToggle={() => setKbReadyOpen((current) => !current)}
            focused={isOnlyOpenSection('kbReady')}
            onFocus={() => focusSection('kbReady')}
            onReview={onReviewSuggestion}
          />
          <MissedCutoffsPanel
            suggestions={missedCutoffSuggestions}
            disabled={!canManage || createDisabled}
            open={missedOpen}
            onToggle={() => setMissedOpen((current) => !current)}
            focused={isOnlyOpenSection('missed')}
            onFocus={() => focusSection('missed')}
            onReview={onReviewSuggestion}
          />
          <PackageSuggestionsPanel
            suggestions={upcomingSuggestions}
            loading={productionActivitiesLoading}
            error={productionActivitiesError}
            disabled={!canManage || createDisabled}
            open={showSuggestions}
            onToggle={toggleSuggestions}
            focused={isOnlyOpenSection('suggestions')}
            onFocus={() => focusSection('suggestions')}
            onReview={onReviewSuggestion}
          />
          <RetentionSuggestionsPanel
            suggestions={retentionSuggestions}
            disabled={!canManage || createDisabled}
            open={retentionOpen}
            onToggle={() => setRetentionOpen((current) => !current)}
            focused={isOnlyOpenSection('retention')}
            onFocus={() => focusSection('retention')}
            onReview={onReviewRetention}
          />
          {CHANGE_ORDERS_ENABLED && (
            <ChangeOrderSuggestionsPanel
              suggestions={changeOrderSuggestions.suggestions}
              waiting={changeOrderSuggestions.waiting}
              loading={changeOrderData.loading}
              error={changeOrderData.error}
              onRetry={changeOrderData.reload}
              onChanged={changeOrderData.refresh}
              readiness={changeOrderData.readiness}
              onOpenDocuments={() => setCatalogTab('documents')}
              canGenerate={canWork(profile?.roles, DRAW_INVOICE_ROLES)}
              open={changeOrdersOpen}
              onToggle={() => setChangeOrdersOpen((current) => !current)}
              focused={isOnlyOpenSection('changeOrders')}
              onFocus={() => focusSection('changeOrders')}
            />
          )}
          <CatalogSection
            id="package-list"
            icon={<ReceiptLongRoundedIcon />}
            iconSx={{ bgcolor: 'action.selected', color: 'text.primary' }}
            title="Packages"
            count={scopedContexts.length}
            countColor="default"
            hint={packageListHint}
            open={listOpen}
            onToggle={() => setListOpen((current) => !current)}
            focused={isOnlyOpenSection('list')}
            onFocus={() => focusSection('list')}
          >
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                gap: 1.5,
                p: 1.5,
              }}
            >
              {packageSummaryCards.map(({ status, icon, color }) => (
                <PackageSummaryCard
                  key={status}
                  status={status}
                  icon={icon}
                  color={color}
                  count={statusSummary[status].count}
                  total={statusSummary[status].total}
                  owed={statusSummary[status].owed}
                  selected={statusTab === status}
                  onSelect={() => setStatusTab(statusTab === status ? 'ALL' : status)}
                />
              ))}
              <MissingDocumentsSummaryCard
                count={missingDocumentsPackageCount ?? 0}
                loading={jobDocuments.loading && !jobDocuments.initialized}
                unavailable={!jobDocuments.loading && missingDocumentsPackageCount == null}
              />
            </Box>

            <Box sx={{ borderTop: 1, borderBottom: 1, borderColor: 'divider' }}>
              <Stack
                direction={{ xs: 'column', lg: 'row' }}
                sx={{ alignItems: { lg: 'center' } }}
              >
                <Tabs
                  value={statusTab}
                  onChange={(_, value) => setStatusTab(value)}
                  variant="scrollable"
                  scrollButtons="auto"
                  aria-label="Filter Packages by status"
                  sx={{
                    flexShrink: 0,
                    minHeight: 44,
                    px: 1,
                    maxWidth: '100%',
                    borderBottom: { xs: 1, lg: 0 },
                    borderColor: 'divider',
                    '& .MuiTab-root': { minHeight: 44, py: 0 },
                  }}
                >
                  {PACKAGE_CATALOG_TABS.map(({ value, label }) => (
                    <Tab
                      key={value}
                      value={value}
                      label={`${label} (${tabCount(value)})`}
                    />
                  ))}
                </Tabs>
                <Stack
                  direction={{ xs: 'column', md: 'row' }}
                  spacing={1}
                  sx={{ flex: 1, minWidth: 0, p: 1, alignItems: { md: 'center' } }}
                >
                  <TextField
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="PO, Package, Invoice, Job or Phase"
                    error={Boolean(poSearch.error)}
                    helperText={poSearch.error}
                    size="small"
                    aria-label="Search Packages"
                    sx={{ flex: 2, minWidth: { md: 200 } }}
                    slotProps={{
                      input: {
                        startAdornment: (
                          <InputAdornment position="start">
                            <SearchRoundedIcon color="action" />
                          </InputAdornment>
                        ),
                        endAdornment: poSearch.loading ? (
                          <InputAdornment position="end">
                            <CircularProgress size={16} aria-label="Searching the Purchase Orders" />
                          </InputAdornment>
                        ) : null,
                      },
                    }}
                  />
                  <TextField
                    select
                    size="small"
                    label="Builder"
                    value={builderFilter}
                    onChange={(event) => {
                      setBuilderFilter(event.target.value)
                      setCommunityFilter('ALL')
                    }}
                    sx={{ flex: 1, minWidth: { md: 150 } }}
                  >
                    <MenuItem value="ALL">All builders</MenuItem>
                    {builderOptions.map(({ id, name }) => (
                      <MenuItem key={id} value={id}>{name}</MenuItem>
                    ))}
                  </TextField>
                  <TextField
                    select
                    size="small"
                    label="Community"
                    value={communityFilter}
                    onChange={(event) => setCommunityFilter(event.target.value)}
                    sx={{ flex: 1, minWidth: { md: 150 } }}
                  >
                    <MenuItem value="ALL">All communities</MenuItem>
                    {communityOptions.map((community) => (
                      <MenuItem key={community} value={community}>{community}</MenuItem>
                    ))}
                  </TextField>
                  <Button
                    color="inherit"
                    onClick={clearFilters}
                    disabled={!filtersActive}
                    sx={{ flexShrink: 0 }}
                  >
                    Clear filters
                  </Button>
                  <Tooltip title="The cards follow the current filters. Missing Documents counts each Package whose Job still has pending requirements.">
                    <IconButton
                      size="small"
                      aria-label="About the summary cards"
                      sx={{ display: { xs: 'none', md: 'inline-flex' }, flexShrink: 0 }}
                    >
                      <InfoOutlinedIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </Stack>
              </Stack>
            </Box>

            <PackageTable
              embedded
              filteredContexts={filteredContexts}
              activeContexts={activeContexts}
              poMatches={poSearch.matches}
              documentState={jobDocuments}
              canManage={canManage}
              sort={packageSort}
              onSort={(column) => setPackageSort((current) => nextPackageSort(current, column))}
              onOpen={onOpen}
              onAction={(action, selected) => setCatalogAction({
                action,
                packageId: selected.record.id,
              })}
              onClearFilters={clearFilters}
            />
          </CatalogSection>
        </Stack>
      )}

      {catalogAction?.action === 'edit' && selectedContext && (
        <EditDrawPackageDialog
          record={selectedContext.record}
          job={selectedContext.job}
          phase={selectedContext.phase}
          phases={selectedContext.phases}
          schedule={selectedContext.schedule}
          packages={packages}
          productionActivities={productionActivities}
          onClose={() => setCatalogAction(null)}
          onSave={onEdit}
        />
      )}
      {catalogAction?.action === 'transfer' && selectedContext && (
        <TransferDrawPackageCellsDialog
          target={selectedContext.record}
          packages={packages}
          onClose={() => setCatalogAction(null)}
          onTransfer={onTransfer}
        />
      )}
      {catalogAction?.action === 'delete' && selectedContext && (
        <CancelDrawPackageDialog
          record={selectedContext.record}
          onClose={() => setCatalogAction(null)}
          onCancel={onDelete}
        />
      )}
      {connectionsDialogOpen && (
        <QuickbooksConnectionsDialog
          connections={quickbooks.connections}
          activeEnvironment={quickbooks.activeEnvironment}
          canConnect={quickbooks.canConnect}
          onConnect={quickbooks.connectEnvironment}
          onClose={() => setConnectionsDialogOpen(false)}
        />
      )}
      {customersDialogOpen && quickbooks.connection && (
        <QuickbooksCustomersDialog
          environment={quickbooks.connection.environment}
          onClose={() => setCustomersDialogOpen(false)}
        />
      )}
    </Box>
  )
}
