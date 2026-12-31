import { useState } from 'react'

import { useBuilderDrawSchedules } from '../../builder-draw-schedules/context/useBuilderDrawSchedules.js'
import { getBuilderDateConfiguration } from '../../builders/data/builders.js'
import { useBuilders } from '../../builders/context/useBuilders.js'
import { findJobBuilder } from '../../calendar/components/calendarSchedulerUtils.js'
import { useProductionActivities } from '../../calendar/context/useProductionActivities.js'
import { calendarEventSchema } from '../../calendar/schemas/calendarEventSchema.js'
import { noticeItems } from '../../calendar/utils/dateNotice.js'
import { applyHyphenDates } from '../../calendar/utils/hyphenDates.js'
import { toSetStatusRpc } from '../../change-orders/services/changeOrderRecord.js'
import { setChangeOrderStatus } from '../../change-orders/services/changeOrderRepository.js'
import { createHyphenExtras, dismissHyphenExtra } from '../../change-orders/services/hyphenExtrasRepository.js'
import { toCreateExtrasPayload } from '../../change-orders/utils/hyphenExtras.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { createPhaseByLotSchema } from '../../sequence-sheets/schemas/phaseByLotSchema.js'
import { calendarChangeMessage } from '../../sequence-sheets/utils/lotsOnCalendar.js'
import { useToast } from '../../../components/common/Toasts'
import { formatDay } from '../../../utils/format.js'
import { ACTION } from '../services/hyphenActivity.js'
import { describeOptionChanges, describeSeen, finishedOrders, optionForms } from '../services/hyphenApprovals.js'
import { CHANGE_KINDS } from '../services/hyphenChanges.js'
import { acknowledgeHyphen } from '../services/hyphenOperationRepository.js'
import { approveHyphenMessages, assignHyphenAccount, assignHyphenSubdivisionJob, relinkSheetOrders } from '../services/hyphenOrdersRepository.js'

const groupBy = (rows, key) => rows.reduce((groups, row) => groups.set(key(row), [...(groups.get(key(row)) ?? []), row]), new Map())

/**
 * Saves what a person approved, each kind with the function its own screen uses. What fails stays on the list with its
 * reason, and does not stop the rest. Each thing saved is told in its own notice, as it is saved. `approve(items, choices)`
 * and `skip(items)` return the email a new date asks for, or null.
 */
export function useHyphenApproval({ approvals, jobs, today, reload }) {
  const { saveSequenceSheetPhase, saveLotAddress, createPlanOption, savePlanOptionPrice, refreshJob } = useJobs()
  const { saveProductionActivity } = useProductionActivities()
  const { jobBillingSetupVersions } = useBuilderDrawSchedules()
  const { builders } = useBuilders()
  const toast = useToast()
  const [busy, setBusy] = useState(false)

  const saveOptions = async (jobId, items) => {
    let job = jobs.find((candidate) => candidate.id === jobId)
    const edits = []
    const created = new Map()
    try {
      for (const { save } of items) {
        if (save.action !== ACTION.CREATE) {
          edits.push(save)
          continue
        }
        const key = `${save.planId}|${save.code}`
        let option = created.get(key)
        if (option && Math.round(option.price * 100) !== Math.round(save.price * 100)) {
          throw new Error(`${save.code} comes with two prices for the same Plan. Approve one Lot first.`)
        }
        if (!option) {
          const { id } = await createPlanOption(jobId, save.planId, { code: save.code, description: save.name || save.code })
          option = { id, code: save.code, description: save.name, isActive: true, price: save.price }
          created.set(key, option)
          await savePlanOptionPrice(jobId, save.planId, id, save.price)
          job = { ...job, sequenceSheet: { ...job.sequenceSheet, plans: job.sequenceSheet.plans.map((plan) => (plan.id === save.planId ? { ...plan, options: [...(plan.options ?? []), option] } : plan)) } }
        }
        edits.push({ ...save, optionId: option.id })
      }
      const utilityRequired = Boolean(jobBillingSetupVersions.find((version) => String(version.id) === String(job.billingSetupVersionId))?.utilityBuilding)
      // Every Phase is checked before the first one is saved, with the rules of the Phase form.
      const checked = optionForms(job.sequenceSheet.phases, edits).map(({ phase, form }) => {
        const result = createPhaseByLotSchema(job, phase.id, utilityRequired).safeParse(form)
        if (!result.success) throw new Error(result.error.issues[0].message)
        return { phase, form: result.data }
      })
      for (const { phase, form } of checked) {
        const saved = await saveSequenceSheetPhase(job.id, phase.id, form, { openedPhase: phase, calendarConfirmed: true })
        // Told Phase by Phase: if the next one fails, this one is saved all the same.
        const inPhase = new Set(phase.lots.map((lot) => String(lot.id)))
        for (const text of describeOptionChanges(items.filter((item) => inPhase.has(String(item.save.lotId))))) toast(text)
        toast(calendarChangeMessage(saved.calendar).trim())
      }
    } finally {
      await refreshJob(jobId).catch(() => {})
    }
  }

  const saveJob = async ({ save, group }, { jobId }) => {
    const job = jobs.find((candidate) => candidate.id === jobId)
    if (Number(job.builderId) !== Number(save.builderId)) {
      // A builder with several companies: the account follows the Job, unless other Jobs already came with it.
      if (save.otherJobs) throw new Error(`Job ${job.code} belongs to another Builder than the other Jobs of this Hyphen account.`)
      await assignHyphenAccount(save.accountNumber, Number(job.builderId))
    }
    await assignHyphenSubdivisionJob(save.accountNumber, save.subdivision, Number(jobId))
    return `${group.title} is tied to Job ${job.code}. Its orders are now in their sections.`
  }

  const saveDates = async (items) => {
    const { group } = items[0].save
    const picked = items.map((item) => item.save.item)
    const configuration = getBuilderDateConfiguration(findJobBuilder(jobs.find((job) => job.id === group.jobId), builders))
    const moved = applyHyphenDates(group.draft, picked, { configuration, today })
    const result = calendarEventSchema.safeParse(moved)
    if (!result.success) throw new Error(result.error.issues[0].message)
    await saveProductionActivity(result.data)
    for (const item of items) {
      toast(`${item.group.title}, ${item.row.title}: ${item.code} moved to ${formatDay(item.save.item.to, { style: 'monthDay' })}.${item.after ? ` ${item.after}.` : ''}`)
    }
    return {
      notice: { activityId: group.activityId, items: noticeItems(group.draft, moved, picked.map((item) => item.scheduleId)) },
    }
  }

  /** What leaves the list: the orders with nothing else to approve, and what they changed elsewhere. */
  const finish = async (done) => {
    const ids = new Set(done.map((item) => item.id))
    const orderIds = finishedOrders(approvals.items, ids)
    const changes = done.flatMap((item) => item.changes ?? []).filter((change) => orderIds.includes(change.orderId))
    const keys = (kind) => [...new Set(changes.filter((change) => !change.seen.includes(kind)
      && (kind === CHANGE_KINDS.billing ? change.packages.length > 0 : change.dates.some((date) => date >= today))).map((change) => change.key))]
    for (const kind of Object.values(CHANGE_KINDS)) if (keys(kind).length > 0) await acknowledgeHyphen(kind, keys(kind))
    await approveHyphenMessages(orderIds.flatMap(approvals.messageIdsOf))
  }

  const run = async (units) => {
    setBusy(true)
    const done = []
    let notice = null
    for (const { items, work } of units) {
      try {
        const result = await work()
        done.push(...items)
        if (typeof result === 'string') toast(result)
        else if (result?.notice) notice = result.notice
      } catch (error) {
        const [{ group, row }] = items
        toast(`${group.title}, ${row.title}: not saved, and still on the list. ${error.message}`, 'error')
      }
    }
    return { done, notice }
  }

  const close = async ({ done, notice }, told) => {
    try {
      await finish(done)
      for (const text of told) toast(text)
    } catch (error) {
      toast(`It could not be marked as approved. ${error.message}`, 'error')
    }
    reload()
    setBusy(false)
    return notice
  }

  const approve = async (items, choices = {}) => {
    const of = (kind) => items.filter((item) => item.kind === kind)
    const units = []
    const changing = of('option').filter((item) => ![ACTION.NONE, ACTION.LOOK].includes(item.save.action))
    for (const [jobId, mine] of groupBy(changing, (item) => item.save.jobId)) units.push({ items: mine, work: () => saveOptions(jobId, mine) })
    for (const item of of('extra')) {
      units.push({
        items: [item],
        work: async () => {
          const [result] = await createHyphenExtras(toCreateExtrasPayload([item.save.order]))
          // Created as Pending. If this next step fails it stays here, to approve.
          await setChangeOrderStatus(toSetStatusRpc(result.change_order_id, 'APPROVED'))
          return `${item.group.title}, ${item.row.title}: ${result.number} created and approved.`
        },
      })
    }
    for (const item of of('finished')) {
      units.push({ items: [item], work: async () => { await setChangeOrderStatus(toSetStatusRpc(item.save.changeOrderId, 'APPROVED')); return `${item.group.title}, ${item.row.title}: ${item.save.number} approved.` } })
    }
    for (const [, mine] of groupBy(of('date'), (item) => item.save.group.activityId)) units.push({ items: mine, work: () => saveDates(mine) })
    for (const item of of('job')) units.push({ items: [item], work: () => saveJob(item, choices[item.id]) })
    for (const item of of('lot')) {
      units.push({
        items: [item],
        work: async () => {
          const { jobId, lot } = choices[item.id]
          await saveLotAddress(jobId, lot.phaseId, lot.id, item.save.address)
          return `Lot ${lot.lotNumber}: address ${item.row.title} saved in the Sequence Sheet.`
        },
      })
    }
    const seen = [...of('seen'), ...of('option').filter((item) => !changing.includes(item))]
    if (seen.length > 0) units.push({ items: seen, work: async () => null })
    const result = await run(units)
    if (of('lot').length > 0) await relinkSheetOrders().catch(() => {})
    return close(result, describeSeen(seen))
  }

  /** Leaves everything as it is in Valtrim, and takes these off the list. */
  const skip = async (items) => {
    const result = await run(items.map((item) => ({
      items: [item],
      work: async () => {
        if (item.kind === 'extra') await dismissHyphenExtra(item.save.order.orderId, true)
        if (item.kind === 'date') await acknowledgeHyphen('DATE', [item.save.item.key])
        return null
      },
    })))
    return close(result, [...new Set(result.done.map((item) => `${item.group.title}, ${item.row.title}: left as it is. Nothing was saved.`))])
  }

  /** New Lots are saved by their own form; their orders are approved with them. */
  const approveOrders = async (orderIds) => {
    try {
      await approveHyphenMessages(orderIds.flatMap(approvals.messageIdsOf))
    } finally {
      reload()
    }
  }

  return { approve, skip, approveOrders, busy }
}
