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

/** The Plans of the Lot lines, in the Job's order: `[{ id, code, lots }]` (how many of the lines have it). */
export function plansOfLines(lines = [], job = null) {
  const counts = new Map()
  for (const line of lines) {
    if (!line.planId) continue
    counts.set(String(line.planId), (counts.get(String(line.planId)) ?? 0) + 1)
  }
  return (job?.sequenceSheet?.plans ?? [])
    .filter((plan) => counts.has(String(plan.id)))
    .map((plan) => ({ id: String(plan.id), code: plan.code, lots: counts.get(String(plan.id)) }))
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
 * of its Lots, each with the Scope and Amount most of its Lots have. What a Plan already had is kept. The
 * Lots chosen stay saved, so going back to Specific Lots brings them back as they were.
 */
export function toPlanCoverage(values, lines = [], plans = []) {
  const planRules = { ...(values.planRules ?? {}) }
  for (const plan of plans) {
    const own = lines.filter((line) => String(line.planId) === plan.id)
    planRules[plan.id] = {
      scope: mostCommon(own.map((line) => line.scope)),
      amount: mostCommon(own.map((line) => line.amountText ?? '')),
      ...planRules[plan.id],
    }
  }
  return { coverageMode: 'plans', planIds: new Set(plans.map((plan) => plan.id)), planRules }
}
