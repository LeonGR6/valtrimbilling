import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../../auth/context/useAuth.js'
import { useBuilders } from '../../builders/context/useBuilders.js'
import {
  createJob as createJobRecord,
  deactivateJob as deactivateJobRecord,
  getJob as getJobRecord,
  listJobs,
  updateJob as updateJobRecord,
} from '../services/jobsRepository.js'
import {
  createJobCommunityAlias,
  deleteJobCommunityAlias,
} from '../services/jobCommunityAliasesRepository.js'
import {
  applyPlanOptionChanges as applyPlanOptionChangesRecord,
  createJobPlan as createJobPlanRecord,
  createPlanOption as createPlanOptionRecord,
  createPlanOptions as createPlanOptionsRecord,
  deactivateJobPlan as deactivateJobPlanRecord,
  deactivatePlanOption as deactivatePlanOptionRecord,
  listJobPlans,
  reorderJobPlans as reorderJobPlansRecord,
  saveJobPlanPrice as saveJobPlanPriceRecord,
  saveJobPrices as saveJobPricesRecord,
  savePlanOptionPrice as savePlanOptionPriceRecord,
  updateJobPlan as updateJobPlanRecord,
  updatePlanOption as updatePlanOptionRecord,
} from '../services/jobPlansRepository.js'
import {
  applyJobPriceChanges,
  mergeJobPlanRecord,
  mergePlanOptionRecord,
} from '../services/jobPlanRecord.js'
import {
  deactivateSequenceSheetPhase as deactivateSequenceSheetPhaseRecord,
  listSequenceSheetPhases,
  saveLotAddress as saveLotAddressRecord,
  saveSequenceSheetPhase as saveSequenceSheetPhaseRecord,
} from '../../sequence-sheets/services/sequenceSheetsRepository.js'
import { sortOptionsByCode } from '../../../utils/optionOrder.js'
import { JobsContext } from './jobsContext.js'
import { PLANNING_ROLES, canWork, rolesOf } from '../../auth/authorization/roleAccess.js'

function sortJobs(jobs) {
  return [...jobs].sort((left, right) => left.code.localeCompare(right.code))
}

function updateJobPlans(job, updatePlans) {
  return {
    ...job,
    sequenceSheet: {
      ...job.sequenceSheet,
      plans: updatePlans(job.sequenceSheet?.plans ?? []),
    },
  }
}

function updateJobPhases(job, updatePhases) {
  return {
    ...job,
    sequenceSheet: {
      ...job.sequenceSheet,
      phases: updatePhases(job.sequenceSheet?.phases ?? []),
    },
  }
}

export function JobsProvider({ children }) {
  const { profile } = useAuth()
  const { builders } = useBuilders()
  const [jobRecords, setJobRecords] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  // When the Phases on screen were read, and how many were saved since (see refreshPhasesOlderThan).
  const phasesReadAt = useRef(0)
  const phaseWrites = useRef(0)
  const jobIdsRef = useRef([])
  const canManageJobs = canWork(rolesOf(profile), PLANNING_ROLES)
  // Customer Service coordinators save the other names of a community (26 Nov 2026).
  const canManageCommunityAliases = canWork(rolesOf(profile), ['ADMIN', 'CUSTOMER_SERVICE', 'PROJECT_MANAGEMENT'])
  const buildersById = useMemo(
    () => new Map(builders.map((builder) => [String(builder.id), builder])),
    [builders],
  )
  const jobs = useMemo(
    () => jobRecords.map((job) => ({
      ...job,
      builder: buildersById.get(String(job.builderId))?.name ?? job.builder ?? '',
    })),
    [buildersById, jobRecords],
  )

  useEffect(() => {
    jobIdsRef.current = jobRecords.map(({ id }) => id)
  }, [jobRecords])

  const refreshJobs = useCallback(async () => {
    if (!profile?.id) {
      setJobRecords([])
      setError(null)
      return []
    }

    setLoading(true)
    try {
      const records = await listJobs()
      const jobIds = records.map(({ id }) => id)
      const [plansByJob, phasesByJob] = await Promise.all([
        listJobPlans(jobIds),
        listSequenceSheetPhases(jobIds),
      ])
      const recordsWithPlans = records.map((job) => ({
        ...job,
        sequenceSheet: {
          ...job.sequenceSheet,
          plans: plansByJob.get(job.id) ?? [],
          phases: phasesByJob.get(job.id) ?? [],
        },
      }))
      setJobRecords(recordsWithPlans)
      phasesReadAt.current = Date.now()
      setError(null)
      return recordsWithPlans
    } catch (loadError) {
      setError(loadError.message)
      throw loadError
    } finally {
      setLoading(false)
    }
  }, [profile?.id])

  // Reads one Job again (its record, Plans and Phases) and leaves the other Jobs as they are. A page
  // that knows which Job changed uses this instead of refreshJobs, which reads the Plans and Options of
  // every Job (tens of thousands of rows) and so is for the screens that do not know.
  const refreshJob = useCallback(async (jobId) => {
    if (!profile?.id) return null
    const id = Number(jobId)

    try {
      const [record, plansByJob, phasesByJob] = await Promise.all([
        getJobRecord(id),
        listJobPlans([id]),
        listSequenceSheetPhases([id]),
      ])
      if (!record) {
        setJobRecords((current) => current.filter((job) => job.id !== id))
        return null
      }

      const fresh = {
        ...record,
        sequenceSheet: {
          ...record.sequenceSheet,
          plans: plansByJob.get(id) ?? [],
          phases: phasesByJob.get(id) ?? [],
        },
      }
      setJobRecords((current) => sortJobs(
        current.some((job) => job.id === id)
          ? current.map((job) => (job.id === id ? fresh : job))
          : [fresh, ...current],
      ))
      setError(null)
      return fresh
    } catch (loadError) {
      setError(loadError.message)
      throw loadError
    }
  }, [profile?.id])

  useEffect(() => {
    if (!profile?.id) {
      // Authentication is the source of truth for clearing tenant data.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setJobRecords([])
      setError(null)
      setLoading(false)
      return undefined
    }

    refreshJobs().catch(() => {})
    return undefined
  }, [profile?.id, refreshJobs])

  const createJob = useCallback(async (job) => {
    const created = await createJobRecord(job)
    setJobRecords((current) => sortJobs([created, ...current]))
    setError(null)
    return created
  }, [])

  const updateJob = useCallback(async (jobId, job) => {
    const updated = await updateJobRecord(jobId, job)
    setJobRecords((current) => sortJobs(current.map((item) => (
      item.id === jobId
        ? { ...item, ...updated, sequenceSheet: item.sequenceSheet }
        : item
    ))))
    setError(null)
    return updated
  }, [])

  const deactivateJob = useCallback(async (jobId) => {
    const updated = await deactivateJobRecord(jobId)
    setJobRecords((current) => current.map((item) => (
      item.id === jobId
        ? { ...item, ...updated, sequenceSheet: item.sequenceSheet }
        : item
    )))
    setError(null)
    return updated
  }, [])

  const addCommunityAlias = useCallback(async ({ jobId, builderId, alias, aliasKey }) => {
    const created = await createJobCommunityAlias({ jobId, builderId, alias, aliasKey })
    setJobRecords((current) => current.map((job) => (
      String(job.id) === String(jobId)
        ? {
            ...job,
            communityAliases: [...(job.communityAliases ?? []), created]
              .sort((left, right) => left.alias.localeCompare(right.alias)),
          }
        : job
    )))
    return created
  }, [])

  const removeCommunityAlias = useCallback(async (jobId, aliasId) => {
    await deleteJobCommunityAlias(aliasId)
    setJobRecords((current) => current.map((job) => (
      String(job.id) === String(jobId)
        ? { ...job, communityAliases: (job.communityAliases ?? []).filter((entry) => entry.id !== aliasId) }
        : job
    )))
  }, [])

  const createJobPlan = useCallback(async (jobId, plan) => {
    const { restored = false, ...created } = await createJobPlanRecord(jobId, plan)
    setJobRecords((current) => current.map((job) => (
      job.id === jobId
        ? updateJobPlans(job, (plans) => [...plans, created])
        : job
    )))
    setError(null)
    return { ...created, restored }
  }, [])

  // Saves the whole grid in one go, then reads the Job's Plans again: Plans may have been created,
  // renamed, brought back or deleted, so the list on screen is not worked out from what was sent.
  const applyPlanOptionChanges = useCallback(async (jobId, changes) => {
    const reloadPlans = async () => {
      const reloaded = await listJobPlans([jobId])
      const reloadedPlans = reloaded.get(Number(jobId)) ?? []
      setJobRecords((current) => current.map((job) => (
        job.id === jobId ? updateJobPlans(job, () => reloadedPlans) : job
      )))
      return reloadedPlans
    }

    let result
    try {
      result = await applyPlanOptionChangesRecord(jobId, changes)
    } catch (failure) {
      // A big save goes in several requests: the ones before the failure are saved, so show them.
      if (failure.savedBatches > 0) await reloadPlans().catch(() => {})
      throw failure
    }
    const savedPlans = await reloadPlans()
    setError(null)
    return { ...result, savedPlans }
  }, [])

  const updateJobPlan = useCallback(async (jobId, planId, plan) => {
    const updated = await updateJobPlanRecord(planId, { ...plan, jobId })
    setJobRecords((current) => current.map((job) => (
      job.id === jobId
        ? updateJobPlans(job, (plans) => plans.map((currentPlan) => (
            currentPlan.id === planId
              ? mergeJobPlanRecord(currentPlan, updated)
              : currentPlan
          )))
        : job
    )))
    setError(null)
    return updated
  }, [])

  const deactivateJobPlan = useCallback(async (jobId, planId) => {
    await deactivateJobPlanRecord(planId)
    setJobRecords((current) => current.map((job) => (
      job.id === jobId
        ? updateJobPlans(
            job,
            (plans) => plans.filter((plan) => plan.id !== planId),
          )
        : job
    )))
    setError(null)
  }, [])

  // Moves the list on screen first and puts it back if saving fails.
  const reorderJobPlans = useCallback(async (jobId, planIds) => {
    const byId = (plans) => planIds.map((id) => plans.find((plan) => plan.id === id))
    let previousPlans = null

    setJobRecords((current) => current.map((job) => {
      if (job.id !== jobId) return job
      previousPlans = job.sequenceSheet?.plans ?? []
      return updateJobPlans(job, (plans) => (
        plans.length === planIds.length && planIds.every((id) => plans.some((plan) => plan.id === id))
          ? byId(plans)
          : plans
      ))
    }))

    try {
      await reorderJobPlansRecord(jobId, planIds)
      setError(null)
    } catch (reorderError) {
      setJobRecords((current) => current.map((job) => (
        job.id === jobId && previousPlans
          ? updateJobPlans(job, () => previousPlans)
          : job
      )))
      throw reorderError
    }
  }, [])

  const createPlanOption = useCallback(async (jobId, planId, option) => {
    const created = await createPlanOptionRecord(planId, option)
    setJobRecords((current) => current.map((job) => (
      job.id === jobId
        ? updateJobPlans(job, (plans) => plans.map((plan) => (
            plan.id === planId
              ? { ...plan, options: sortOptionsByCode([...(plan.options ?? []), created]) }
              : plan
          )))
        : job
    )))
    setError(null)
    return created
  }, [])

  const createPlanOptions = useCallback(async (jobId, planId, options) => {
    const created = await createPlanOptionsRecord(planId, options)
    setJobRecords((current) => current.map((job) => (
      job.id === jobId
        ? updateJobPlans(job, (plans) => plans.map((plan) => (
            plan.id === planId
              ? { ...plan, options: sortOptionsByCode([...(plan.options ?? []), ...created]) }
              : plan
          )))
        : job
    )))
    setError(null)
    return created
  }, [])

  const updatePlanOption = useCallback(async (
    jobId,
    planId,
    optionId,
    option,
  ) => {
    const updated = await updatePlanOptionRecord(optionId, { ...option, planId })
    setJobRecords((current) => current.map((job) => (
      job.id === jobId
        ? updateJobPlans(job, (plans) => plans.map((plan) => (
            plan.id === planId
              ? {
                  ...plan,
                  // Editing the code moves the Option to its place in the list.
                  options: sortOptionsByCode((plan.options ?? []).map((currentOption) => (
                    currentOption.id === optionId
                      ? mergePlanOptionRecord(currentOption, updated)
                      : currentOption
                  ))),
                }
              : plan
          )))
        : job
    )))
    setError(null)
    return updated
  }, [])

  const deactivatePlanOption = useCallback(async (
    jobId,
    planId,
    optionId,
  ) => {
    await deactivatePlanOptionRecord(optionId)
    setJobRecords((current) => current.map((job) => (
      job.id === jobId
        ? updateJobPlans(job, (plans) => plans.map((plan) => (
            plan.id === planId
              ? {
                  ...plan,
                  options: (plan.options ?? []).filter(
                    (option) => option.id !== optionId,
                  ),
                }
              : plan
          )))
        : job
    )))
    setError(null)
  }, [])

  const saveJobPlanPrice = useCallback(async (
    jobId,
    planId,
    basePrice,
    hardwarePrice,
  ) => {
    const saved = await saveJobPlanPriceRecord(
      planId,
      basePrice,
      hardwarePrice,
    )
    setJobRecords((current) => current.map((job) => (
      job.id === jobId
        ? updateJobPlans(job, (plans) => plans.map((plan) => (
            plan.id === planId ? { ...plan, ...saved } : plan
          )))
        : job
    )))
    setError(null)
    return saved
  }, [])

  const savePlanOptionPrice = useCallback(async (
    jobId,
    planId,
    optionId,
    price,
    notApplicable = false,
  ) => {
    const saved = await savePlanOptionPriceRecord(optionId, price, notApplicable)
    setJobRecords((current) => current.map((job) => (
      job.id === jobId
        ? updateJobPlans(job, (plans) => plans.map((plan) => (
            plan.id === planId
              ? {
                  ...plan,
                  options: (plan.options ?? []).map((option) => (
                    option.id === optionId ? { ...option, ...saved } : option
                  )),
                }
              : plan
          )))
        : job
    )))
    setError(null)
    return saved
  }, [])

  // Every changed price of the sheet is saved in one request, and the Job changes once.
  const saveJobPrices = useCallback(async (jobId, changes) => {
    await saveJobPricesRecord(jobId, changes)
    setJobRecords((current) => current.map((job) => (
      job.id === jobId
        ? updateJobPlans(job, (plans) => applyJobPriceChanges(plans, changes))
        : job
    )))
    setError(null)
  }, [])

  const saveSequenceSheetPhase = useCallback(async (
    jobId,
    phaseId,
    phase,
    options,
  ) => {
    const result = await saveSequenceSheetPhaseRecord(jobId, phaseId, phase, options)
    const { phase: saved } = result
    phaseWrites.current += 1
    setJobRecords((current) => current.map((job) => (
      job.id === jobId
        ? updateJobPhases(job, (phases) => {
            const phaseExists = phases.some((candidate) => candidate.id === saved.id)
            return phaseExists
              ? phases.map((candidate) => (
                  candidate.id === saved.id ? saved : candidate
                ))
              : [...phases, saved]
          })
        : job
    )))
    setError(null)
    return result
  }, [])

  // A contact was deactivated and its active Jobs went to others: { superintendentId: 12, estimatorId: null }.
  const replaceJobContact = useCallback((contactId, idsByField) => {
    setJobRecords((current) => current.map((job) => {
      const moved = Object.entries(idsByField).filter(([field]) => String(job[field]) === String(contactId))
      return job.isActive && moved.length > 0 ? { ...job, ...Object.fromEntries(moved) } : job
    }))
  }, [])

  // The Phases of one Job, read again.
  const refreshJobPhases = useCallback(async (jobId) => {
    const phases = (await listSequenceSheetPhases([jobId])).get(Number(jobId)) ?? []
    setJobRecords((current) => current.map((job) => (
      job.id === jobId ? updateJobPhases(job, () => phases) : job
    )))
    return phases
  }, [])

  // The Phases of every Job when the ones on screen are older than that, without a loading state.
  // Something saved while they were being read is newer than them, so then they are not used.
  const refreshPhasesOlderThan = useCallback(async (maxAge) => {
    if (!phasesReadAt.current || Date.now() - phasesReadAt.current < maxAge) return
    const readBefore = phasesReadAt.current
    const writes = phaseWrites.current
    phasesReadAt.current = Date.now()
    try {
      const phasesByJob = await listSequenceSheetPhases(jobIdsRef.current)
      if (writes !== phaseWrites.current) return
      setJobRecords((current) => current.map((job) => (
        jobIdsRef.current.includes(job.id) ? updateJobPhases(job, () => phasesByJob.get(job.id) ?? []) : job
      )))
    } catch {
      phasesReadAt.current = readBefore
    }
  }, [])

  // The address of one Lot; only that Lot changes in memory.
  const saveLotAddress = useCallback(async (jobId, phaseId, lotId, address) => {
    const saved = await saveLotAddressRecord(lotId, address)
    phaseWrites.current += 1
    setJobRecords((current) => current.map((job) => (
      job.id === jobId
        ? updateJobPhases(job, (phases) => phases.map((phase) => (
            phase.id === phaseId
              ? {
                  ...phase,
                  lots: (phase.lots ?? []).map((lot) => (
                    lot.id === lotId ? { ...lot, address: saved } : lot
                  )),
                }
              : phase
          )))
        : job
    )))
    return saved
  }, [])

  const deactivateSequenceSheetPhase = useCallback(async (jobId, phaseId) => {
    await deactivateSequenceSheetPhaseRecord(phaseId)
    setJobRecords((current) => current.map((job) => (
      job.id === jobId
        ? updateJobPhases(
            job,
            (phases) => phases.filter((phase) => phase.id !== phaseId),
          )
        : job
    )))
    setError(null)
  }, [])

  const value = useMemo(() => ({
    jobs,
    loading,
    error,
    canManageJobs,
    canManageCommunityAliases,
    refreshJobs,
    refreshJob,
    refreshJobPhases,
    refreshPhasesOlderThan,
    replaceJobContact,
    createJob,
    addCommunityAlias,
    removeCommunityAlias,
    updateJob,
    deactivateJob,
    createJobPlan,
    applyPlanOptionChanges,
    updateJobPlan,
    deactivateJobPlan,
    reorderJobPlans,
    createPlanOption,
    createPlanOptions,
    updatePlanOption,
    deactivatePlanOption,
    saveJobPlanPrice,
    saveJobPrices,
    savePlanOptionPrice,
    saveSequenceSheetPhase,
    saveLotAddress,
    deactivateSequenceSheetPhase,
  }), [
    applyPlanOptionChanges,
    addCommunityAlias,
    canManageCommunityAliases,
    canManageJobs,
    createJobPlan,
    createPlanOption,
    createPlanOptions,
    createJob,
    deactivateJobPlan,
    deactivatePlanOption,
    deactivateJob,
    error,
    jobs,
    loading,
    refreshJob,
    refreshJobPhases,
    refreshJobs,
    refreshPhasesOlderThan,
    reorderJobPlans,
    replaceJobContact,
    removeCommunityAlias,
    saveJobPlanPrice,
    saveJobPrices,
    savePlanOptionPrice,
    saveSequenceSheetPhase,
    saveLotAddress,
    deactivateSequenceSheetPhase,
    updateJobPlan,
    updatePlanOption,
    updateJob,
  ])

  return <JobsContext.Provider value={value}>{children}</JobsContext.Provider>
}
