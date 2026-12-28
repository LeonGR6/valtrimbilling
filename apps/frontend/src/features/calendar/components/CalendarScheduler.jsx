import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Drawer,
  LinearProgress,
  Snackbar,
} from '@mui/material'
import { useColorScheme } from '@mui/material/styles'
import { usePersistentState } from '../../../hooks/usePersistentState.js'
import { useAuth } from '../../auth/context/useAuth.js'
import { canOpenPage } from '../../auth/authorization/roleAccess.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { useBuilders } from '../../builders/context/useBuilders.js'
import { usePeople } from '../../people/context/usePeople.js'
import { useBuilderContacts } from '../../builder-contacts/context/useBuilderContacts.js'
import {
  activityTypeOptions,
  calendarTypeOptions,
  createDraftFromProductionEvent,
  createEmptyProductionDraft,
} from '../data/calendarEvents.js'
import { CHANGE_ORDERS_ENABLED } from '../../../config/appConfig.js'
import {
  useCalendarChangeOrderEvents,
  useUnscheduledChangeOrders,
} from '../../change-orders/hooks/useChangeOrderData.js'
import {
  calendarEventId,
  canScheduleChangeOrderEvents,
  parseCalendarEventParam,
  toCalendarEvent,
} from '../../change-orders/services/changeOrderEventRecord.js'
import ChangeOrderEventPanel from './ChangeOrderEventPanel.jsx'
import { useProductionActivities } from '../context/useProductionActivities.js'
import { getBuilderDateConfiguration } from '../../builders/data/builders.js'
import { useLoadingPhase } from '../hooks/useLoadingPhase.js'
import { usePhaseCalendarCoverage } from '../hooks/usePhaseCalendarCoverage.js'
import { calendarEventSchema } from '../schemas/calendarEventSchema.js'
import { useCustomerServiceCalendar } from '../../customer-service/context/useCustomerServiceCalendar.js'
import CustomerServiceCalendarDetail from '../../customer-service/components/CustomerServiceCalendarDetail.jsx'
import {
  classifySaveError,
  collectFormErrors,
  patchTouchesKey,
  validateProductionDraft,
} from '../utils/calendarFormErrors.js'
import {
  getGoogleCalendarConnection,
  startGoogleCalendarOAuth,
  syncGoogleCalendarNow,
} from '../services/googleCalendarRepository.js'
import {
  googleOAuthReturnMessage,
  googleSyncSummary,
} from '../services/googleCalendarRecord.js'
import ActivityDetail from './ActivityDetail.jsx'
import ActivityForm from './ActivityForm.jsx'
import BuilderDateSettings from './BuilderDateSettings.jsx'
import BuilderFollowUpQueue from './BuilderFollowUpQueue.jsx'
import DmReminders from './DmReminders.jsx'
import CalendarPageHeader from './CalendarPageHeader.jsx'
import CalendarWorkspace from './CalendarWorkspace.jsx'
import UnscheduledPhases from './UnscheduledPhases.jsx'
import UnscheduledChangeOrders from './UnscheduledChangeOrders.jsx'
import OrderMaterials from './OrderMaterials.jsx'
import HyphenDates from './HyphenDates.jsx'
import { useHyphenDates } from '../hooks/useHyphenDates.js'
import { useDateNotices } from '../hooks/useDateNotices.js'
import { useHyphenChanges } from '../../hyphen-orders/hooks/useHyphenChanges.js'
import ChangeOrdersPlaceholder from './ChangeOrdersPlaceholder.jsx'
import {
  calculateProductionDates,
} from '../utils/calendarDateRules.js'
import {
  filterCalendarEvents,
  resolveCalendarScope,
} from '../utils/calendarEventFilters.js'
import { parseCalendarSchedule } from '../utils/calendarRoutes.js'
import { describeDateChanges, moveEventInDraft } from '../utils/calendarEventMove.js'
import { searchCalendarEvents } from '../utils/calendarEventSearch.js'
import {
  extraEventKey,
  extraEventLabel,
  extraEventParentStage,
  removeExtraEventFromDraft,
} from '../utils/calendarExtraEvents.js'
import { existingPhaseEvents } from '../utils/phaseCalendarCoverage.js'
import { localTodayIso, missingOrderMaterialEvents } from '../utils/orderMaterialEvents.js'
import {
  findJobBuilder,
  getPhasePatch,
  formatPhaseBuilding,
} from './calendarSchedulerUtils.js'
import { useRefreshOnReturn } from '../../../utils/useRefreshOnReturn.js'
import { activityKeptMessage } from '../utils/mergeProductionActivity.js'
import './CalendarScheduler.css'

// Production is the only mode shown; a CHANGE_ORDERS value saved earlier is ignored.
const CALENDAR_MODES = ['PRODUCTION']
const CALENDAR_TABS = [
  'SCHEDULE',
  // What the builders sent through Hyphen; only for who manages the Calendar.
  'HYPHEN',
  'BUILDER_SETTINGS',
  'FOLLOW_UPS',
  'DM_REMINDERS',
  'UNSCHEDULED',
  // The approved Extras / COs still without an event of their own; only while Extras / COs are open.
  ...(CHANGE_ORDERS_ENABLED ? ['UNSCHEDULED_COS'] : []),
  'ORDER_MATERIALS',
]
const CALENDAR_VIEWS = ['dayGridMonth', 'dayGridWeek', 'listWeek', 'multiMonthYear']
// The events of their own of an approved Extra / CO show with the Production ones (in green).
const ACTIVITY_TYPES = CHANGE_ORDERS_ENABLED
  ? ['EXT', 'SHUTTER', 'DM', 'HW', 'CHANGE_ORDER']
  : ['EXT', 'SHUTTER', 'DM', 'HW']
const TYPE_OPTIONS = CHANGE_ORDERS_ENABLED ? calendarTypeOptions : activityTypeOptions
const CO_EVENT_PREFIX = calendarEventId('')

const initialCalendarTitle = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
}).format(new Date())

// First visit on a phone: the month grid is too narrow to read an event, so
// open on the weekly list. Anyone who picked a view keeps it.
function defaultCalendarView() {
  const isPhone = typeof window !== 'undefined'
    && window.matchMedia?.('(max-width: 700px)').matches

  return isPhone ? 'listWeek' : 'dayGridMonth'
}

export default function CalendarScheduler() {
  const calendarRef = useRef(null)
  const { profile } = useAuth()
  const {
    jobs,
    loading: jobsLoading,
    error: jobsError,
    refreshJobs,
  } = useJobs()
  const { builders } = useBuilders()
  const { people } = usePeople()
  const { contacts: builderContacts } = useBuilderContacts()
  const { serviceEvents } = useCustomerServiceCalendar()
  const {
    activities: productionActivities,
    events,
    loaded: productionLoaded,
    loading: productionLoading,
    error: productionError,
    canManageProductionActivities,
    refreshProductionActivities,
    refreshActivitiesOlderThan,
    saveProductionActivity,
    cancelProductionActivity,
  } = useProductionActivities()
  useRefreshOnReturn(refreshActivitiesOlderThan)
  const phaseCoverage = usePhaseCalendarCoverage()
  const {
    events: changeOrderEvents,
    error: changeOrderEventsError,
    refresh: refreshChangeOrderEvents,
  } = useCalendarChangeOrderEvents(CHANGE_ORDERS_ENABLED)
  const changeOrderCalendarEvents = useMemo(
    () => changeOrderEvents.map(toCalendarEvent),
    [changeOrderEvents],
  )
  // The approved Extras / COs whose work is not on the Calendar yet (the "Unscheduled COs" tab).
  const unscheduledChangeOrders = useUnscheduledChangeOrders(CHANGE_ORDERS_ENABLED)
  // What the filters, the search and the grid work on: the Production events and the Extra / CO ones.
  const allEvents = useMemo(
    () => (changeOrderCalendarEvents.length > 0 ? [...events, ...changeOrderCalendarEvents] : events),
    [events, changeOrderCalendarEvents],
  )
  // The Extra / CO event open in the drawer (its id on the Calendar), and a date to go to once the grid is there.
  const [selectedChangeOrderEventId, setSelectedChangeOrderEventId] = useState(null)
  const [pendingDate, setPendingDate] = useState(null)
  // An event is drawn from its Job's Phase and Lots, so none shows until both are in. Until then
  // the Calendar shows stand-ins where the events will be, instead of a bar that is easy to miss.
  const firstLoad = (productionLoading || jobsLoading || !productionLoaded)
    && events.length === 0
    && !productionError
    && !jobsError
  const { phase: loadingPhase, revealing } = useLoadingPhase(firstLoad)
  const [searchParams, setSearchParams] = useSearchParams()
  const { mode, systemMode } = useColorScheme()
  const resolvedColorMode = mode === 'system' ? systemMode : mode
  const calendarColorMode = resolvedColorMode === 'dark' ? 'dark' : 'light'
  const [calendarMode, setCalendarMode] = usePersistentState(
    'calendar:mode',
    'PRODUCTION',
    (value) => CALENDAR_MODES.includes(value),
  )
  const [activeTab, setActiveTab] = usePersistentState(
    'calendar:tab',
    'SCHEDULE',
    (value) => CALENDAR_TABS.includes(value),
  )
  const [selectedId, setSelectedId] = useState(null)
  const [drawerMode, setDrawerMode] = useState(null)
  const [draft, setDraft] = useState(createEmptyProductionDraft())
  // What keeps the form from saving, shown in the field it belongs to and next to Save. The
  // schema's findings are worked out from the draft, so they follow the edits once a Save has
  // failed; what the server answered is kept as it came until the field it names changes.
  const [validationShown, setValidationShown] = useState(false)
  const [serverFailure, setServerFailure] = useState(null)
  // Asks the form to take the person to the first thing to fix; `nonce` makes every failed Save a
  // new request, even when it fails on the same field.
  const [focusRequest, setFocusRequest] = useState(null)
  const focusNonce = useRef(0)
  // The result of a save, shown at the top of the detail the drawer goes to.
  const [drawerNotice, setDrawerNotice] = useState('')
  const [duplicateWarning, setDuplicateWarning] = useState(null)
  // Set while the configuration is open because an event was dragged.
  const [dateMove, setDateMove] = useState(null)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [notice, setNotice] = useState('')
  const [googleCalendarConnection, setGoogleCalendarConnection] = useState(null)
  const [googleCalendarLoading, setGoogleCalendarLoading] = useState(true)
  const [googleCalendarSyncing, setGoogleCalendarSyncing] = useState(false)
  const [googleCalendarError, setGoogleCalendarError] = useState('')
  const [viewTitle, setViewTitle] = useState(initialCalendarTitle)
  const [viewType, setViewType] = usePersistentState(
    'calendar:view',
    defaultCalendarView(),
    (value) => CALENDAR_VIEWS.includes(value),
  )
  // The filters and the search are not remembered between visits: a filter
  // left on from before could hide events without anyone noticing.
  const [visibleTypes, setVisibleTypes] = useState(ACTIVITY_TYPES)
  const [search, setSearch] = useState('')
  const [showCustomerService, setShowCustomerService] = useState(false)

  useEffect(() => {
    if (!profile?.id) return undefined

    let mounted = true
    getGoogleCalendarConnection()
      .then((connection) => {
        if (!mounted) return
        setGoogleCalendarConnection(connection)
        setGoogleCalendarError('')
      })
      .catch((connectionError) => {
        if (!mounted) return
        setGoogleCalendarError(connectionError.message)
      })
      .finally(() => {
        if (mounted) setGoogleCalendarLoading(false)
      })

    return () => {
      mounted = false
    }
  }, [profile?.id])

  useEffect(() => {
    const currentUrl = new URL(window.location.href)
    const googleResult = currentUrl.searchParams.get('google')
    if (!googleResult) return

    if (googleResult === 'connected') {
      // OAuth is an external navigation result synchronized into local UI state.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setNotice('Google Calendar connected.')
    } else {
      setGoogleCalendarError(googleOAuthReturnMessage(
        currentUrl.searchParams.get('reason'),
      ))
    }

    currentUrl.searchParams.delete('google')
    currentUrl.searchParams.delete('reason')
    window.history.replaceState({}, '', currentUrl)
  }, [])

  const [storedBuilder, setStoredBuilder] = useState('ALL')
  const [storedCommunity, setStoredCommunity] = useState('ALL')
  const [storedJobId, setStoredJobId] = useState('ALL')
  const scope = useMemo(
    () => resolveCalendarScope(allEvents, {
      builder: storedBuilder,
      community: storedCommunity,
      jobId: storedJobId,
    }),
    [allEvents, storedBuilder, storedCommunity, storedJobId],
  )
  const productionFilteredEvents = useMemo(() => filterCalendarEvents(allEvents, {
    types: visibleTypes,
    builder: scope.builder,
    community: scope.community,
    jobId: scope.jobId,
  }), [allEvents, scope.builder, scope.community, scope.jobId, visibleTypes])
  // Customer Service visits are shown on top of the filtered events when their box is on.
  const filteredEvents = useMemo(
    () => (showCustomerService ? [...productionFilteredEvents, ...serviceEvents] : productionFilteredEvents),
    [productionFilteredEvents, serviceEvents, showCustomerService],
  )
  // The search looks at every event, not only the ones the filters leave.
  const searchResults = useMemo(
    () => searchCalendarEvents(allEvents, search),
    [allEvents, search],
  )
  const changeScope = (field, value) => {
    // Narrowing the Builder or Community clears the choices that depended on it.
    if (field === 'builder') {
      setStoredBuilder(value)
      setStoredCommunity('ALL')
      setStoredJobId('ALL')
    } else if (field === 'community') {
      setStoredCommunity(value)
      setStoredJobId('ALL')
    } else {
      setStoredJobId(value)
    }
  }
  const clearScope = () => {
    setStoredBuilder('ALL')
    setStoredCommunity('ALL')
    setStoredJobId('ALL')
  }

  // The EXT events still missing Order material, for the Order materials tab.
  const today = localTodayIso()
  // The tab is remembered: whoever cannot use this one goes back to the calendar.
  const shownTab = activeTab === 'HYPHEN' && !canManageProductionActivities ? 'SCHEDULE' : activeTab
  const hyphenDates = useHyphenDates({
    enabled: canManageProductionActivities, activities: productionActivities, jobs, today,
  })
  const dateNotices = useDateNotices({ enabled: canManageProductionActivities })
  const hyphenChanges = useHyphenChanges('calendar', { enabled: canManageProductionActivities, today })
  const missingOrderMaterial = useMemo(() => missingOrderMaterialEvents(events), [events])

  const selectedEvent = events.find((event) => event.id === selectedId)
    ?? serviceEvents.find((event) => event.id === selectedId)
    ?? null

  const validationErrors = useMemo(
    () => (validationShown ? validateProductionDraft(draft) : []),
    [validationShown, draft],
  )
  const formErrors = useMemo(
    () => (serverFailure ? [...validationErrors, serverFailure] : validationErrors),
    [validationErrors, serverFailure],
  )

  const resetFormFeedback = () => {
    setValidationShown(false)
    setServerFailure(null)
    setFocusRequest(null)
    setDrawerNotice('')
  }

  const requestFocus = (errors) => {
    focusNonce.current += 1
    setFocusRequest({
      nonce: focusNonce.current,
      keys: errors.map((error) => error.key).filter(Boolean),
    })
  }

  const closeDrawer = () => {
    setDrawerMode(null)
    setSelectedId(null)
    setSelectedChangeOrderEventId(null)
    setDateMove(null)
    resetFormFeedback()
  }

  const openCreateDrawer = () => {
    if (!canManageProductionActivities) return
    setDateMove(null)
    setSelectedId(null)
    setDraft(createEmptyProductionDraft())
    resetFormFeedback()
    setDrawerMode('create')
  }

  const openScheduleDrawer = (job, phase) => {
    if (!canManageProductionActivities) return

    const emptyDraft = createEmptyProductionDraft()
    const dateConfiguration = getBuilderDateConfiguration(findJobBuilder(job, builders))
    setDateMove(null)
    setSelectedId(null)
    // Same result as choosing the Job and then the Phase in the form.
    setDraft({
      ...emptyDraft,
      jobId: job.id,
      ...calculateProductionDates(emptyDraft.extDate, dateConfiguration),
      dmShutters: false,
      shutterDate: '',
      ...getPhasePatch(job, phase, people, builderContacts),
    })
    resetFormFeedback()
    setDrawerMode('create')
  }

  // Links from other screens: `?tab=UNSCHEDULED` opens that tab and
  // `?schedule=<jobId>:<phaseId>` opens "New activity" for that Phase.
  const requestedTab = searchParams.get('tab')
  const requestedSchedule = searchParams.get('schedule')
  // Following a link is an external navigation result synchronized into UI state.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!requestedTab && !requestedSchedule) return

    const clearParams = () => {
      const next = new URLSearchParams(searchParams)
      next.delete('tab')
      next.delete('schedule')
      setSearchParams(next, { replace: true })
    }

    if (requestedSchedule) {
      const target = parseCalendarSchedule(requestedSchedule)
      if (target && jobs.length === 0) return // Jobs are still loading.

      const job = jobs.find((candidate) => candidate.id === target?.jobId)
      const phase = job?.sequenceSheet?.phases?.find(
        (candidate) => candidate.id === target.phaseId,
      )
      if (job && phase) {
        setActiveTab('SCHEDULE')
        setCalendarMode('PRODUCTION')
        openScheduleDrawer(job, phase)
      }
    } else if (CALENDAR_TABS.includes(requestedTab)) {
      setActiveTab(requestedTab)
    }
    clearParams()
    // The link is consumed once per change of the requested values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedTab, requestedSchedule, jobs.length])
  /* eslint-enable react-hooks/set-state-in-effect */

  const openChangeOrderEvent = (eventId) => {
    setDateMove(null)
    setSelectedId(null)
    resetFormFeedback()
    setSelectedChangeOrderEventId(eventId)
    setDrawerMode('change-order')
  }

  // A link from an Extra / CO page: `?coEvent=<id>` goes to its date and opens it, once the events are in.
  const requestedChangeOrderEvent = parseCalendarEventParam(searchParams.get('coEvent'))
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!requestedChangeOrderEvent) return
    const found = changeOrderEvents.find((item) => item.id === requestedChangeOrderEvent)
    if (!found && !changeOrderEventsError && changeOrderEvents.length === 0) return // Still loading.

    const next = new URLSearchParams(searchParams)
    next.delete('coEvent')
    setSearchParams(next, { replace: true })
    if (!found) {
      setNotice('That Extra / CO event is no longer on the Calendar.')
      return
    }
    setActiveTab('SCHEDULE')
    setCalendarMode('PRODUCTION')
    setSearch('')
    setVisibleTypes((current) => (current.includes('CHANGE_ORDER') ? current : [...current, 'CHANGE_ORDER']))
    setPendingDate(found.date)
    openChangeOrderEvent(calendarEventId(found.id))
    // The link is consumed once per change of the requested values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedChangeOrderEvent, changeOrderEvents, changeOrderEventsError])
  /* eslint-enable react-hooks/set-state-in-effect */

  // Goes to the date once the grid is on screen (the tab may have just changed).
  useEffect(() => {
    if (!pendingDate) return
    const api = calendarRef.current?.getApi()
    if (!api) return
    api.gotoDate(pendingDate)
    // Going to the date is done once; the grid keeps it from here.
    setPendingDate(null)
  }, [pendingDate, activeTab, calendarMode])

  const openEventOptions = (eventId) => {
    if (String(eventId).startsWith(CO_EVENT_PREFIX)) {
      openChangeOrderEvent(eventId)
      return
    }
    const calendarEvent = events.find((event) => event.id === eventId)
      ?? serviceEvents.find((event) => event.id === eventId)
    if (!calendarEvent) return

    setDateMove(null)
    if (calendarEvent.extendedProps.calendarType === 'CUSTOMER_SERVICE') {
      setSelectedId(eventId)
      resetFormFeedback()
      setDrawerMode('service-detail')
      return
    }

    setSelectedId(eventId)
    setDraft(createDraftFromProductionEvent(calendarEvent))
    resetFormFeedback()
    setDrawerMode('detail')
  }

  // An event dragged to another day: it is not moved yet. Its configuration
  // opens with the new date filled in so the change is confirmed (or dropped)
  // there, with the other dates the rules would move shown too.
  const startEventMove = (eventId, newDate) => {
    if (!canManageProductionActivities) return
    const calendarEvent = events.find((event) => event.id === eventId)
    if (!calendarEvent || !newDate || newDate === calendarEvent.start) return

    const props = calendarEvent.extendedProps
    const job = jobs.find((item) => item.id === Number(props.jobId))
    const original = createDraftFromProductionEvent(calendarEvent)
    const moved = moveEventInDraft({
      draft: original,
      props,
      newDate,
      configuration: getBuilderDateConfiguration(findJobBuilder(job, builders)),
    })
    const changes = describeDateChanges(original, moved)
    if (changes.length === 0) return

    setSelectedId(eventId)
    setDraft(moved)
    resetFormFeedback()
    setDateMove({ changes })
    setDrawerMode('edit')
  }

  const openEditDrawer = () => {
    if (!selectedEvent || !canManageProductionActivities) return

    setDateMove(null)
    setDraft(createDraftFromProductionEvent(selectedEvent))
    resetFormFeedback()
    setDrawerMode('edit')
  }

  const saveActivity = async (event) => {
    event.preventDefault()
    const result = calendarEventSchema.safeParse(draft)

    if (!result.success) {
      // Every problem is shown where it is, and the form goes to the first one; from here on the
      // list follows the edits, so a field that is fixed stops being flagged.
      setServerFailure(null)
      setValidationShown(true)
      requestFocus(collectFormErrors(result.error.issues))
      return
    }

    // A new activity creates EXT, DM and HW together, so a Phase that already
    // has events would get the same ones twice: ask before doing that.
    const job = jobs.find((item) => item.id === Number(result.data.jobId))
    const phase = job?.sequenceSheet?.phases?.find(
      (item) => item.id === Number(result.data.phaseId),
    )
    if (
      !result.data.activityId
      && job
      && phase
      && phaseCoverage.statusOf(job, phase) === 'scheduled'
    ) {
      setDuplicateWarning({
        label: `${formatPhaseBuilding(phase.name, phase.building)} of Job #${job.code}`,
        eventId: existingPhaseEvents(events, job.id, phase.id)[0]?.eventId ?? null,
        result,
      })
      return
    }

    await persistActivity(result)
  }

  const persistActivity = async (result) => {

    const isEditing = Boolean(result.data.activityId)
    const savedActivityType = isEditing
      ? selectedEvent?.extendedProps.activityType
      : 'EXT'
    const previousProps = selectedEvent?.extendedProps
    setSaving(true)
    try {
      const { events: savedEvents, kept } = await saveProductionActivity(result.data)
      const nextSelectedEvent = savedEvents.find((item) => (
        item.extendedProps.activityType === savedActivityType
        && item.extendedProps.variant === previousProps?.variant
        && Number(item.extendedProps.lotStart) === Number(previousProps?.lotStart)
        && Number(item.extendedProps.lotEnd) === Number(previousProps?.lotEnd)
      )) ?? savedEvents.find((item) => (
        item.extendedProps.activityType === savedActivityType
        && !extraEventKey(item.extendedProps)
      )) ?? savedEvents[0]

      const savedMessage = isEditing
        ? `Production activity updated.${activityKeptMessage(kept)}`
        : 'Production activity created with EXT, DM and HW.'
      setSelectedId(nextSelectedEvent?.id ?? null)
      setDateMove(null)
      setDrawerMode(nextSelectedEvent ? 'detail' : null)
      setValidationShown(false)
      setServerFailure(null)
      // The detail shows the result at its top; with no detail to go to the drawer closes, and
      // the message is the toast.
      if (nextSelectedEvent) setDrawerNotice(savedMessage)
      else setNotice(savedMessage)
    } catch (saveError) {
      if (saveError.saved) {
        // It is in: what failed was loading the calendar again. Staying on the form would invite
        // saving it twice, so the drawer closes and the calendar loads again (a failure of that
        // shows with its own Retry above the calendar).
        closeDrawer()
        setNotice('Production activity saved. Reloading the calendar…')
        refreshProductionActivities().catch(() => {})
        return
      }

      const failure = classifySaveError(saveError, { draft: result.data, isEditing })
      setServerFailure(failure)
      requestFocus([failure])
    } finally {
      setSaving(false)
    }
  }

  // Takes one extra event (Shutter, install only, baseboard install, lock up, weatherstripping) off
  // the activity, like unchecking it in the form, and leaves everything else. EXT, DM and HW are
  // never taken off alone: only Delete activity removes them, all three together.
  const removeExtraEvent = async () => {
    const props = selectedEvent?.extendedProps
    if (!props?.activityId || !canManageProductionActivities) {
      throw new Error('Select a persisted Production event to remove.')
    }

    const key = extraEventKey(props)
    const label = extraEventLabel(key)
    if (!label) throw new Error('Only an extra event can be removed on its own.')
    const parentStage = extraEventParentStage(props)

    const result = calendarEventSchema.safeParse(removeExtraEventFromDraft(
      createDraftFromProductionEvent(selectedEvent),
      key,
      props.activityType,
    ))
    if (!result.success) {
      throw new Error(result.error.issues[0]?.message ?? 'Review the production details.')
    }

    setDeleting(true)
    try {
      const { events: savedEvents } = await saveProductionActivity(result.data)
      const mainEvent = savedEvents.find((item) => (
        item.extendedProps.activityType === parentStage
        && !extraEventKey(item.extendedProps)
      )) ?? savedEvents[0]

      setSelectedId(mainEvent?.id ?? null)
      setDrawerMode(mainEvent ? 'detail' : null)
      setNotice(`${label} removed.`)
    } finally {
      setDeleting(false)
    }
  }

  const deleteActivity = async () => {
    const activityId = selectedEvent?.extendedProps.activityId
    if (!activityId || !canManageProductionActivities) {
      throw new Error('Select a persisted Production activity to delete.')
    }

    setDeleting(true)
    try {
      await cancelProductionActivity(activityId)
      closeDrawer()
      setNotice('Production activity deleted from Calendar.')
    } finally {
      setDeleting(false)
    }
  }

  const navigateCalendar = (direction) => {
    const api = calendarRef.current?.getApi()
    if (!api) return
    if (direction === 'prev') api.prev()
    if (direction === 'next') api.next()
    if (direction === 'today') api.today()
  }

  const changeView = (nextView) => {
    calendarRef.current?.getApi().changeView(nextView)
    setViewType(nextView)
  }

  const toggleType = (activityType) => {
    setVisibleTypes((current) => current.includes(activityType)
      ? current.filter((type) => type !== activityType)
      : [...current, activityType])
  }

  const changeActiveTab = (_, nextTab) => {
    if (!nextTab) return
    closeDrawer()
    setActiveTab(nextTab)
  }

  const changeDraft = (draftPatch) => {
    setDraft((current) => ({ ...current, ...draftPatch }))
    // What the server said about a field goes away when that field changes; what it said about
    // the save as a whole stays until the next Save, since no edit answers it.
    setServerFailure((current) => (patchTouchesKey(current?.key, draftPatch) ? null : current))
  }

  const connectGoogleCalendar = async () => {
    if (profile?.role !== 'ADMIN') return

    setGoogleCalendarLoading(true)
    setGoogleCalendarError('')
    try {
      const authorizationUrl = await startGoogleCalendarOAuth()
      window.location.assign(authorizationUrl)
    } catch (connectionError) {
      setGoogleCalendarError(connectionError.message)
      setGoogleCalendarLoading(false)
    }
  }

  const syncGoogleCalendar = async () => {
    if (
      profile?.role !== 'ADMIN'
      || googleCalendarConnection?.status !== 'CONNECTED'
    ) return

    setGoogleCalendarSyncing(true)
    setGoogleCalendarError('')
    try {
      const result = await syncGoogleCalendarNow()
      const connection = await getGoogleCalendarConnection()
      setGoogleCalendarConnection(connection)
      if (result.failed > 0 || result.remaining > 0) {
        setGoogleCalendarError(googleSyncSummary(result))
      } else {
        setNotice(googleSyncSummary(result))
      }
    } catch (syncError) {
      setGoogleCalendarError(syncError.message)
      getGoogleCalendarConnection()
        .then(setGoogleCalendarConnection)
        .catch(() => {})
    } finally {
      setGoogleCalendarSyncing(false)
    }
  }

  return (
    <Box className={`calendar-page calendar-theme--${calendarColorMode}`}>
      <CalendarPageHeader
        activeTab={shownTab}
        showHyphen={canManageProductionActivities}
        hyphenCount={hyphenDates.count + hyphenChanges.changes.length}
        calendarMode={calendarMode}
        onChangeTab={changeActiveTab}
        onConnectGoogleCalendar={connectGoogleCalendar}
        onSyncGoogleCalendar={syncGoogleCalendar}
        onCreate={openCreateDrawer}
        unscheduledCount={phaseCoverage.ready ? phaseCoverage.unscheduled.length : 0}
        unscheduledChangeOrderCount={unscheduledChangeOrders.orders.length}
        showUnscheduledChangeOrders={CHANGE_ORDERS_ENABLED}
        orderMaterialCount={missingOrderMaterial.length}
        canConnectGoogleCalendar={profile?.role === 'ADMIN'}
        canCreate={canManageProductionActivities}
        googleCalendarConnected={googleCalendarConnection?.status === 'CONNECTED'}
        googleCalendarLastSyncAt={googleCalendarConnection?.lastSyncAt}
        googleCalendarLoading={googleCalendarLoading}
        googleCalendarSyncing={googleCalendarSyncing}
      />

      {shownTab === 'HYPHEN' ? (
        <HyphenDates
          groups={hyphenDates.groups}
          error={hyphenDates.error}
          jobs={jobs}
          builders={builders}
          today={today}
          changes={hyphenChanges}
          onSaveActivity={saveProductionActivity}
          onSaved={(message) => {
            setNotice(message)
            hyphenDates.reload()
          }}
          onReload={hyphenDates.reload}
          notices={dateNotices.notices}
          onNoticeSent={(message) => {
            if (message) setNotice(message)
            dateNotices.reload()
          }}
        />
      ) : activeTab === 'BUILDER_SETTINGS' ? (
        <BuilderDateSettings />
      ) : activeTab === 'FOLLOW_UPS' ? (
        <BuilderFollowUpQueue
          canManage={canManageProductionActivities}
          canConfigure={profile?.role === 'ADMIN'}
        />
      ) : activeTab === 'DM_REMINDERS' ? (
        <DmReminders />
      ) : activeTab === 'UNSCHEDULED' ? (
        <UnscheduledPhases
          unscheduled={phaseCoverage.unscheduled}
          ready={phaseCoverage.ready}
          error={phaseCoverage.error}
          canSchedule={canManageProductionActivities}
          onSchedule={openScheduleDrawer}
          onRetry={() => {
            Promise.allSettled([refreshJobs(), refreshProductionActivities()])
          }}
        />
      ) : activeTab === 'UNSCHEDULED_COS' ? (
        <UnscheduledChangeOrders
          orders={unscheduledChangeOrders.orders}
          loading={unscheduledChangeOrders.loading}
          error={unscheduledChangeOrders.error}
          canSchedule={canScheduleChangeOrderEvents(profile?.roles)}
          canOpenOrders={canOpenPage(profile?.roles, 'changeOrders')}
          onScheduled={(message) => {
            setNotice(message)
            unscheduledChangeOrders.refresh()
            refreshChangeOrderEvents()
          }}
          onRetry={unscheduledChangeOrders.reload}
        />
      ) : activeTab === 'ORDER_MATERIALS' ? (
        <OrderMaterials
          missing={missingOrderMaterial}
          today={today}
          ready={!firstLoad}
          error={productionError || jobsError || null}
          selectedId={selectedId}
          onOpen={openEventOptions}
          onRetry={() => {
            Promise.allSettled([refreshJobs(), refreshProductionActivities()])
          }}
        />
      ) : calendarMode === 'PRODUCTION' ? (
        <>
          {/* A refresh with events already on screen keeps the thin bar; the first load has stand-ins. */}
          {(productionLoading || jobsLoading) && !firstLoad && <LinearProgress />}
          {jobsError && (
            <Alert
              severity="error"
              action={(
                <Button color="inherit" size="small" onClick={() => refreshJobs().catch(() => {})}>
                  Retry
                </Button>
              )}
            >
              The Jobs could not be loaded, so the events cannot be shown. {jobsError}
            </Alert>
          )}
          {productionError && (
            <Alert
              severity="error"
              action={(
                <Button color="inherit" size="small" onClick={() => refreshProductionActivities().catch(() => {})}>
                  Retry
                </Button>
              )}
            >
              {productionError}
            </Alert>
          )}
          {changeOrderEventsError && (
            <Alert
              severity="warning"
              action={(
                <Button color="inherit" size="small" onClick={refreshChangeOrderEvents}>Retry</Button>
              )}
            >
              The Extra / CO events could not be loaded. {changeOrderEventsError}
            </Alert>
          )}
          {googleCalendarError && (
            <Alert severity="error" onClose={() => setGoogleCalendarError('')}>
              {googleCalendarError}
            </Alert>
          )}
          <CalendarWorkspace
            calendarRef={calendarRef}
            events={filteredEvents}
            totalEventCount={allEvents.length}
            typeOptions={TYPE_OPTIONS}
            loadingPhase={loadingPhase}
            revealing={revealing}
            scope={scope}
            onChangeScope={changeScope}
            onClearScope={clearScope}
            selectedId={selectedId}
            viewTitle={viewTitle}
            viewType={viewType}
            visibleTypes={visibleTypes}
            showCustomerService={showCustomerService}
            onChangeView={changeView}
            onDatesSet={(title, type) => {
              setViewTitle(title)
              setViewType(type)
            }}
            onEventClick={openEventOptions}
            onEventMove={startEventMove}
            canMove={canManageProductionActivities}
            onNavigate={navigateCalendar}
            onToggleType={toggleType}
            search={search}
            searchResults={searchResults}
            onChangeSearch={setSearch}
            onToggleCustomerService={(checked) => {
              setShowCustomerService(checked)
              if (!checked && selectedEvent?.extendedProps.calendarType === 'CUSTOMER_SERVICE') {
                closeDrawer()
              }
            }}
          />
        </>
      ) : (
        <Box className="calendar-workspace calendar-workspace--placeholder">
          <ChangeOrdersPlaceholder />
        </Box>
      )}

      <Drawer
        anchor="right"
        open={Boolean(drawerMode)}
        onClose={closeDrawer}
        slotProps={{
          paper: {
            className: 'activity-drawer',
            style: {
              '--drawer-surface': resolvedColorMode === 'dark' ? '#1e293b' : '#ffffff',
            },
            sx: { width: { xs: '100%', sm: 560 }, maxWidth: '100%' },
          },
        }}
      >
        {drawerMode === 'service-detail' ? (
          <CustomerServiceCalendarDetail
            event={selectedEvent}
            onClose={closeDrawer}
            onEdit={() => setNotice('Visit editing is visual-only in this frontend prototype.')}
          />
        ) : drawerMode === 'change-order' ? (
          <ChangeOrderEventPanel
            event={changeOrderEvents.find((item) => calendarEventId(item.id) === selectedChangeOrderEventId) ?? null}
            onClose={closeDrawer}
            onChanged={async (message, { closed = false } = {}) => {
              if (closed) closeDrawer()
              setNotice(message)
              refreshChangeOrderEvents()
              // An event removed leaves its lines waiting again.
              unscheduledChangeOrders.refresh()
            }}
          />
        ) : drawerMode === 'detail' ? (
          <ActivityDetail
            event={selectedEvent}
            jobs={jobs}
            people={people}
            builderContacts={builderContacts}
            onClose={closeDrawer}
            onEdit={openEditDrawer}
            onDelete={deleteActivity}
            onRemoveExtra={removeExtraEvent}
            canEdit={canManageProductionActivities}
            deleting={deleting}
            notice={drawerNotice}
            onDismissNotice={() => setDrawerNotice('')}
          />
        ) : (
          <ActivityForm
            jobs={jobs}
            builders={builders}
            people={people}
            builderContacts={builderContacts}
            events={events}
            dateMove={dateMove}
            phaseStatusOf={phaseCoverage.ready ? phaseCoverage.statusOf : undefined}
            onOpenExisting={openEventOptions}
            draft={draft}
            isEditing={drawerMode === 'edit'}
            activeActivityType={selectedEvent?.extendedProps.activityType}
            errors={formErrors}
            focusRequest={focusRequest}
            onChange={changeDraft}
            onClose={closeDrawer}
            onSave={saveActivity}
            saving={saving}
          />
        )}
      </Drawer>

      <Dialog open={Boolean(duplicateWarning)} onClose={() => setDuplicateWarning(null)} maxWidth="xs" fullWidth>
        <DialogTitle>This phase already has events</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {duplicateWarning?.label} is already on the calendar. Creating this
            activity adds another EXT, DM and HW for the same phase.
          </DialogContentText>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          {duplicateWarning?.eventId && (
            <Button
              onClick={() => {
                const { eventId } = duplicateWarning
                setDuplicateWarning(null)
                openEventOptions(eventId)
              }}
            >
              Open existing
            </Button>
          )}
          <Button color="inherit" onClick={() => setDuplicateWarning(null)}>Go back</Button>
          <Button
            variant="contained"
            color="warning"
            disableElevation
            onClick={() => {
              const { result } = duplicateWarning
              setDuplicateWarning(null)
              persistActivity(result)
            }}
          >
            Schedule anyway
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar open={Boolean(notice)} autoHideDuration={3200} onClose={() => setNotice('')} message={notice} />
    </Box>
  )
}
