import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../../auth/context/useAuth.js'
import { SCHEDULING_ROLES, canWork } from '../../auth/authorization/roleAccess.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { createProductionCalendarEvents } from '../data/calendarEvents.js'
import {
  cancelProductionActivity as cancelProductionActivityRecord,
  listProductionActivities,
  saveProductionActivity as saveProductionActivityRecord,
} from '../services/productionActivitiesRepository.js'
import { toProductionActivityDraft } from '../services/productionActivityRecord.js'
import { ProductionActivitiesContext } from './productionActivitiesContext.js'

function createActivityEvents(activity, jobs) {
  const draft = toProductionActivityDraft(activity, jobs)
  return draft
    ? createProductionCalendarEvents(draft, `production-${activity.id}`, activity.id)
    : []
}

export function ProductionActivitiesProvider({ children }) {
  const { profile } = useAuth()
  const { jobs } = useJobs()
  const [activityRecords, setActivityRecords] = useState([])
  const [loading, setLoading] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState(null)
  // When the activities on screen were read.
  const loadedAt = useRef(0)
  const writes = useRef(0)
  const canManageProductionActivities = canWork(profile?.roles, SCHEDULING_ROLES)

  const events = useMemo(
    () => activityRecords.flatMap((activity) => createActivityEvents(activity, jobs)),
    [activityRecords, jobs],
  )

  const refreshProductionActivities = useCallback(async () => {
    if (!profile?.id) {
      setActivityRecords([])
      setError(null)
      return []
    }

    setLoading(true)
    try {
      const activities = await listProductionActivities()
      setActivityRecords(activities)
      loadedAt.current = Date.now()
      setLoaded(true)
      setError(null)
      return activities
    } catch (loadError) {
      setError(loadError.message)
      throw loadError
    } finally {
      setLoading(false)
    }
  }, [profile?.id])

  // Without a loading state: what is on screen stays until the new activities are in.
  const refreshActivitiesOlderThan = useCallback(async (maxAge) => {
    if (!loadedAt.current || Date.now() - loadedAt.current < maxAge) return
    const before = loadedAt.current
    const writesBefore = writes.current
    loadedAt.current = Date.now()
    try {
      const activities = await listProductionActivities()
      // Something saved while they were being read is newer than them.
      if (writesBefore === writes.current) setActivityRecords(activities)
    } catch {
      loadedAt.current = before
    }
  }, [])

  useEffect(() => {
    if (!profile?.id) {
      // Authentication is the source of truth for clearing tenant data.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setActivityRecords([])
      setLoaded(false)
      setError(null)
      setLoading(false)
      return undefined
    }

    refreshProductionActivities().catch(() => {})
    return undefined
  }, [profile?.id, refreshProductionActivities])

  const saveProductionActivity = useCallback(async (values) => {
    setLoading(true)
    try {
      const { saved, activities, kept } = await saveProductionActivityRecord(values)
      writes.current += 1
      setActivityRecords(activities)
      loadedAt.current = Date.now()
      setError(null)
      return {
        saved,
        kept,
        events: createActivityEvents(saved, jobs),
      }
    } catch (saveError) {
      // The form keeps what was typed; the Calendar behind it shows what the other person saved.
      if (saveError.changedMeanwhile) refreshActivitiesOlderThan(0)
      else setError(saveError.message)
      throw saveError
    } finally {
      setLoading(false)
    }
  }, [jobs, refreshActivitiesOlderThan])

  const cancelProductionActivity = useCallback(async (activityId) => {
    setLoading(true)
    try {
      const { cancelledActivityId, activities } = await cancelProductionActivityRecord(activityId)
      writes.current += 1
      setActivityRecords(activities)
      setError(null)
      return cancelledActivityId
    } catch (cancelError) {
      setError(cancelError.message)
      throw cancelError
    } finally {
      setLoading(false)
    }
  }, [])

  const value = useMemo(() => ({
    activities: activityRecords,
    events,
    loading,
    loaded,
    error,
    canManageProductionActivities,
    refreshProductionActivities,
    refreshActivitiesOlderThan,
    saveProductionActivity,
    cancelProductionActivity,
  }), [
    activityRecords,
    cancelProductionActivity,
    canManageProductionActivities,
    error,
    events,
    loaded,
    loading,
    refreshActivitiesOlderThan,
    refreshProductionActivities,
    saveProductionActivity,
  ])

  return (
    <ProductionActivitiesContext.Provider value={value}>
      {children}
    </ProductionActivitiesContext.Provider>
  )
}
