// The search of Plans & options and of Plan pricing: both look for the same words in the same
// places, so both lists narrow the same way.

/**
 * The Plans that match `query`: a Plan whose code or name has the words (any case) with all of its
 * Options, or a Plan with some Options that do, with only those Options. A narrowed Plan keeps
 * everything it had in `allOptions` and how many that was in `optionCount`.
 */
export function filterPlansByQuery(plans, query) {
  const needle = String(query ?? '').trim().toLowerCase()
  if (!needle) return plans

  const matches = (...values) => values.join(' ').toLowerCase().includes(needle)

  return plans.flatMap((plan) => {
    const allOptions = plan.options ?? []
    if (matches(plan.code, plan.name ?? '')) return [plan]

    const options = allOptions.filter((option) => matches(option.code, option.description ?? ''))
    return options.length > 0
      ? [{ ...plan, options, allOptions, optionCount: allOptions.length }]
      : []
  })
}

const optionsIn = (plans) => plans.reduce((sum, plan) => sum + (plan.options?.length ?? 0), 0)

/**
 * The first Plans whose Options add up to `limit`: { plans, shown, total }, counted in Options. A Job can have thousands of
 * them, and one letter matches nearly all. The Plans found by their own code or name go first, and the first one is never
 * cut: who looks for "2E" gets the whole Plan. Another one that is cut keeps everything it had, like a narrowed one.
 */
export function limitPlanOptions(plans, limit) {
  const total = optionsIn(plans)
  if (total <= limit) return { plans, shown: total, total }

  const kept = []
  let left = limit
  // Only a narrowed Plan has `allOptions`.
  for (const plan of [...plans.filter((item) => !item.allOptions), ...plans.filter((item) => item.allOptions)]) {
    if (left <= 0) break
    const options = plan.options ?? []
    const whole = kept.length === 0 || options.length <= left
    kept.push(whole ? plan : {
      ...plan, options: options.slice(0, left), allOptions: plan.allOptions ?? options, optionCount: plan.optionCount ?? options.length,
    })
    left -= options.length
  }
  return { plans: kept, shown: optionsIn(kept), total }
}
