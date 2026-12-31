import { useBuilderDrawSchedules } from '../../builder-draw-schedules/context/useBuilderDrawSchedules.js'
import { useDrawInvoicePackages } from '../../draw-invoice/context/useDrawInvoicePackages.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { addReviewedPlanOption } from '../../jobs/services/jobPlansRepository.js'
import { describePriceMoves } from '../../plan-pricing/utils/phasePriceChanges.js'
import { createPhaseByLotSchema } from '../../sequence-sheets/schemas/phaseByLotSchema.js'
import { calendarChangeMessage } from '../../sequence-sheets/utils/lotsOnCalendar.js'
import { useToast } from '../../../components/common/Toasts'
import { formatMoney } from '../../../utils/format.js'
import { ACTION } from '../services/hyphenActivity.js'
import { describeOptionChanges, optionForms } from '../services/hyphenApprovals.js'
import { takeBuilderPrices } from '../services/hyphenOrdersRepository.js'

/**
 * Saves approved Options in the Lots of one Job, with the function and the rules of the Phase form. `items`:
 * [{ save, group: { title }, row: { key, title } }], as hyphenApprovals makes them. With `save.takePrice` the
 * price of the builder becomes the one of its Plan, and the Lot takes it. Tells what it saved. `onPriced(jobId, prices)`: to
 * ask what to do with the Phases that have the old price, as Plan Pricing does (useOlderPhasesOffer).
 */
export function useSaveLotOptions(jobs, onPriced) {
  const { saveSequenceSheetPhase, refreshJob } = useJobs()
  const { refreshDrawInvoicePackages } = useDrawInvoicePackages()
  const { jobBillingSetupVersions } = useBuilderDrawSchedules()
  const toast = useToast()

  return async (jobId, items) => {
    let job = jobs.find((candidate) => candidate.id === jobId)
    const edits = []
    const inLots = items.filter(({ save }) => save.action !== ACTION.PRICE)
    const created = new Map()
    try {
      for (const { save } of inLots) {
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
          const id = await addReviewedPlanOption(save.planId, { code: save.code, description: save.name || save.code, price: Math.round(save.price * 100) / 100 })
          option = { id, code: save.code, description: save.name, isActive: true, price: save.price }
          created.set(key, option)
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
        for (const text of describeOptionChanges(inLots.filter((item) => inPhase.has(String(item.save.lotId))))) toast(text)
        toast(calendarChangeMessage(saved.calendar).trim())
      }
      const priced = items.filter(({ save }) => save.takePrice)
      if (priced.length > 0) {
        const answer = await takeBuilderPrices(priced.map(({ save }) => ({
          lotId: save.lotId, optionId: save.optionId, price: save.prices.builder,
          // One just added has the price the database gave it.
          from: save.action === ACTION.PRICE ? save.prices.valtrim : null,
        })))
        const kept = new Set(answer.kept.map((item) => `${item.lot_id}|${item.option_id}`))
        const prices = new Map()
        for (const { group, row, code, save } of priced) {
          const plan = job.sequenceSheet.plans.find((candidate) => candidate.id === save.planId)
          const stays = kept.has(`${save.lotId}|${save.optionId}`)
          toast(stays
            ? `${group.title}, ${row.title}: ${code} is now ${formatMoney(save.prices.builder)} in Plan ${plan.code}. The Lot keeps its price: a Draft Package of it has a generated Release or Payment Schedule, which has to be removed first.`
            : `${group.title}, ${row.title}: ${code} is now ${formatMoney(save.prices.builder)} on this Lot and in Plan ${plan.code}, the price of the builder.`)
          const price = prices.get(save.optionId) ?? { planId: save.planId, optionId: save.optionId, code, price: save.prices.builder, lotIds: [] }
          prices.set(save.optionId, { ...price, lotIds: stays ? price.lotIds : [...price.lotIds, save.lotId] })
        }
        toast(describePriceMoves(answer).join(' '))
        if (answer.packages.length > 0) refreshDrawInvoicePackages().catch(() => {})
        onPriced?.(jobId, [...prices.values()])
      }
    } finally {
      await refreshJob(jobId).catch(() => {})
    }
  }
}
