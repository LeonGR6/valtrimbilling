import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { CUSTOMER_SERVICE_ROLES, canWork, rolesOf } from '../../auth/authorization/roleAccess.js'
import { useAuth } from '../../auth/context/useAuth.js'
import { customerServiceIntakeRepository } from '../services/customerServiceRequestIntake.js'
import { createCustomerServiceRequestStore } from './customerServiceRequestStore.js'
import { CustomerServicePrototypeContext } from './customerServicePrototypeContext.js'
import { requireSupabase } from '../../../services/api.js'
import { createCustomerServiceEmailAutomationMonitor } from '../services/customerServiceEmailAutomation.js'
import { loadAutomationHealth } from '../services/customerServiceAutomationHealth.js'
import { listTechnicians } from '../services/techniciansRepository.js'
import { setCustomerServiceHolidays } from '../utils/customerServiceScheduling.js'
import {
  answerCustomerServiceProposal, cancelCustomerServiceProposal, cancelCustomerServiceVisit, closeCustomerServiceRequest,
  markProposalBuilderContacted, estimateCustomerServiceNearby, estimateCustomerServiceTravel, loadCustomerServiceSchedule,
  registerCustomerServiceAppointment, rescheduleCustomerServiceVisit, sendCustomerServiceProposal,
} from '../services/customerServiceAppointmentsRepository.js'
import {
  applyAppointmentsToRequests, manualTravelChecks, toPlanningTechnicians, travelEstimateDetails, travelEstimatesToMinutes,
} from '../utils/appointmentRecords.js'

const emptySchedule = {
  roster: [], appointments: [], proposalHolds: [], proposals: [], proposalFollowUps: { reminders: [], builderContacts: [] },
  travelEstimates: [], travelTrafficMode: 'OFF', distanceBands: null, travelChecks: [], testMode: false, holidays: [],
}

// Requests, accepted appointments, travel estimates and technicians come from
// Supabase. Proposal drafts stay in memory: they are never stored.
export default function CustomerServicePrototypeProvider({ children }) {
  const { profile } = useAuth()
  const store = useMemo(() => createCustomerServiceRequestStore(customerServiceIntakeRepository),
    // Each signed-in actor gets a separate collection, including session PDF files.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [profile?.id, profile?.role, profile?.customerServiceAccess])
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

  const reloadSchedule = useCallback(async () => {
    if (!canSchedule) return
    try {
      const [roster, loaded] = await Promise.all([listTechnicians(), loadCustomerServiceSchedule()])
      // The business day rules read the holidays; they are set before the schedule renders.
      setCustomerServiceHolidays(loaded.holidays ?? [])
      setSchedule({ roster, ...loaded })
      setScheduleError(null)
    } catch (error) {
      setScheduleError(error.message)
    }
  }, [canSchedule])
  useEffect(() => {
    // Loading external data on mount; the state update happens after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reloadSchedule()
  }, [reloadSchedule])

  useEffect(() => {
    if (!canSchedule) return undefined
    const monitor = createCustomerServiceEmailAutomationMonitor({
      readStatus: async () => {
        const client = await requireSupabase()
        // The same check every minute also reads the scheduled tasks (M3). If they cannot be
        // read, the last notice stays and the Outlook status is not affected.
        const [{ data, error }, health] = await Promise.all([
          client.rpc('read_customer_service_email_automation_status'),
          loadAutomationHealth(client).catch(() => null),
        ])
        if (health) setAutomationHealth(health)
        if (error) throw error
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
  }, [canSchedule, store])

  const value = useMemo(() => {
    // After a write, both the request stages and the appointments change.
    const afterScheduleChange = async (result) => {
      await Promise.all([store.reloadRequests(), reloadSchedule()])
      return result
    }
    return {
      ...state,
      requests: applyAppointmentsToRequests(
        state.requests, schedule.appointments, schedule.roster, schedule.proposalHolds, schedule.proposals,
        schedule.proposalFollowUps,
      ),
      emailAutomation, emailAutomationError, automationHealth,
      refreshEmailAutomation: () => automationMonitor.current?.refresh(),
      setRequests: store.setRequests,
      // Callers use the returned request list; the schedule refreshes alongside.
      reloadRequests: async () => (await Promise.all([store.reloadRequests(), reloadSchedule()]))[0],
      createRequest: (values, submissionKey) => store.createRequest(values, submissionKey),
      recoverRequest: (receipt, values) => store.recoverRequest(receipt, values),
      completeRecovery: (importId) => store.completeRecovery(importId),
      updateRequest: (request, values) => store.updateRequest(request, values),
      markRequestReady: (request, confirmation) => store.markRequestReady(request, confirmation),
      retrySourcePdf: (id) => store.retrySourcePdf(id),
      proposalDrafts, setProposalDrafts,
      technicians: toPlanningTechnicians(schedule.roster),
      storedTravelMinutes: travelEstimatesToMinutes(schedule.travelEstimates),
      storedRoutesMinutes: travelEstimatesToMinutes(schedule.travelEstimates.filter((row) => row.source === 'ROUTES_API')),
      storedTravelDetails: travelEstimateDetails(schedule.travelEstimates),
      manualTravelChecks: manualTravelChecks(schedule.travelEstimates),
      travelTrafficMode: schedule.travelTrafficMode,
      distanceBands: schedule.distanceBands,
      travelChecks: schedule.travelChecks ?? [],
      // Cancel proposal shows only in test mode (cancelling a visit is live since the Reschedule block).
      testMode: schedule.testMode === true,
      // US holidays Valtrim closes: shown in Calendar, not business days.
      holidays: schedule.holidays ?? [],
      estimateTravel: estimateCustomerServiceTravel,
      estimateNearby: estimateCustomerServiceNearby,
      scheduleError,
      // Registering may close a proposal whose days all passed before failing, so the
      // schedule reloads after a failure too.
      registerAppointment: async (payload) => {
        try {
          return await afterScheduleChange(await registerCustomerServiceAppointment(payload))
        } catch (error) {
          await Promise.all([store.reloadRequests(), reloadSchedule()]).catch(() => {})
          throw error
        }
      },
      // Reschedule block (27 Nov 2026). A refused move may come from a schedule that changed,
      // so the schedule reloads after a failure too.
      rescheduleVisit: async (payload) => {
        try {
          return await afterScheduleChange(await rescheduleCustomerServiceVisit(payload))
        } catch (error) {
          await Promise.all([store.reloadRequests(), reloadSchedule()]).catch(() => {})
          throw error
        }
      },
      cancelVisit: async (payload) => afterScheduleChange(await cancelCustomerServiceVisit(payload)),
      closeRequest: async (payload) => afterScheduleChange(await closeCustomerServiceRequest(payload)),
      // A refused invitation closes its proposal on the server, which still changes the
      // request, so the schedule reloads after a failure too.
      sendProposal: async (payload) => {
        try {
          return await afterScheduleChange(await sendCustomerServiceProposal(payload))
        } catch (error) {
          await Promise.all([store.reloadRequests(), reloadSchedule()]).catch(() => {})
          throw error
        }
      },
      answerProposal: async (payload) => afterScheduleChange(await answerCustomerServiceProposal(payload)),
      cancelProposal: async (payload) => afterScheduleChange(await cancelCustomerServiceProposal(payload)),
      markBuilderContacted: async (proposalId) => afterScheduleChange(await markProposalBuilderContacted(proposalId)),
    }
  }, [state, store, proposalDrafts, emailAutomation, emailAutomationError, automationHealth, schedule, scheduleError,
    reloadSchedule])
  return (
    <CustomerServicePrototypeContext.Provider value={value}>
      {children}
    </CustomerServicePrototypeContext.Provider>
  )
}
