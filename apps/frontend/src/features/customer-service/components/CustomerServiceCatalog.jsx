import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useBeforeUnload, useBlocker, useLocation, useNavigate } from 'react-router-dom'
import {
  Alert,
  Badge,
  Box,
  Button,
  CircularProgress,
  Divider,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  FormControl,
  IconButton,
  InputAdornment,
  MenuItem,
  Popover,
  Select,
  Snackbar,
  Stack,
  Tab,
  Tabs,
  TextField,
  Typography,
} from '@mui/material'
import CalendarMonthRoundedIcon from '@mui/icons-material/CalendarMonthRounded'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import EventNoteRoundedIcon from '@mui/icons-material/EventNoteRounded'
import FilterListRoundedIcon from '@mui/icons-material/FilterListRounded'
import HistoryRoundedIcon from '@mui/icons-material/HistoryRounded'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import ViewListRoundedIcon from '@mui/icons-material/ViewListRounded'
import ResponsiveCreateButton from '../../../components/common/ResponsiveCreateButton'
import { CUSTOMER_SERVICE_ROLES, canWork, rolesOf } from '../../auth/authorization/roleAccess.js'
import { useAuth } from '../../auth/context/useAuth.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { useBuilders } from '../../builders/context/useBuilders.js'
import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import { priorityOptions } from '../data/customerService.js'
import {
  canEditRequestInView,
  countWaitingOnValtrim,
  customerServiceViewNames,
  editUnavailableMessage,
  filterAndSortRequestInbox,
  findRequestForView,
  customerServiceViewFromPath,
  customerServiceViewPaths,
  inboxFilterOptions,
  inboxSortOptions,
  paginateRequestInbox,
  proposalWorkspacePath,
  noticeDuration,
  noticePlacement,
  requestHomeView,
  requestsForView,
  holidayListNotice,
  scheduleErrorNotice,
  waitingOnValtrimText,
} from '../utils/requestInbox.js'
import { blocksLeaving, leaveQuestion } from '../utils/leaveGuard.js'
import { reviewResetStages } from '../utils/requestReviewReset.js'
import {
  buildRequestClose, canCloseRequest, changedSinceOpened, requestClosedNotice,
} from '../utils/customerServiceVisitChanges.js'
import { isVersionConflict } from '../utils/versionConflicts.js'
import {
  createPrototypeProposalDraft, proposalSentNotice, prototypePlanningHours, registrationNotice,
} from '../utils/proposalDraft.js'
import CustomerServiceCalendar from './CustomerServiceCalendar.jsx'
import EmailInboxPanel from './EmailInboxPanel.jsx'
import ImportedEmailHistory from './ImportedEmailHistory.jsx'
import NewRequestPrototypeDialog from './NewRequestPrototypeDialog.jsx'
import ProposalWorkspace from './ProposalWorkspace.jsx'
import Pill from './Pill.jsx'
import RequestHistory from './RequestHistory.jsx'
import RequestInboxList from './RequestInboxList.jsx'
import RequestViewDialog from './RequestViewDialog.jsx'
import RequestDetailLoading from './RequestDetailLoading.jsx'
import CloseRequestDialog from './CloseRequestDialog.jsx'
import OpenedVersionAlert from './OpenedVersionAlert.jsx'
import ServiceSummaryCards from './ServiceSummaryCards.jsx'
import SourcePdfPreviewDialog from './SourcePdfPreviewDialog.jsx'
import SystemStatus from './SystemStatus.jsx'
import SentToday from './SentToday.jsx'
import TravelCheckAlert from './TravelCheckAlert.jsx'

const viewCopy = {
  REQUESTS: {
    title: 'Customer Service Requests',
    description: 'Capture, complete and review requests before preparing appointment proposals.',
  },
  PROPOSALS: {
    title: 'Proposal Workspace',
    description: 'Prepare ready requests. Follow up on sent proposals or customers requiring contact.',
  },
  CALENDAR: {
    title: 'Customer Service Calendar',
    description: 'Confirmed service visits, technician schedules and completed work.',
  },
  HISTORY: {
    title: 'Customer Service History',
    description: 'Completed requests and requests closed without a visit. Search by folio, customer, address or builder and open one to review it.',
  },
}

export default function CustomerServiceCatalog() {
  const location = useLocation()
  const navigate = useNavigate()
  const { profile, user } = useAuth()
  const activeView = customerServiceViewFromPath(location.pathname)
  const selectedWorkspaceId = new URLSearchParams(location.search).get('request')
  const currentUserName = profile?.name || profile?.email || user?.email || 'Signed-in user'
  // The Outlook inbox functions only answer these roles.
  const canReviewEmails = Boolean(profile?.id && profile.isActive && canWork(rolesOf(profile), CUSTOMER_SERVICE_ROLES))
  const {
    requests, loading, error, reloadRequests, emailAutomation, refreshEmailAutomation,
    createRequest: persistRequest, updateRequest: persistUpdate, retrySourcePdf, pendingPdfIds,
    recoverRequest: persistRecovery,
    completeRecovery,
    markRequestReady: persistApproval,
    proposalDrafts, setProposalDrafts, technicians, scheduleError, scheduleReady, closeRequest, loadRequestDetail,
    holidays, holidaysFailed,
  } = useCustomerServicePrototype()
  const { addCommunityAlias } = useJobs()
  const { addBuilderAlias } = useBuilders()
  const draftDirty = useRef(false)
  const [pendingDraftNavigation, setPendingDraftNavigation] = useState(null)
  const reportDraftDirty = useCallback((dirty) => { draftDirty.current = dirty }, [])
  // New request or Edit has something not saved: the browser's Back asks too (16 Dec 2026).
  const [formUnsaved, setFormUnsaved] = useState(false)
  const blocker = useBlocker(useCallback((locations) => (
    blocksLeaving({ draftDirty: draftDirty.current, formUnsaved, ...locations })
  ), [formUnsaved]))
  const leaving = leaveQuestion({
    blocked: blocker.state === 'blocked', formUnsaved, draftNavigationPending: Boolean(pendingDraftNavigation),
  })
  useBeforeUnload(useCallback((event) => {
    if (!draftDirty.current) return
    event.preventDefault()
    event.returnValue = ''
  }, []))
  const beforeDraftNavigation = (action) => {
    if (draftDirty.current) setPendingDraftNavigation(() => action)
    else action()
  }
  const keepDraftEditing = () => {
    setPendingDraftNavigation(null)
    if (blocker.state === 'blocked') blocker.reset()
  }
  const discardDraftChanges = () => {
    reportDraftDirty(false)
    setPendingDraftNavigation(null)
    if (blocker.state === 'blocked') blocker.proceed()
    else pendingDraftNavigation?.()
  }
  const [search, setSearch] = useState('')
  const [stageFilter, setStageFilter] = useState('all')
  const [areaFilter, setAreaFilter] = useState('all')
  const [priorityFilter, setPriorityFilter] = useState('all')
  const [sortBy, setSortBy] = useState('ACTION_REQUIRED')
  const [requestDialog, setRequestDialog] = useState(null)
  const [viewRequest, setViewRequest] = useState(null)
  const [emailRequestId, setEmailRequestId] = useState(null)
  const [pdfPreviewRequest, setPdfPreviewRequest] = useState(null)
  const [page, setPage] = useState(0)
  const [rowsPerPage, setRowsPerPage] = useState(10)
  const [filtersAnchor, setFiltersAnchor] = useState(null)
  const [notice, setNotice] = useState(null)
  // Close request (decision D2, Reschedule block): the request whose closing dialog is open.
  const [closingRequest, setClosingRequest] = useState(null)
  // "Close as duplicate" from the possible duplicate warning opens it with the reason and the
  // original already chosen (2 Dec 2026).
  const [closePreset, setClosePreset] = useState(null)
  const [importPanelRevision, setImportPanelRevision] = useState(0)
  const visibleRequest = viewRequest != null
    ? findRequestForView(requests, viewRequest.id, activeView)
    : requests.find((entry) => String(entry.id) === String(emailRequestId)) ?? null
  // A request window whose request left this tab (it changed stage, here or for someone
  // else) closes for good: it no longer hides the notices, and it does not open again on its
  // own if the request comes back (finding H-02, 14 Dec 2026).
  const strandedViewId = viewRequest != null && !visibleRequest
    && requests.some((entry) => String(entry.id) === String(viewRequest.id)) ? viewRequest.id : null
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- forgets a window nothing shows
    if (strandedViewId != null) setViewRequest(null)
  }, [strandedViewId])
  const requestWindowOpen = viewRequest != null && Boolean(visibleRequest)
  const noticePlace = noticePlacement({
    notice, openRequestId: visibleRequest?.id, windowOpen: requestWindowOpen || Boolean(requestDialog),
  })
  // Its own notice was read inside the window, so it does not show again at the bottom.
  const closeRequestWindow = () => {
    setViewRequest(null)
    setEmailRequestId(null)
    setNotice((current) => (current?.requestId == null ? current : null))
  }
  const editCandidate = findRequestForView(requests, requestDialog?.request?.id, activeView)
  // Keep the record/version opened by the user. A later provider refresh must
  // not turn stale form values into a write using the newest concurrency token.
  const editingRequest = requestDialog?.mode === 'edit' ? requestDialog.request : null
  // If the request changes while it is edited and leaves what this tab edits, the editor stays
  // open and says why it cannot save, so what was typed is not lost without asking (H-02).
  const editBlockedReason = editingRequest && !canEditRequestInView(editCandidate, activeView)
    ? editUnavailableMessage(editingRequest) : ''
  const sourceRequest = emailRequestId != null && viewRequest == null
    ? requests.find((entry) => String(entry.id) === String(pdfPreviewRequest?.id)) ?? null
    : findRequestForView(requests, pdfPreviewRequest?.id, activeView)
  // The list is light (M8, 7 Dec 2026): a request shown, edited or opened at its source is read
  // in full first. The edit form keeps the full copy it opened with.
  const editingLight = requestDialog?.mode === 'edit' && requestDialog.request?.detailLoaded === false
    ? requestDialog.request : null
  const pendingDetail = [visibleRequest, sourceRequest, editingLight]
    .find((entry) => entry?.detailLoaded === false) ?? null
  const pendingDetailId = pendingDetail?.id ?? null
  const [detailError, setDetailError] = useState(null)
  const [detailAttempt, setDetailAttempt] = useState(0)
  useEffect(() => {
    if (pendingDetailId == null) return undefined
    let active = true
    loadRequestDetail(pendingDetailId).then((full) => {
      if (!active) return
      setDetailError(null)
      setRequestDialog((dialog) => (dialog?.mode === 'edit' && dialog.request?.detailLoaded === false
        && String(dialog.request.id) === String(full.id) ? { ...dialog, request: full } : dialog))
    }).catch((failure) => {
      if (active) setDetailError({ id: pendingDetailId, attempt: detailAttempt, message: failure.message })
    })
    return () => { active = false }
  }, [pendingDetailId, detailAttempt, loadRequestDetail])
  const closePendingDetail = () => {
    setDetailError(null)
    setViewRequest(null)
    setEmailRequestId(null)
    setPdfPreviewRequest(null)
    if (editingLight) setRequestDialog(null)
  }

  const scheduleNotice = scheduleErrorNotice({ view: activeView, scheduleError, scheduleReady, requestsError: error })
  const holidaysNotice = holidayListNotice({ holidaysFailed, holidays, scheduleError })
  const reviewRequests = useMemo(() => requestsForView(requests), [requests])
  // The customers' answers come with the schedule: until it loads there is no number to give.
  const waitingOnValtrim = useMemo(() => (scheduleReady ? countWaitingOnValtrim(requests) : 0), [requests, scheduleReady])
  // The community chosen stays in the list even when its last request leaves it.
  const areaOptions = useMemo(
    () => [...new Set([
      ...reviewRequests.map((request) => request.community).filter(Boolean),
      ...(areaFilter === 'all' ? [] : [areaFilter]),
    ])].sort(),
    [reviewRequests, areaFilter],
  )

  const visibleRequests = useMemo(
    () => filterAndSortRequestInbox(requests, {
      search,
      stage: stageFilter,
      area: areaFilter,
      priority: priorityFilter,
      sortBy,
    }),
    [areaFilter, priorityFilter, requests, search, sortBy, stageFilter],
  )

  const paginatedRequests = useMemo(
    () => paginateRequestInbox(visibleRequests, page, rowsPerPage),
    [page, rowsPerPage, visibleRequests],
  )
  const extraFilterCount =
    (priorityFilter === 'all' ? 0 : 1) +
    (sortBy === 'ACTION_REQUIRED' ? 0 : 1)

  const clearFilters = () => {
    setSearch('')
    setStageFilter('all')
    setAreaFilter('all')
    setPriorityFilter('all')
    setSortBy('ACTION_REQUIRED')
    setPage(0)
  }

  const changeView = (view, requestId) => {
    setFiltersAnchor(null)
    setRequestDialog(null)
    closeRequestWindow()
    setPdfPreviewRequest(null)
    navigate(view === 'PROPOSALS' && requestId
      ? proposalWorkspacePath(requestId)
      : customerServiceViewPaths[view])
  }

  const openProposalWorkspace = (request) => {
    if (!request) {
      changeView('PROPOSALS')
      return
    }
    const current = requests.find((entry) => entry.id === request.id)
    if (!current || requestsForView([current], 'PROPOSALS').length === 0) {
      setNotice({ severity: 'warning', message: 'Review this request before opening Proposal Workspace.' })
      return
    }
    changeView('PROPOSALS', current.id)
  }

  // The community name the coordinator chose to remember for the Job (26 Nov 2026). The
  // request is already saved, so a failure only adds a warning to the notice.
  const rememberCommunityAlias = async (communityAlias) => {
    if (!communityAlias) return null
    try {
      await addCommunityAlias(communityAlias)
      return { severity: 'success', text: `Future emails that say “${communityAlias.alias}” will link to ${communityAlias.jobLabel}.` }
    } catch (aliasError) {
      return { severity: 'warning', text: `“${communityAlias.alias}” was not remembered for ${communityAlias.jobLabel}: ${aliasError.message}` }
    }
  }
  // The Builder name the coordinator chose to remember (finding 3, 8 Dec 2026), the same way.
  const rememberBuilderAlias = async (builderAlias) => {
    if (!builderAlias) return null
    try {
      await addBuilderAlias(builderAlias)
      return { severity: 'success', text: `Future emails that name the Builder “${builderAlias.alias}” will find ${builderAlias.builderLabel}.` }
    } catch (aliasError) {
      return { severity: 'warning', text: `“${builderAlias.alias}” was not remembered for ${builderAlias.builderLabel}: ${aliasError.message}` }
    }
  }
  const noticeWithAlias = (message, ...aliases) => ({
    severity: aliases.some((alias) => alias?.severity === 'warning') ? 'warning' : 'success',
    message: [message, ...aliases.map((alias) => alias?.text)].filter(Boolean).join(' '),
  })

  const createRequest = async (values, attachmentNames, submissionKey, { communityAlias = null, builderAlias = null } = {}) => {
    const request = requestDialog?.mode === 'recover'
      ? await persistRecovery(requestDialog.emailImport, values)
      : await persistRequest(values, submissionKey)
    const builderNote = await rememberBuilderAlias(builderAlias)
    const alias = await rememberCommunityAlias(communityAlias)
    if (requestDialog?.mode === 'recover') setImportPanelRevision((value) => value + 1)
    // The default order puts a request just created first. Newest first goes by Reported on, so
    // one reported days ago, and the overdue ones, ended on another page (15 Dec 2026).
    clearFilters()
    setRequestDialog(null)
    setViewRequest(request)
    setNotice({
      ...noticeWithAlias(request.sourceDocument?.storage
        ? `${request.requestNumber} was saved with its PDF.`
        : `${request.requestNumber} was saved.`, builderNote, alias),
      requestId: request.id,
    })
  }

  const openImportRecovery = async (receipt) => {
    if (!receipt.requestId) {
      setRequestDialog({ mode: 'recover', emailImport: receipt })
      return
    }
    const refreshed = await reloadRequests()
    const existing = refreshed?.find((entry) => String(entry.id) === String(receipt.requestId))
    if (!existing) throw new Error('The linked request could not be loaded. Refresh the inbox.')
    if (receipt.errorCode === 'RECOVERY_PDF_PENDING') {
      if (existing.sourceDocument?.fileStatus === 'AVAILABLE') {
        const completed = await completeRecovery(receipt.id)
        setViewRequest(completed)
        setImportPanelRevision((value) => value + 1)
      } else {
        setRequestDialog({ mode: 'recover', emailImport: receipt, recoveryRequest: await loadRequestDetail(existing.id) })
      }
    } else setViewRequest(existing)
  }

  const openEmailRequest = async (requestId) => {
    const refreshed = await reloadRequests()
    // A reload that failed answers nothing: the list on screen is used, so a network hiccup does
    // not say a request is gone (finding H-21, 14 Dec 2026).
    const current = (refreshed ?? requests).find((entry) => String(entry.id) === String(requestId))
    if (!current) {
      throw new Error(refreshed
        ? 'The request is no longer available. Refresh the email status.'
        : 'The request could not be loaded. Check the connection and try again.')
    }
    setEmailRequestId(current.id)
    setViewRequest(null)
  }

  const leaveRequestForm = () => {
    setRequestDialog(null)
    // A proposal without saving behind the form asks next, with its own question.
    if (!draftDirty.current) blocker.proceed()
  }

  const updateRequest = async (values, { communityAlias = null, builderAlias = null } = {}) => {
    const originalRequest = requestDialog?.request
    const current = findRequestForView(requests, originalRequest?.id, activeView)
    if (!current || !canEditRequestInView(current, activeView)) throw new Error(editUnavailableMessage(originalRequest))

    const updatedRequest = await persistUpdate(originalRequest, values).catch((error) => {
      // The requests were read again after the refusal (finding H-08, 14 Dec 2026), so opening
      // Edit again shows the latest version.
      if (!isVersionConflict(error)) throw error
      throw new Error(`${originalRequest.requestNumber} changed after you opened it, so your changes were not saved. `
        + 'Its latest version is loaded now: discard your changes and open Edit again to see it.', { cause: error })
    })
    const builderNote = await rememberBuilderAlias(builderAlias)
    const alias = await rememberCommunityAlias(communityAlias)
    // The search, the filters and the page stay, to go on with the next request of the same
    // community (16 Dec 2026). If this one no longer matches them, its window still shows it.
    setRequestDialog(null)
    const saved = noticeWithAlias(reviewResetStages.includes(originalRequest.workflowStage)
      && updatedRequest.workflowStage === 'NEEDS_REVIEW'
      ? `${updatedRequest.requestNumber} saved. Important changes require a new review.`
      : `${updatedRequest.requestNumber} changes saved.`, builderNote, alias)
    // Sent back to Needs review from Proposal Workspace (finding H-02, option A, 14 Dec 2026):
    // the coordinator stays here, and the notice opens it where it waits now.
    if (findRequestForView([updatedRequest], updatedRequest.id, activeView)) {
      setViewRequest(updatedRequest)
      setNotice({ ...saved, requestId: updatedRequest.id })
      return
    }
    setViewRequest(null)
    const home = requestHomeView(updatedRequest)
    setNotice(home ? { ...saved, open: { view: home, requestId: updatedRequest.id } } : saved)
  }

  // "Open in Requests" on a notice: the request's tab, with its window open there.
  const openNoticeRequest = ({ view, requestId }) => {
    setNotice(null)
    if (view === 'PROPOSALS') {
      changeView('PROPOSALS', requestId)
      return
    }
    changeView(view)
    setEmailRequestId(requestId)
  }

  const markReadyToPropose = async (request, reviewDetails) => {
    // Approve the version actually displayed, never silently use a newer token.
    const updatedRequest = await persistApproval(request, reviewDetails).catch((error) => {
      // The requests were read again, so the window now shows the latest version and the
      // review starts over: the notice says why (finding H-08, 14 Dec 2026).
      if (isVersionConflict(error)) {
        setNotice({
          severity: 'warning', overWindow: true,
          message: `${request.requestNumber} changed after you opened it, so it was not approved. Its latest version is shown now: review it and approve it again.`,
        })
      }
      throw error
    })
    // Approved from a request opened in another tab (Calendar, History): its window stays open
    // by id and the notice shows in it (finding H-02).
    if (findRequestForView([updatedRequest], updatedRequest.id, activeView)) setViewRequest(updatedRequest)
    setNotice({
      severity: 'success', requestId: updatedRequest.id,
      message: `${updatedRequest.requestNumber} was reviewed and saved as Ready to propose.`,
    })
    return updatedRequest
  }

  const saveProposalDraft = (requestId, values) => {
    const draft = createPrototypeProposalDraft({ requestId, values, requests, technicians })
    setProposalDrafts((current) => ({ ...current, [requestId]: draft }))
    setNotice({ severity: 'success', message: 'Draft saved until the page is reloaded. The request stays Ready to propose; nothing was registered or sent.' })
  }

  const appointmentRegistered = (request, result) => {
    // The accepted appointment replaces the draft; drafts are never stored.
    setProposalDrafts((current) => {
      const next = { ...current }
      delete next[request.id]
      return next
    })
    setNotice(registrationNotice(request.requestNumber, result))
  }

  // A sent proposal also replaces the draft; its days are held on the server.
  const proposalSent = (request, result) => {
    setProposalDrafts((current) => {
      const next = { ...current }
      delete next[request.id]
      return next
    })
    setNotice(proposalSentNotice(request.requestNumber, result))
  }

  return (
    <Box sx={{ minHeight: '100%', bgcolor: 'background.default' }}>
      <Box
        sx={{
          px: { xs: 2.5, md: 4 },
          py: 3,
          bgcolor: 'background.paper',
          borderBottom: 1,
          borderColor: 'divider',
        }}
      >
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={2}
          sx={{ alignItems: { xs: 'flex-start', sm: 'center' }, justifyContent: 'space-between' }}
        >
          <Box>
            <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <Typography variant="h5" sx={{ fontWeight: 800, color: 'text.primary' }}>
                {viewCopy[activeView].title}
              </Typography>
              {/* System status (30 Nov 2026): automatic processes, Outlook and failed
                  automatic emails, on all four tabs. A failed email opens its request from
                  any tab, like the Outlook inbox does. */}
              <SystemStatus requests={requests} onOpenRequest={(request) => {
                setEmailRequestId(request.id)
                setViewRequest(null)
              }} />
              {/* What went out to customers today (email review, 10 Dec 2026). Open shows the email
                  in the request's Emails window (14 Dec 2026). */}
              <SentToday requests={requests} />
            </Stack>
            <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
              {viewCopy[activeView].description}
            </Typography>
          </Box>
          {activeView === 'REQUESTS' && (
            <ResponsiveCreateButton
              label="New request"
              onClick={() => setRequestDialog({ mode: 'create' })}
            />
          )}
        </Stack>
      </Box>

      <Box
        sx={{
          px: { xs: 2.5, md: 4 },
          bgcolor: 'background.paper',
          borderBottom: 1,
          borderColor: 'divider',
        }}
      >
        <Tabs
          value={activeView}
          onChange={(_, value) => changeView(value)}
          aria-label="Customer Service views"
          variant="scrollable"
          scrollButtons="auto"
        >
          <Tab
            value="REQUESTS"
            icon={<ViewListRoundedIcon />}
            iconPosition="start"
            label="Requests"
          />
          {/* The number of customers waiting for Valtrim, seen from every tab (9 Dec 2026). */}
          <Tab
            value="PROPOSALS"
            icon={<EventNoteRoundedIcon />}
            iconPosition="start"
            label={waitingOnValtrim > 0 ? (
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <span>Proposal Workspace</span>
                {/* The same tinted label as Overdue, in red, so it reads as a notice (9 Dec 2026). */}
                <Pill dense label={waitingOnValtrim} color="error" />
              </Stack>
            ) : 'Proposal Workspace'}
            title={waitingOnValtrim > 0 ? waitingOnValtrimText(waitingOnValtrim) : undefined}
            aria-label={waitingOnValtrim > 0 ? `Proposal Workspace, ${waitingOnValtrim} waiting for Valtrim` : undefined}
          />
          <Tab
            value="CALENDAR"
            icon={<CalendarMonthRoundedIcon />}
            iconPosition="start"
            label="Calendar"
          />
          <Tab
            value="HISTORY"
            icon={<HistoryRoundedIcon />}
            iconPosition="start"
            label="History"
          />
        </Tabs>
      </Box>

      <Box sx={{ p: { xs: 2.5, md: 4 } }}>
        <TravelCheckAlert requests={requests} />
        {/* Without the schedule every technician looks free, so planning must not look normal. */}
        {scheduleNotice && (
          <Alert severity={scheduleNotice.severity} sx={{ mb: 2 }} action={<Button color="inherit" onClick={reloadRequests}>Retry</Button>}>
            {scheduleNotice.text}
          </Alert>
        )}
        {holidaysNotice && (
          <Alert severity={holidaysNotice.severity} sx={{ mb: 2 }} action={<Button color="inherit" onClick={reloadRequests}>Retry</Button>}>
            {holidaysNotice.text}
          </Alert>
        )}
        {activeView === 'REQUESTS' && canReviewEmails && (
          <EmailInboxPanel key={`${profile.id}-${profile.role}-${importPanelRevision}`}
            requests={requests} automation={emailAutomation}
            onRefreshAutomation={refreshEmailAutomation} onOpenRequest={openEmailRequest}
            onRecover={openImportRecovery} onChanged={reloadRequests} />
        )}
        {/* Only the first load replaces the view. A background reload (the Outlook check,
            or the one after a write) keeps the current screen, so an open dialog or an
            unsaved plan survives it. */}
        {/* A background reload that fails keeps the requests already on screen, and an unsaved
            plan or open window with them (finding H-05, 14 Dec 2026). */}
        {error && requests.length > 0 && (
          <Alert severity="warning" sx={{ mb: 2 }} action={<Button color="inherit" onClick={reloadRequests}>Retry</Button>}>
            Requests could not be refreshed, so the list shows them as they were last loaded. {error}
          </Alert>
        )}
        {loading && !requests.length ? (
          <Stack role="status" direction="row" spacing={1.5} sx={{ alignItems: 'center', py: 4 }}>
            <CircularProgress size={24} />
            <Typography>Loading Customer Service requests…</Typography>
          </Stack>
        ) : error && !requests.length ? (
          <Alert severity="error" action={<Button color="inherit" onClick={reloadRequests}>Retry</Button>}>
            Requests could not be loaded. {error}
          </Alert>
        ) : activeView === 'HISTORY' ? (
          <Stack spacing={4}>
            <RequestHistory requests={requests} onViewRequest={setViewRequest} />
            {canReviewEmails && (
              <ImportedEmailHistory key={`${profile.id}-${profile.role}`} requests={requests}
                revision={emailAutomation?.inboxCounts?.revision} onOpenRequest={openEmailRequest} />
            )}
          </Stack>
        ) : activeView === 'CALENDAR' ? (
          <CustomerServiceCalendar
            requests={requests}
            settings={prototypePlanningHours}
            onViewRequest={setViewRequest}
            onNotice={setNotice}
          />
        ) : activeView === 'PROPOSALS' ? (
          <ProposalWorkspace
            requests={requests}
            selectedRequestId={selectedWorkspaceId}
            onSelectRequest={openProposalWorkspace}
            onView={setViewRequest}
            onEdit={(request) => setRequestDialog({ mode: 'edit', request })}
            onViewSource={setPdfPreviewRequest}
            onBackToRequests={() => changeView('REQUESTS')}
            proposalDrafts={proposalDrafts}
            onSaveDraft={saveProposalDraft}
            technicians={technicians}
            onDraftDirtyChange={reportDraftDirty}
            onBeforeLeave={beforeDraftNavigation}
            onRegistered={appointmentRegistered}
            onProposalSent={proposalSent}
            onProposalAnswered={(_request, answerNotice) => setNotice(answerNotice)}
          />
        ) : (
          <>
            <ServiceSummaryCards
              requests={reviewRequests}
              activeFilter={stageFilter}
              onFilterChange={(value) => {
                setStageFilter(value)
                setPage(0)
              }}
            />

            <Stack
          direction={{ xs: 'column', md: 'row' }}
          spacing={1.25}
          useFlexGap
          sx={{
            flexWrap: 'wrap',
            mb: 2,
            p: 2,
            bgcolor: 'background.paper',
            border: 1,
            borderColor: 'divider',
            borderRadius: 2,
          }}
        >
          <TextField
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              setPage(0)
            }}
            size="small"
            placeholder="Search request, customer, property, issue or coordinates..."
            sx={{ flex: 1, minWidth: { md: 300 } }}
            slotProps={{
              htmlInput: { 'aria-label': 'Search requests' },
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchRoundedIcon fontSize="small" color="action" />
                  </InputAdornment>
                ),
              },
            }}
          />

          <FormControl size="small" sx={{ minWidth: 190 }}>
            <Select
              value={stageFilter}
              onChange={(event) => {
                setStageFilter(event.target.value)
                setPage(0)
              }}
              renderValue={(value) => (
                `Stage: ${inboxFilterOptions.find((option) => option.value === value)?.label ?? 'All requests'}`
              )}
              inputProps={{ 'aria-label': 'Filter requests by workflow stage' }}
            >
              {inboxFilterOptions.map((option) => (
                <MenuItem key={option.value} value={option.value}>
                  {option.label}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <FormControl size="small" sx={{ minWidth: 210 }}>
            <Select
              value={areaFilter}
              onChange={(event) => {
                setAreaFilter(event.target.value)
                setPage(0)
              }}
              renderValue={(value) => `Community: ${value === 'all' ? 'All' : value}`}
              inputProps={{ 'aria-label': 'Filter requests by community' }}
            >
              <MenuItem value="all">All communities</MenuItem>
              <Divider />
              {areaOptions.map((area) => (
                <MenuItem key={area} value={area}>{area}</MenuItem>
              ))}
            </Select>
          </FormControl>

          <Badge badgeContent={extraFilterCount} color="primary">
            <Button
              aria-label="Open more request filters"
              variant="outlined"
              color="inherit"
              startIcon={<FilterListRoundedIcon />}
              onClick={(event) => setFiltersAnchor(event.currentTarget)}
              sx={{ height: 40, whiteSpace: 'nowrap' }}
            >
              More filters
            </Button>
          </Badge>

          {(search || stageFilter !== 'all' || areaFilter !== 'all' || extraFilterCount > 0) && (
            <Button color="inherit" onClick={clearFilters}>Clear</Button>
          )}
            </Stack>

            <Box
              sx={{
                width: '100%',
                minWidth: 0,
                bgcolor: 'background.paper',
                border: 1,
                borderColor: 'divider',
                borderRadius: 2,
                overflow: 'hidden',
              }}
            >
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                spacing={1}
                sx={{
                  alignItems: { xs: 'flex-start', sm: 'center' },
                  justifyContent: 'space-between',
                  px: 2.5,
                  py: 1.75,
                  borderBottom: 1,
                  borderColor: 'divider',
                }}
              >
                <Box>
                  <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>
                    Request inbox
                  </Typography>
                  <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                    {visibleRequests.length} of {reviewRequests.length} requests in review
                  </Typography>
                </Box>
                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                  View the full record, edit its details or open the source PDF.
                </Typography>
              </Stack>
              <RequestInboxList
                requests={paginatedRequests.items}
                technicians={technicians}
                totalCount={visibleRequests.length}
                page={paginatedRequests.page}
                rowsPerPage={paginatedRequests.rowsPerPage}
                onPageChange={setPage}
                onRowsPerPageChange={(value) => {
                  setRowsPerPage(value)
                  setPage(0)
                }}
                onView={setViewRequest}
                onEdit={(request) => setRequestDialog({ mode: 'edit', request })}
                onViewPdf={setPdfPreviewRequest}
                onOpenProposal={openProposalWorkspace}
              />
            </Box>
          </>
        )}
      </Box>

      <Popover
        open={Boolean(filtersAnchor)}
        anchorEl={filtersAnchor}
        onClose={() => setFiltersAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ paper: { sx: { width: 300, p: 2 } } }}
      >
        <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>More filters</Typography>
        <Stack spacing={1.5} sx={{ mt: 1.5 }}>
          <FormControl size="small" fullWidth>
            <Select
              value={priorityFilter}
              onChange={(event) => {
                setPriorityFilter(event.target.value)
                setPage(0)
              }}
              renderValue={(value) => (
                `Priority: ${value === 'all'
                  ? 'All'
                  : priorityOptions.find((option) => option.value === value)?.label}`
              )}
              inputProps={{ 'aria-label': 'Filter requests by priority' }}
            >
              <MenuItem value="all">All priorities</MenuItem>
              {priorityOptions.map((option) => (
                <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
              ))}
            </Select>
          </FormControl>

          <FormControl size="small" fullWidth>
            <Select
              value={sortBy}
              onChange={(event) => {
                setSortBy(event.target.value)
                setPage(0)
              }}
              renderValue={(value) => (
                `Sort: ${inboxSortOptions.find((option) => option.value === value)?.label}`
              )}
              inputProps={{ 'aria-label': 'Sort requests' }}
            >
              {inboxSortOptions.map((option) => (
                <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
              ))}
            </Select>
          </FormControl>

          <Button color="inherit" onClick={() => {
            setPriorityFilter('all')
            setSortBy('ACTION_REQUIRED')
            setPage(0)
          }}>
            Reset advanced filters
          </Button>
        </Stack>
      </Popover>

      {pendingDetail && (
        <RequestDetailLoading
          request={pendingDetail}
          error={detailError?.id === pendingDetail.id && detailError.attempt === detailAttempt ? detailError.message : null}
          onRetry={() => setDetailAttempt((value) => value + 1)}
          onClose={closePendingDetail}
        />
      )}

      {visibleRequest && visibleRequest.detailLoaded !== false && (
        <RequestViewDialog
          key={`${visibleRequest.id}-${visibleRequest.workflowStage}-${visibleRequest.updatedAt}`}
          request={visibleRequest}
          requests={requests}
          currentUserName={currentUserName}
          savedNotice={noticePlace === 'WINDOW' ? notice : null}
          onDismissSavedNotice={() => setNotice(null)}
          onClose={closeRequestWindow}
          onMarkReady={markReadyToPropose}
          onViewSource={setPdfPreviewRequest}
          onOpenProposal={openProposalWorkspace}
          onCloseRequest={canCloseRequest(visibleRequest) ? (request) => {
            setClosePreset(null)
            setClosingRequest(request)
          } : undefined}
          // The other request may be in another tab, so it opens by id like an email's request.
          onViewRequest={(other) => {
            closeRequestWindow()
            setEmailRequestId(other.id)
          }}
          onCloseAsDuplicate={(request, other) => {
            setClosePreset({ reason: 'DUPLICATE', duplicateOfRequestId: other.id })
            setClosingRequest(request)
          }}
          onEdit={canEditRequestInView(visibleRequest, activeView) ? (request) => {
            closeRequestWindow()
            setRequestDialog({ mode: 'edit', request })
          } : undefined}
        />
      )}

      {closingRequest && (
        <CloseRequestDialog request={closingRequest} requests={requests} initialChange={closePreset}
          // It keeps the version it opened with; if the request changes, it says so and offers the
          // latest one, so trying again does not fail the same way (finding H-08).
          notice={(() => {
            const latest = requests.find((entry) => String(entry.id) === String(closingRequest.id)) ?? null
            const change = changedSinceOpened(closingRequest, latest, { action: 'close' })
            return change ? <OpenedVersionAlert change={change} onUseLatest={() => setClosingRequest(latest)} /> : null
          })()}
          onClose={() => setClosingRequest(null)}
          onConfirm={async (choice) => {
            await closeRequest(buildRequestClose({ request: closingRequest, ...choice }))
            setClosingRequest(null)
            setViewRequest(null)
            setEmailRequestId(null)
            setNotice(requestClosedNotice(closingRequest.requestNumber, choice.reason))
          }} />
      )}

      {sourceRequest && sourceRequest.detailLoaded !== false && (
        <SourcePdfPreviewDialog
          key={sourceRequest.id}
          request={sourceRequest}
          canRetryPdf={pendingPdfIds.includes(sourceRequest.id)}
          onRetryPdf={async () => {
            await retrySourcePdf(sourceRequest.id)
            setImportPanelRevision((value) => value + 1)
          }}
          onClose={() => setPdfPreviewRequest(null)}
        />
      )}

      {requestDialog && ((['create', 'recover'].includes(requestDialog.mode) && activeView === 'REQUESTS') || editingRequest)
        && editingRequest?.detailLoaded !== false && (
        <NewRequestPrototypeDialog
          key={editingRequest ? `${editingRequest.id}-${editingRequest.workflowStage}` : requestDialog.emailImport?.id ?? 'new-request'}
          request={editingRequest}
          blockedReason={editBlockedReason}
          emailImport={requestDialog.emailImport}
          recoveryRequest={requestDialog.recoveryRequest}
          currentUserName={currentUserName}
          onClose={() => setRequestDialog(null)}
          onUnsavedChange={setFormUnsaved}
          leaving={leaving === 'FORM'}
          onStay={keepDraftEditing}
          onLeave={leaveRequestForm}
          onCreate={createRequest}
          onSave={updateRequest}
          onViewSource={setPdfPreviewRequest}
        />
      )}

      <Dialog
        open={leaving === 'DRAFT'}
        onClose={keepDraftEditing}
        aria-labelledby="unsaved-proposal-title"
        aria-describedby="unsaved-proposal-description"
        maxWidth="xs" fullWidth
      >
        <DialogTitle id="unsaved-proposal-title">Unsaved proposal changes</DialogTitle>
        <DialogContent>
          <DialogContentText id="unsaved-proposal-description">
            Leaving will discard your unsaved technician, date and time selections.
            Any previously saved draft will remain available during this session.
          </DialogContentText>
        </DialogContent>
        <DialogActions sx={{ flexWrap: 'wrap', gap: 1, px: 3, pb: 2 }}>
          <Button color="warning" onClick={discardDraftChanges}>Leave without saving</Button>
          <Button variant="contained" autoFocus onClick={keepDraftEditing}>Keep editing</Button>
        </DialogActions>
      </Dialog>

      <Snackbar
        // overWindow: about the request window that is open (a refused approval, finding H-08).
        open={noticePlace === 'PAGE'}
        autoHideDuration={noticeDuration(notice)}
        // A click somewhere else does not close it (22 Dec 2026): it was gone before being read.
        onClose={(_event, reason) => { if (reason !== 'clickaway') setNotice(null) }}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      >
        <Alert
          severity={notice?.severity ?? 'info'}
          variant="filled"
          onClose={() => setNotice(null)}
          action={notice?.open ? (
            <>
              <Button color="inherit" size="small" onClick={() => openNoticeRequest(notice.open)}>
                Open in {customerServiceViewNames[notice.open.view]}
              </Button>
              <IconButton color="inherit" size="small" aria-label="Close" onClick={() => setNotice(null)}>
                <CloseRoundedIcon fontSize="small" />
              </IconButton>
            </>
          ) : undefined}
        >
          {notice?.message}
        </Alert>
      </Snackbar>
    </Box>
  )
}
