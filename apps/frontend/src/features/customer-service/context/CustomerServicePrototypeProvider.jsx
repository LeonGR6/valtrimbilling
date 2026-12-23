import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { CUSTOMER_SERVICE_ROLES, canWork, rolesOf } from '../../auth/authorization/roleAccess.js'
import { useAuth } from '../../auth/context/useAuth.js'
import { customerServiceIntakeRepository } from '../services/customerServiceRequestIntake.js'
import { createCustomerServiceRequestStore } from './customerServiceRequestStore.js'
import { CustomerServicePrototypeContext } from './customerServicePrototypeContext.js'
import { requireSupabase } from '../../../services/api.js'
import { createCustomerServiceEmailAutomationMonitor, resetEmailSyncCursor } from '../services/customerServiceEmailAutomation.js'
import { loadAutomationHealth } from '../services/customerServiceAutomationHealth.js'
import { loadScheduleRevision } from '../services/customerServiceScheduleRevision.js'
import { listTechnicians } from '../services/techniciansRepository.js'
import { setCustomerServiceHolidays, setCustomerServiceSettings } from '../utils/customerServiceScheduling.js'
import { loadDuplicateSignals, markRequestsNotDuplicate } from '../services/customerServiceDuplicatesRepository.js'
import { findPossibleDuplicates, possibleDuplicatesByRequest } from '../utils/possibleDuplicates.js'
import {
  answerCustomerServiceProposal, cancelCustomerServiceProposal, cancelCustomerServiceVisit, closeCustomerServiceRequest,
  markProposalBuilderContacted, estimateCustomerServiceNearby, estimateCustomerServiceTravel, loadCustomerServiceSchedule,
  registerCustomerServiceAppointment, rescheduleCustomerServiceVisit, sendCustomerServiceProposal,
} from '../services/customerServiceAppointmentsRepository.js'
import {
  applyAppointmentsToRequests, manualTravelChecks, toPlanningTechnicians, toRosterTechnicians, travelEstimateDetails,
  travelEstimateRoutes, travelEstimatesToMinutes,
} from '../utils/appointmentRecords.js'
import { createLatestLoad } from '../utils/latestLoad.js'
import { reloadedConflictError } from '../utils/versionConflicts.js'

const emptySchedule = {
  roster: [], appointments: [], proposalHolds: [], proposals: [], proposalFollowUps: { reminders: [], builderContacts: [] },
  travelEstimates: [], travelTrafficMode: 'OFF', distanceBands: null, travelChecks: [], testMode: false, holidays: [],
  holidaysFailed: false,
}
const emptyDuplicateSignals = { importRows: [], notDuplicatePairs: [] }

// Requests, accepted appointments, travel estimates and technicians come from
// Supabase. Proposal drafts stay in memory: they are never stored.
export default function CustomerServicePrototypeProvider({ children }) {
  const { profile } = useAuth()
  const rolesKey = profile?.roles?.join(',')
  const store = useMemo(() => createCustomerServiceRequestStore(customerServiceIntakeRepository),
    // Each signed-in actor gets a separate collection, including session PDF files.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [profile?.id, profile?.role, rolesKey, profile?.customerServiceAccess])
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [proposalDrafts, setProposalDrafts] = useState({})
  const [schedule, setSchedule] = useState(emptySchedule)
  const [scheduleError, setScheduleError] = useState(null)
  const [emailAutomation, setEmailAutomation] = useState(null)
  const [emailAutomationError, setEmailAutomationError] = useState(null)
  // Monitoring, part M3: the scheduled tasks' last runs and the automatic emails that failed.
  const [automationHealth, setAutomationHealth] = useState(null)
  const automationMonitor = useRef(null)
  const canSchedule = Boolean(profile?.id && profile.isActive && canWork(rolesOf(profile), CUSTOMER_SERVICE_ROLES))
  // Possible duplicate warning (2 Dec 2026): the imports' order numbers and conversations, and
  // the pairs marked Not a duplicate. They reload with the requests, so a new import is checked.
  const [duplicateSignals, setDuplicateSignals] = useState(emptyDuplicateSignals)
  const reloadDuplicateSignals = useCallback(async () => {
    if (!canSchedule) {
      setDuplicateSignals(emptyDuplicateSignals)
      return
    }
    try {
      setDuplicateSignals(await loadDuplicateSignals())
    } catch {
      // The warning is a help, not a gate: the last signals stay until the next reload.
    }
  }, [canSchedule])
  // Opening a request swaps its light copy for the full one (M8) without changing it: only a
  // request added, removed or saved reloads the signals.
  const requestsKey = useMemo(() => state.requests.map((request) => `${request.id}:${request.updatedAt}`).join('|'),
    [state.requests])
  useEffect(() => {
    if (state.loading) return
    // Loading external data when the requests change; the state update happens after it resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reloadDuplicateSignals()
  }, [reloadDuplicateSignals, requestsKey, state.loading])

  const [latestSchedule] = useState(createLatestLoad)
  const reloadSchedule = useCallback(async () => {
    if (!canSchedule) return
    await latestSchedule({
      read: () => Promise.all([listTechnicians(), loadCustomerServiceSchedule()]),
      onLoaded: ([roster, loaded]) => {
        // The business day rules read the holidays, and the planner the workday and the
        // reminder delay (M3, 7 Dec 2026); they are set before the schedule renders. A holiday
        // list that could not be read (null) leaves the last one in use (finding 17, 22 Dec 2026).
        if (loaded.holidays) setCustomerServiceHolidays(loaded.holidays)
        setCustomerServiceSettings(loaded.calendarSettings)
        setSchedule((current) => ({
          roster, ...loaded, holidays: loaded.holidays ?? current.holidays, holidaysFailed: !loaded.holidays,
        }))
        setScheduleError(null)
      },
      onError: (error) => setScheduleError(error.message),
    })
  }, [canSchedule, latestSchedule])
  useEffect(() => {
    // Loading external data on mount; the state update happens after the request resolves.
    void reloadSchedule()
  }, [reloadSchedule])

  useEffect(() => {
    if (!canSchedule) return undefined
    // Plan v2 step 1.9: the schedule this tab last saw, to reload it when another coordinator
    // changes a visit or a held day. The first check only records it: the schedule just loaded.
    let lastScheduleRevision = null
    const monitor = createCustomerServiceEmailAutomationMonitor({
      readStatus: async () => {
        const client = await requireSupabase()
        // The same check every minute also reads the scheduled tasks (M3) and whether the
        // schedule changed (1.9). If they cannot be read, the last notice and the last
        // schedule stay, and the Outlook status is not affected.
        const [{ data, error }, health, scheduleRevision] = await Promise.all([
          client.rpc('read_customer_service_email_automation_status'),
          loadAutomationHealth(client).catch(() => null),
          loadScheduleRevision(client).catch(() => null),
        ])
        if (health) setAutomationHealth(health)
        if (error) throw error
        if (scheduleRevision !== null) {
          // A held day is also released when its request moves on (closed, another stage),
          // which changes only the request, so the requests' revision counts too.
          const revision = `${data?.requestRevision ?? ''}|${scheduleRevision}`
          if (lastScheduleRevision !== null && revision !== lastScheduleRevision) void reloadSchedule()
          lastScheduleRevision = revision
        }
        return data
      },
      reloadRequests: () => store.reloadRequests(),
      onStatus: setEmailAutomation,
      onError: setEmailAutomationError,
      visible: () => document.visibilityState !== 'hidden',
    })
    automationMonitor.current = monitor
    const refresh = () => { void monitor.refresh() }
    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      monitor.stop()
      // Another user (or role) must not keep this user's notice.
      setAutomationHealth(null)
      if (automationMonitor.current === monitor) automationMonitor.current = null
      store.cancelLoads()
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [canSchedule, store, reloadSchedule])

  const requests = useMemo(() => applyAppointmentsToRequests(
    state.requests, schedule.appointments, schedule.roster, schedule.proposalHolds, schedule.proposals,
    schedule.proposalFollowUps,
  ), [state.requests, schedule])
  const possibleDuplicates = useMemo(() => possibleDuplicatesByRequest(requests, duplicateSignals),
    [requests, duplicateSignals])

  // Apart from the status below, which is read every minute: with both in one object, the planner
  // got new lists and calculated everything again although nothing had changed (23 Dec 2026).
  const shared = useMemo(() => {
    // After a write, both the request stages and the appointments change.
    const afterScheduleChange = async (result) => {
      await Promise.all([store.reloadRequests(), reloadSchedule()])
      return result
    }
    // A write the server refuses may come from a request, visit or schedule that changed, so
    // everything is read again before the error shows: trying again uses the latest version,
    // and a version conflict says it is loaded instead of asking to reload (finding H-08).
    const reloadingOnFailure = (write) => async (payload) => {
      try {
        return await afterScheduleChange(await write(payload))
      } catch (error) {
        await Promise.all([store.reloadRequests(), reloadSchedule()]).catch(() => {})
        throw reloadedConflictError(error)
      }
    }
    return {
      ...state,
      requests,
      // Open request id → [{ request, reasons }] (possible duplicate warning, 2 Dec 2026).
      possibleDuplicates,
      // A New request draft is checked against the open requests before it is saved.
      findPossibleDuplicates: (draft) => findPossibleDuplicates(draft, requests, duplicateSignals),
      markNotDuplicate: async (requestId, otherRequestId) => {
        await markRequestsNotDuplicate(requestId, otherRequestId)
        await reloadDuplicateSignals()
      },
      refreshEmailAutomation: () => automationMonitor.current?.refresh(),
      // ADMIN's way out of CURSOR_EXPIRED. The database refuses it unless the cursor is
      // really expired; the status is read again so the panel stops showing the error.
      resetEmailSyncCursor: async () => {
        const client = await requireSupabase()
        await resetEmailSyncCursor(client)
        await automationMonitor.current?.refresh()
      },
      // Callers use the returned request list; the schedule refreshes alongside.
      reloadRequests: async () => (await Promise.all([store.reloadRequests(), reloadSchedule()]))[0],
      createRequest: (values, submissionKey) => store.createRequest(values, submissionKey),
      recoverRequest: (receipt, values) => store.recoverRequest(receipt, values),
      completeRecovery: (importId) => store.completeRecovery(importId),
      updateRequest: (request, values) => store.updateRequest(request, values),
      markRequestReady: (request, confirmation) => store.markRequestReady(request, confirmation),
      retrySourcePdf: (id) => store.retrySourcePdf(id),
      // The list is light (M8): a dialog reads its request in full first.
      loadRequestDetail: store.loadRequestDetail,
      proposalDrafts, setProposalDrafts,
      technicians: toPlanningTechnicians(schedule.roster),
      // Deactivated technicians too, for the Calendar (15 Dec 2026).
      technicianRoster: toRosterTechnicians(schedule.roster),
      storedTravelMinutes: travelEstimatesToMinutes(schedule.travelEstimates),
      storedRoutesMinutes: travelEstimatesToMinutes(schedule.travelEstimates.filter((row) => row.source === 'ROUTES_API')),
      storedTravelDetails: travelEstimateDetails(schedule.travelEstimates),
      storedTravelRoutes: travelEstimateRoutes(schedule.travelEstimates),
      manualTravelChecks: manualTravelChecks(schedule.travelEstimates),
      travelTrafficMode: schedule.travelTrafficMode,
      distanceBands: schedule.distanceBands,
      travelChecks: schedule.travelChecks ?? [],
      // Cancel proposal shows only in test mode (cancelling a visit is live since the Reschedule block).
      testMode: schedule.testMode === true,
      // US holidays Valtrim closes: shown in Calendar, not business days.
      holidays: schedule.holidays ?? [],
      holidaysFailed: schedule.holidaysFailed,
      // Expiry of the Microsoft 365 key, for ADMIN's system status (plan v2 step 1.7).
      microsoftKeyExpiresOn: schedule.microsoftKeyExpiresOn ?? null,
      estimateTravel: estimateCustomerServiceTravel,
      estimateNearby: estimateCustomerServiceNearby,
      scheduleError,
      // False until the visits and held days load for the first time: until then the Calendar
      // cannot say there are none (15 Dec 2026).
      scheduleReady: schedule !== emptySchedule,
      // Registering may close a proposal whose days all passed before failing, and a refused
      // invitation closes its proposal on the server, so they reload after a failure too.
      registerAppointment: reloadingOnFailure(registerCustomerServiceAppointment),
      // Reschedule block (27 Nov 2026).
      rescheduleVisit: reloadingOnFailure(rescheduleCustomerServiceVisit),
      cancelVisit: reloadingOnFailure(cancelCustomerServiceVisit),
      closeRequest: reloadingOnFailure(closeCustomerServiceRequest),
      sendProposal: reloadingOnFailure(sendCustomerServiceProposal),
      answerProposal: reloadingOnFailure(answerCustomerServiceProposal),
      cancelProposal: reloadingOnFailure(cancelCustomerServiceProposal),
      markBuilderContacted: reloadingOnFailure(markProposalBuilderContacted),
    }
  }, [state, store, requests, possibleDuplicates, duplicateSignals, reloadDuplicateSignals, proposalDrafts,
    schedule, scheduleError, reloadSchedule])
  const value = useMemo(() => ({ ...shared, emailAutomation, emailAutomationError, automationHealth }),
    [shared, emailAutomation, emailAutomationError, automationHealth])
  return (
    <CustomerServicePrototypeContext.Provider value={value}>
      {children}
    </CustomerServicePrototypeContext.Provider>
  )
}
