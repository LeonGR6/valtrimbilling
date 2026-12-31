import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Alert, Box, Button, Dialog, Stack, useMediaQuery } from '@mui/material'
import { useToast } from '../../../components/common/Toasts'
import PictureAsPdfOutlinedIcon from '@mui/icons-material/PictureAsPdfOutlined'

import { formatCurrency } from '../../draw-invoice/utils/drawInvoiceFormatters.js'
import { CatalogPageHeader } from '../../../components/common/CatalogPage'
import { useAuth } from '../../auth/context/useAuth.js'
import { useBuilders } from '../../builders/context/useBuilders.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { CHARGES_IN_ONE_STEP, emptyChangeOrder } from '../data/changeOrders.js'
import { eventBreakdown, formSteps } from '../utils/changeOrderSummary.js'
import ChangeOrderSummaryCard from './ChangeOrderSummaryCard.jsx'
import { useChangeOrderCoverage } from '../hooks/useChangeOrderCoverage.js'
import {
  canApproveChangeOrders,
  canEditChangeOrders,
  changeOrderProblems,
  problemsByField,
  toCreateChangeOrderRpc,
  toUpdateChangeOrderRpc,
  withSuggestedNumber,
} from '../services/changeOrderRecord.js'
import { createChangeOrder, updateChangeOrder } from '../services/changeOrderRepository.js'
import { shouldOfferSchedulingEmail } from '../services/changeOrderEmailRecord.js'
import { useLotCalendarEvents, useNextChangeOrderNumber } from '../hooks/useChangeOrderData.js'
import { useFormPoDocuments } from '../hooks/useChangeOrderPoDocuments.js'
import { useScrollBoxHeight } from '../hooks/useScrollBoxHeight.js'
import { usePersistentState } from '../../../hooks/usePersistentState.js'
import { poFileSignedUrl } from '../services/changeOrderPoFileRepository.js'
import ChangeOrderPoViewer from './ChangeOrderPoViewer.jsx'
import {
  OWN_EVENT,
  evaluateLots,
  evaluatePlaces,
  groupLotsByRecord,
  linkedEvents,
  linkedPlaces,
  lotEventChooser,
  needsCalendar,
  planEventOf,
  setLotEvents,
  summarizeEvaluations,
} from '../utils/calendarEvents.js'
import ChangeOrderBasicsCard from './ChangeOrderBasicsCard.jsx'
import ChangeOrderPoPrefill from './ChangeOrderPoPrefill.jsx'
import ChangeOrderPlanScopeNotice from './ChangeOrderPlanScopeNotice.jsx'
import ChangeOrderCoverageCard from './ChangeOrderCoverageCard.jsx'
import ChangeOrderEventCard from './ChangeOrderEventCard.jsx'
import ChangeOrderLinesCard from './ChangeOrderLinesCard.jsx'
import ChangeOrderFormSection from './ChangeOrderFormSection.jsx'
import ChangeOrderSaveBar from './ChangeOrderSaveBar.jsx'
import SchedulingEmailDialog from './SchedulingEmailDialog.jsx'
import ChangeOrderStatusChip from './ChangeOrderStatusChip.jsx'
import RecentChangeOrdersCard from './RecentChangeOrdersCard.jsx'

// Whether the builder's PO is shown beside the form: as the person left it, or by itself on a very wide screen.
// The page of an Extra / CO keeps the same choice.
const VIEWER_CHOICES = ['auto', 'open', 'closed']

// The button saves the Extra / CO with the status chosen in the first card.
const SAVE_LABELS = {
  DRAFT: 'Save Draft',
  PENDING: 'Submit for Approval',
  APPROVED: 'Save as Approved',
}

/**
 * The form of an Extra / CO, to create one (`mode` 'create') or to change a Draft or Pending one
 * (`mode` 'edit', with the Extra / CO it opens with in `initialValues`). Editing saves the same
 * fields; its status is moved from the Extra / CO page, not here.
 */
export default function ChangeOrderForm({
  mode = 'create',
  changeOrderId = null,
  number = '',
  initialValues = emptyChangeOrder,
}) {
  const toast = useToast()
  const navigate = useNavigate()
  // A Draft just created from the builder's PO opens here with what to look at: { fileName, notes }.
  const fromPo = useLocation().state?.fromPo ?? null
  const [fromPoShown, setFromPoShown] = useState(true)
  const { profile } = useAuth()
  const editing = mode === 'edit'
  const canEdit = canEditChangeOrders(profile?.roles)
  const canApprove = canApproveChangeOrders(profile?.roles)
  const detailPath = `/change-orders/${changeOrderId}`

  const [values, setValues] = useState(initialValues)
  // The Internal # box of a new one starts with the number it will get; once touched, it is theirs.
  const suggestedNumber = useNextChangeOrderNumber(canEdit && !editing)
  const [numberEdited, setNumberEdited] = useState(false)
  const shownValues = useMemo(
    () => (editing ? values : withSuggestedNumber(values, suggestedNumber, numberEdited)),
    [editing, values, suggestedNumber, numberEdited],
  )
  const { job, rows, summary: coverage, lines, places, amounts } = useChangeOrderCoverage(values)
  const { builders } = useBuilders()
  const { jobs } = useJobs()
  // Opened from a PDF of the Documents tab: /change-orders/new?job=12&poFile=<id>&poOrder=<id>.
  const [searchParams] = useSearchParams()
  const startJobId = editing ? '' : (searchParams.get('job') ?? '')
  const startFileId = editing ? '' : (searchParams.get('poFile') ?? '')
  const startOrderId = editing ? '' : (searchParams.get('poOrder') ?? '')
  const builderName = builders.find((builder) => String(builder.id) === String(values.builderId))?.name ?? ''

  // The builder's PO beside the form, to compare what was filled with what it prints: the order the form was
  // filled from, and the orders of the Job with its PO / CO #. On a wide screen it is a pane that stays in sight;
  // on a narrow one it covers the page while it is open.
  const [poOrderId, setPoOrderId] = useState(startOrderId)
  const handleOrderApplied = useCallback((order) => setPoOrderId(String(order.id)), [])
  const { documents: poDocuments } = useFormPoDocuments(job?.id ?? '', values.poCoNumber, poOrderId)
  const wide = useMediaQuery((theme) => theme.breakpoints.up('lg'))
  const roomy = useMediaQuery((theme) => theme.breakpoints.up('xl'))
  const [viewerChoice, setViewerChoice] = usePersistentState(
    'change-orders:po-viewer',
    'auto',
    (value) => VIEWER_CHOICES.includes(value),
  )
  const [activeDocument, setActiveDocument] = useState(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [openingId, setOpeningId] = useState(null)
  const paneOpen = wide && poDocuments.length > 0
    && (viewerChoice === 'open' || (viewerChoice === 'auto' && roomy))
  const viewerOpen = wide ? paneOpen : sheetOpen && poDocuments.length > 0
  const pageRef = useRef(null)
  const scrollBoxHeight = useScrollBoxHeight(pageRef, paneOpen)
  const showViewer = () => (wide ? setViewerChoice('open') : setSheetOpen(true))
  const hideViewer = () => (wide ? setViewerChoice('closed') : setSheetOpen(false))
  const openPdfTab = async (file) => {
    // The tab is opened before the wait, so the browser does not block it as a pop-up.
    const preview = window.open('', '_blank')
    if (preview) preview.opener = null
    setOpeningId(file.id)
    try {
      const url = await poFileSignedUrl(file)
      if (preview) preview.location.href = url
      else window.location.assign(url)
    } catch {
      preview?.close()
    } finally {
      setOpeningId(null)
    }
  }
  const viewer = viewerOpen ? (
    <ChangeOrderPoViewer
      documents={poDocuments}
      activeKey={activeDocument}
      onSelect={setActiveDocument}
      onOpenTab={openPdfTab}
      openingId={openingId}
      onClose={hideViewer}
    />
  ) : null
  const byPlan = values.coverageMode === 'plans'

  // The Calendar event each Lot is charged with: its own, its Plan's, or the one for every Lot. The
  // Calendar is only read once some Lot chooses EXT, DM or HW, and the database decides which lots can be
  // tied; what is shown and what is sent come from the same read.
  const eventOf = useMemo(
    () => lotEventChooser(values),
    [values],
  )
  const choosingEvent = needsCalendar(rows, eventOf)
  // Read as soon as there are Lots: each Phase / Building shows when its EXT, DM and HW are. Lines without a
  // Lot are not on the Calendar, so they do not need it.
  const { events, loading: eventsLoading, error: eventsError } = useLotCalendarEvents(
    job && rows.length > 0 ? job.id : '',
  )
  const evaluations = useMemo(
    () => evaluateLots(rows, { eventOf, events, savedLinks: values.savedLinks }),
    [rows, eventOf, events, values.savedLinks],
  )
  const eventSummary = useMemo(() => summarizeEvaluations(evaluations), [evaluations])
  const links = useMemo(() => linkedEvents(evaluations), [evaluations])
  // A line without a Lot keeps EXT, DM or HW (which event of the Lot it names it goes with), or has its own.
  const placeEvaluations = useMemo(() => evaluatePlaces(places), [places])
  const placeLinks = useMemo(() => linkedPlaces(placeEvaluations), [placeEvaluations])
  // The Plans chosen with Specific Plan Types, with the event each follows.
  const eventPlans = useMemo(() => {
    if (!byPlan) return []
    return (job?.sequenceSheet?.plans ?? [])
      .filter((plan) => values.planIds.has(String(plan.id)))
      .map((plan) => ({
        id: String(plan.id),
        code: plan.code,
        name: plan.name ?? '',
        lots: rows.filter((row) => row.planId === String(plan.id)).length,
        event: planEventOf(values.planRules, String(plan.id), values.chargeEvent),
      }))
  }, [byPlan, job, values.planIds, values.planRules, values.chargeEvent, rows])
  // Saving without knowing what the Calendar says would let go of ties, so it waits for the Calendar.
  const calendarProblem = !(choosingEvent && job && rows.length > 0) ? ''
    : eventsLoading ? 'The Calendar events are still loading. Wait a moment, or set the Lots to Own CO event.'
      : eventsError ? 'The Calendar events could not be read. Reload the page, or set the Lots to Own CO event.'
        : ''

  // Nothing is marked until the person tries to save; after that, it follows what they fix.
  const [attempted, setAttempted] = useState(false)
  // Each failed save brings the list of what to fix into view: the bar is the only thing always on screen.
  const [failedSaves, setFailedSaves] = useState(0)
  const problemsRef = useRef(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  // Once saved with lots charged with a Calendar event, the person is asked about telling Scheduling
  // before leaving: { id, path } of the Extra / CO and the page to go to afterwards.
  const [emailOffer, setEmailOffer] = useState(null)

  // What is still missing, always: the steps and the bar follow it; the messages wait for a save.
  const allProblems = useMemo(() => {
    const found = changeOrderProblems(values, { lines, places })
    return calendarProblem ? [...found, { field: 'chargeEvent', message: calendarProblem }] : found
  }, [values, lines, places, calendarProblem])
  const problems = useMemo(() => (attempted ? allProblems : []), [attempted, allProblems])
  const fieldErrors = useMemo(() => problemsByField(problems), [problems])

  const problemFields = new Set(allProblems.map((problem) => problem.field))
  const hasLines = lines.length + places.length > 0
  const requestDone = !['builderId', 'jobId', 'requestedBy', 'internalNumber', 'poCoNumber', 'neededByDate']
    .some((field) => problemFields.has(field))
  const whereDone = Boolean(job) && hasLines
  const eventDone = whereDone && !calendarProblem
  const chargedDone = whereDone && !problemFields.has('lines')
  const steps = formSteps({ requestDone, whereDone, eventDone, chargedDone, attempted, oneStep: CHARGES_IN_ONE_STEP })
  const breakdown = useMemo(() => eventBreakdown(evaluations, placeEvaluations), [evaluations, placeEvaluations])

  useEffect(() => {
    if (failedSaves === 0) return
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    problemsRef.current?.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' })
  }, [failedSaves])

  const handleChange = (changes) => {
    setSaveError('')
    if ('internalNumber' in changes) setNumberEdited(true)
    setValues((current) => ({ ...current, ...changes }))
  }

  // The Job the Documents tab opened the form with is chosen once, as soon as the Jobs are loaded.
  const startJob = startJobId ? jobs.find((item) => String(item.id) === startJobId) : null
  const [startJobUsed, setStartJobUsed] = useState(false)
  if (startJob && !startJobUsed) {
    setStartJobUsed(true)
    if (!values.jobId) {
      setValues({ ...values, jobId: startJob.id, builderId: startJob.builderId, community: startJob.community })
    }
  }

  // A Plan: its Lots follow it, so the ones that had their own event let it go.
  const choosePlanEvent = (planId, event) => {
    const eventByLot = { ...values.eventByLot }
    for (const row of rows) if (row.planId === planId) delete eventByLot[row.lotId]
    handleChange({
      eventByLot,
      planRules: {
        ...values.planRules,
        [planId]: { scope: '', amount: '', ...values.planRules?.[planId], event },
      },
    })
  }
  // Some Lots: what they would follow anyway is not kept as their own.
  const chooseLotEvents = (lotIds, event) => {
    const followed = lotEventChooser({ ...values, eventByLot: {} })
    const rowOf = new Map(rows.map((row) => [row.lotId, row]))
    handleChange({
      eventByLot: setLotEvents(values.eventByLot ?? {}, lotIds, event, (lotId) => followed(rowOf.get(lotId) ?? { lotId })),
    })
  }

  // A Phase / Building whose EXT, DM and HW all passed has nothing to be charged with: its Lots go to
  // Own CO event once, when it shows up; the person can still change them after. A tie already saved stays.
  const [autoOwnRecords, setAutoOwnRecords] = useState(() => new Set())
  if (!eventsLoading && !eventsError && events.length > 0) {
    const passed = groupLotsByRecord(evaluations, events)
      .filter((group) => group.allPassed && !autoOwnRecords.has(group.key))
    if (passed.length > 0) {
      setAutoOwnRecords(new Set([...autoOwnRecords, ...passed.map((group) => group.key)]))
      const lotIds = passed.flatMap((group) => group.items
        .filter((item) => item.event !== OWN_EVENT && !item.kept)
        .map((item) => item.row.lotId))
      if (lotIds.length > 0) chooseLotEvents(lotIds, OWN_EVENT)
    }
  }

  const handleSave = async () => {
    setAttempted(true)
    if (allProblems.length > 0) {
      setFailedSaves((count) => count + 1)
      return
    }

    setSaving(true)
    setSaveError('')
    try {
      let savedId = changeOrderId
      if (editing) {
        await updateChangeOrder(toUpdateChangeOrderRpc(changeOrderId, values, { lines, places, links, placeLinks }))
      } else {
        savedId = await createChangeOrder(
          toCreateChangeOrderRpc(values, { lines, places, links, placeLinks, status: values.status }),
        )
      }

      toast(editing ? 'Extra / CO saved.' : 'Extra / CO created.')
      const path = `/change-orders/${savedId}`
      // Created already approved: its page asks what follows an approval (the email to the Job Coordinator
      // and Scheduling, the events of its own), which takes the place of the question below.
      if (!editing && values.status === 'APPROVED') {
        navigate(path, { state: { approved: true } })
        return
      }
      // Lines without a Lot are not on the Calendar: only the Lots tied to an event are worth telling Scheduling.
      const offer = shouldOfferSchedulingEmail({
        status: values.status,
        links,
        savedLinks: editing ? values.savedLinks : {},
      })
      // The bar stays busy while the question is open: the Extra / CO is already saved.
      if (offer) setEmailOffer({ id: savedId, path })
      else navigate(path)
    } catch (error) {
      setSaveError(error.message)
      setSaving(false)
    }
  }

  const saveLabel = editing ? 'Save changes' : (SAVE_LABELS[values.status] ?? 'Save')
  const noPermission = editing
    ? 'Your role can look at Extras / Change Orders but not change them.'
    : 'Your role can look at Extras / Change Orders but not create them.'

  return (
    <Box
      ref={pageRef}
      sx={{
        minHeight: '100%',
        bgcolor: 'background.default',
        ...(paneOpen && {
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1fr) clamp(420px, 42%, 900px)',
          alignItems: 'start',
        }),
      }}
    >
    <Box
      sx={{
        minHeight: '100%',
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        bgcolor: 'background.default',
      }}
    >
      <CatalogPageHeader
        breadcrumbs={editing
          ? [
            { label: 'Extra / Change Orders', to: '/change-orders' },
            { label: number, to: detailPath },
            { label: 'Edit' },
          ]
          : [
            { label: 'Extra / Change Orders', to: '/change-orders' },
            { label: 'New' },
          ]}
        title={editing ? `Edit ${number}` : 'New Extra / Change Order'}
        titleAdornment={<ChangeOrderStatusChip status={values.status} />}
        subtitle={editing ? undefined : 'Extra work a builder asks for, priced lot by lot.'}
        actions={poDocuments.length > 0 && (
          <Button
            variant={viewerOpen ? 'contained' : 'outlined'}
            disableElevation
            startIcon={<PictureAsPdfOutlinedIcon />}
            onClick={() => (viewerOpen ? hideViewer() : showViewer())}
            aria-pressed={viewerOpen}
          >
            {viewerOpen ? 'Hide PO' : 'View PO'}
          </Button>
        )}
      />

      <Box
        sx={{
          flex: 1,
          p: { xs: 2.5, md: 4 },
          display: 'grid',
          gap: 3,
          alignItems: 'start',
          // Next to the PO there is no room for the summary beside the form: it goes under it.
          gridTemplateColumns: editing || paneOpen
            ? 'minmax(0, 1fr)'
            : { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1fr) 300px' },
        }}
      >
        <Stack spacing={3} sx={{ minWidth: 0 }}>
          {!canEdit && (
            <Alert severity="info">{noPermission}</Alert>
          )}
          {editing && fromPo && fromPoShown && (
            <Alert severity="success" onClose={() => setFromPoShown(false)}>
              This Draft was filled from {fromPo.fileName || "the builder's PO"} and saved. Review it, choose the
              Calendar event of its lines and save your changes; the PDF is in Documents.
              {fromPo.notes?.length > 0 && (
                <Box component="ul" aria-label="To look at" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
                  {fromPo.notes.map((note) => <li key={note}>{note}</li>)}
                </Box>
              )}
            </Alert>
          )}
          {saveError && <Alert severity="error">{saveError}</Alert>}
          {problems.length > 0 && (
            <Alert severity="error" aria-label="What to fix" ref={problemsRef} sx={{ scrollMarginTop: 16 }}>
              Fix this before saving:
              <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
                {problems.map((problem) => (
                  <li key={`${problem.field}-${problem.message}`}>{problem.message}</li>
                ))}
              </Box>
            </Alert>
          )}

          <ChangeOrderFormSection
            id="co-step-request"
            step={1}
            title="Request"
            detail={builderName && job ? `#${job.code}` : undefined}
            hint="The Job and who asked for it, or fill it from the builder's PO."
            done={requestDone}
            attention={attempted && !requestDone}
          >
            <ChangeOrderBasicsCard
              values={shownValues}
              onChange={handleChange}
              errors={fieldErrors}
              canApprove={canApprove}
              numberPlaceholder={suggestedNumber}
              statusLocked={editing}
            />
            {!editing && canEdit && (
              <Box sx={{ mt: 2.5 }}>
                <ChangeOrderPoPrefill
                  key={job?.id ?? 'no-job'}
                  job={job}
                  onApply={handleChange}
                  onOrderApplied={handleOrderApplied}
                  startFileId={startFileId}
                  startOrderId={startOrderId}
                />
              </Box>
            )}
          </ChangeOrderFormSection>

          <ChangeOrderFormSection
            id="co-step-where"
            step={2}
            title="Where the work is"
            detail={coverage.lots > 0 ? `${coverage.lots} ${coverage.lots === 1 ? 'lot' : 'lots'}` : undefined}
            hint="The lots of the Job it reaches."
            done={whereDone}
            attention={attempted && !whereDone}
          >
            <ChangeOrderCoverageCard values={values} onChange={handleChange} />
            <ChangeOrderPlanScopeNotice
              values={values}
              job={job}
              lines={lines}
              places={places}
              changeOrderId={editing ? changeOrderId : null}
              onChange={handleChange}
            />
          </ChangeOrderFormSection>

          {CHARGES_IN_ONE_STEP ? (
            <ChangeOrderFormSection
              id="co-step-charged"
              step={3}
              title="Event and charge"
              detail={amounts.total === null ? undefined : formatCurrency(amounts.total)}
              hint="For each Lot and each other line: the Calendar event it goes with, its Scope of Work and its Amount."
              done={eventDone && chargedDone}
              attention={attempted && (!chargedDone || Boolean(calendarProblem))}
            >
              <ChangeOrderLinesCard
                values={values}
                onChange={handleChange}
                showPastLots={!editing}
                calendar={{
                  plans: eventPlans,
                  evaluations,
                  events,
                  summary: eventSummary,
                  loading: eventsLoading,
                  error: eventsError,
                  onPlan: choosePlanEvent,
                  onLots: chooseLotEvents,
                  placeEvaluations,
                }}
              />
            </ChangeOrderFormSection>
          ) : (
            <>
            <ChangeOrderFormSection
              id="co-step-event"
              step={3}
              title="Calendar event"
              hint="For every Lot, by Plan or Lot by Lot: an event already on the Calendar, or one of its own."
              done={eventDone}
              attention={attempted && Boolean(calendarProblem)}
            >
              <ChangeOrderEventCard
                plans={eventPlans}
                evaluations={evaluations}
                events={events}
                summary={eventSummary}
                hasJob={Boolean(job)}
                loading={eventsLoading}
                error={eventsError}
                onPlan={choosePlanEvent}
                onLots={chooseLotEvents}
              />
            </ChangeOrderFormSection>

            <ChangeOrderFormSection
              id="co-step-charged"
              step={4}
              title="What is charged"
              detail={amounts.total === null ? undefined : formatCurrency(amounts.total)}
              hint="The Scope of Work and the Amount of each line."
              done={chargedDone}
              attention={attempted && !chargedDone}
            >
              <ChangeOrderLinesCard values={values} onChange={handleChange} showPastLots={!editing} />
            </ChangeOrderFormSection>
            </>
          )}
        </Stack>

        {!editing && (
          <Stack spacing={3} sx={{ position: { lg: paneOpen ? 'static' : 'sticky' }, top: { lg: 24 }, minWidth: 0 }}>
            <ChangeOrderSummaryCard
              builderName={builderName}
              job={job}
              coverageMode={values.coverageMode}
              coverage={coverage}
              plans={byPlan ? eventPlans : []}
              breakdown={breakdown}
              amounts={amounts}
              steps={steps}
            />
            <RecentChangeOrdersCard />
          </Stack>
        )}
      </Box>

      <ChangeOrderSaveBar
        amounts={amounts}
        problemCount={allProblems.length}
        attempted={attempted}
        saving={saving}
        canEdit={canEdit}
        noPermission={noPermission}
        saveLabel={saveLabel}
        onSave={handleSave}
        onCancel={() => navigate(editing ? detailPath : '/change-orders')}
      />

      {emailOffer && (
        <SchedulingEmailDialog
          changeOrderId={emailOffer.id}
          onClose={() => navigate(emailOffer.path)}
          onSent={(message) => { toast(message); navigate(emailOffer.path) }}
        />
      )}
    </Box>

      {paneOpen && (
        <Box
          sx={{
            position: 'sticky',
            top: 0,
            // The height of the box that scrolls the page; until it is measured, the window less its frame.
            height: scrollBoxHeight ?? 'calc(100dvh - 18px)',
            borderLeft: 1,
            borderColor: 'divider',
            minWidth: 0,
          }}
        >
          {viewer}
        </Box>
      )}
      <Dialog fullScreen open={!wide && viewerOpen} onClose={hideViewer} aria-label="Builder's PO">
        {!wide && viewer}
      </Dialog>
    </Box>
  )
}
