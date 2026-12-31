import { listCoverageLots } from './coverage.js'

// A builder's PO that changes a Plan ("CO - PLAN 1 LAUNDRY DOOR FROM BIFOLD TO SWING DOOR PH 2 FORWARD"):
// its Extra / CO charges the Lots the PO lists (Specific Lots), and the person can choose instead to charge
// the Plan, now and later (Specific Plan Types), when the builder will not send a PO for each later Lot.

// Words that say the change goes on for later Lots, and a Plan named in a description.
const FORWARD = /\b(?:going\s+forward|moving\s+forward|forward|from\s+now\s+on|all\s+future|future\s+lots|all\s+plan)\b/iu
const PLAN = /\bplans?\s*#?\s*[0-9A-Z]/iu

/**
 * Whether the orders read from a PO (`toPoOrder`) change a Plan and not only some Lots: a line that names a
 * Plan, or a description that names one and says it goes on. Returns `{ text }` (the description that says
 * it, to quote) or null.
 */
export function poPlanHint(orders = []) {
  for (const order of orders) {
    const texts = [order.description, ...(order.lines ?? []).map((line) => line.description)].filter(Boolean)
    const named = (order.lines ?? []).some((line) => String(line.plan ?? '').trim() !== '')
    const told = texts.find((text) => PLAN.test(text) && FORWARD.test(text))
    if (told || (named && texts.some((text) => PLAN.test(text) || FORWARD.test(text)))) {
      return { text: told ?? texts.find((text) => PLAN.test(text) || FORWARD.test(text)) ?? '' }
    }
    if (named) return { text: '' }
  }
  return null
}

/**
 * The Plans of the lines, in the Job's order: `[{ id, code, lots, others }]`. `lines` are the Lot lines (`lots`: how
 * many have the Plan); `places` the lines without a Lot, whose Plan is the one the builder's PO gives the Lot they
 * name ("Lot 45", not on the Sequence Sheet yet; `others`: how many). Only active Plans: a rule needs one.
 */
export function plansOfLines(lines = [], job = null, places = []) {
  const lots = new Map()
  const others = new Map()
  const count = (map, planId) => map.set(String(planId), (map.get(String(planId)) ?? 0) + 1)
  for (const line of lines) if (line.planId) count(lots, line.planId)
  for (const place of places) if (place.planId) count(others, place.planId)
  return (job?.sequenceSheet?.plans ?? [])
    .filter((plan) => plan.isActive !== false && (lots.has(String(plan.id)) || others.has(String(plan.id))))
    .map((plan) => ({
      id: String(plan.id),
      code: plan.code,
      lots: lots.get(String(plan.id)) ?? 0,
      others: others.get(String(plan.id)) ?? 0,
    }))
}

/** "Plan 1", "Plans 1, 3". */
export function planNames(plans = []) {
  return `${plans.length === 1 ? 'Plan' : 'Plans'} ${plans.map((plan) => plan.code).join(', ')}`
}

function mostCommon(values) {
  const counts = new Map()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  let best = ''
  let bestCount = 0
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value
      bestCount = count
    }
  }
  return best
}

/**
 * The form changes that turn an Extra / CO of some Lots into one of their Plans, now and later: the Plans
 * of its Lots and of its lines without a Lot (`places`, the Lots of the PO not on the Sequence Sheet yet), each
 * with the Scope and Amount most of them have. What a Plan already had is kept. The Lots chosen stay saved, so
 * going back to Specific Lots brings them back as they were; the lines without a Lot stay as they are: they still
 * charge their Lots, and the Plan does not charge those Lots again.
 */
export function toPlanCoverage(values, lines = [], plans = [], places = [], job = null) {
  const planRules = { ...(values.planRules ?? {}) }
  for (const plan of plans) {
    const own = [...lines, ...places].filter((line) => String(line.planId) === plan.id)
    planRules[plan.id] = {
      scope: mostCommon(own.map((line) => line.scope)),
      amount: mostCommon(own.map((line) => line.amountText ?? '')),
      ...planRules[plan.id],
    }
  }
  const planIds = new Set(plans.map((plan) => plan.id))
  // The other Lots of these Plans on the Sequence Sheet are left out at first: the Extra / CO charges what the
  // builder's PO charges, and the person is asked whether to charge them too (`otherPlanLots`).
  const kept = new Set(lines.map((line) => String(line.lotId)))
  const planExcludedLotIds = new Set(
    listCoverageLots(job)
      .filter((row) => row.planId && planIds.has(row.planId) && !kept.has(row.lotId))
      .map((row) => row.lotId),
  )
  return { coverageMode: 'plans', planIds, planRules, planExcludedLotIds }
}

/**
 * With Specific Plan Types: the Lots of the Plans chosen on the Sequence Sheet that are not Lots of the builder's
 * PO (the Lots it had while it covered Specific Lots, `values.lotIds`), `{ left, charged }` as rows of
 * `listCoverageLots`: the ones left out (`values.planExcludedLotIds`) and the ones charged too.
 */
export function otherPlanLots(values, job) {
  if (values.coverageMode !== 'plans') return { left: [], charged: [] }
  const excluded = values.planExcludedLotIds ?? new Set()
  const poLots = values.lotIds ?? new Set()
  const rows = listCoverageLots(job).filter((row) => row.planId && values.planIds.has(row.planId) && !poLots.has(row.lotId))
  return {
    left: rows.filter((row) => excluded.has(row.lotId)),
    charged: rows.filter((row) => !excluded.has(row.lotId)),
  }
}
