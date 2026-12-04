// The Plan of the Job a builder's PO means, from the Plan as it prints it. Builders print the code and the name
// together ("3B-R - 3B-R/"), mark the mirrored house as Reverse ("3B-R", "3B R", "3B Reverse", "3B (REV)") and space
// the code their own way ("3B ACC" is Plan 3B-ACC). A Reverse house is the same Plan: it is charged the same.

const REVERSE = /(?:[\s_-]+|\s*\(\s*)(?:R|REV|REVERSE|REVERSED)\s*\)?$/iu

/** The Plan as printed, cleaned: one copy of the code ("3B-R - 3B-R/" -> "3B-R"), no "Plan" word. */
export function printedPlan(text) {
  const clean = String(text ?? '').replace(/\s+/gu, ' ').trim().replace(/[\s/\\]+$/u, '')
  const first = clean.split(/\s+[-–]\s+/u).map((part) => part.replace(/[\s/\\]+$/u, '').trim()).find(Boolean) ?? ''
  return first.replace(/^PLAN\s*#?\s*/iu, '').trim()
}

/** A Plan code as compared: upper case, letters and digits only ("3B ACC", "3b-acc" -> "3BACC"). */
export function planKey(text) {
  return String(text ?? '').toUpperCase().replace(/[^A-Z0-9]/gu, '')
}

/** The printed Plan without its Reverse mark, and whether it had one ("3B ACC-R" -> { base: "3B ACC", reversed }). */
export function withoutReverse(text) {
  const printed = printedPlan(text)
  const base = printed.replace(REVERSE, '').trim()
  return { base: base || printed, reversed: base !== '' && base !== printed }
}

/**
 * The Plan of the Job (`plans`, as the Sequence Sheet has them: `{ id, code, name, isActive }`) that the Plan printed
 * on a PO is, or null. Tried in order: the code as printed, without its Reverse mark, and, when the code just ends in
 * R ("3BR"), without that R. An active Plan wins over an inactive one with the same code.
 * Returns `{ id, code, name, reversed }` (`reversed`: the PO prints the Reverse of the Plan).
 */
export function matchJobPlan(text, plans = []) {
  const printed = printedPlan(text)
  if (!printed) return null
  const byKey = new Map()
  for (const plan of [...plans].sort((left, right) => Number(right.isActive !== false) - Number(left.isActive !== false))) {
    for (const value of [plan.code, plan.name]) {
      const key = planKey(value)
      if (key && !byKey.has(key)) byKey.set(key, plan)
    }
  }
  const { base, reversed } = withoutReverse(printed)
  const tries = [
    [planKey(printed), false],
    [planKey(base), reversed],
  ]
  const bare = planKey(printed)
  if (/\dR$|[A-Z]R$/u.test(bare) && bare.length > 2) tries.push([bare.slice(0, -1), true])

  for (const [key, isReverse] of tries) {
    const plan = key ? byKey.get(key) : null
    if (plan) return { id: String(plan.id), code: plan.code, name: plan.name ?? '', reversed: isReverse }
  }

  // Last, a Plan of the Job the printed code starts with, followed by more after a dash, a space or a slash
  // ("3A-HA" is Plan 3A, "3CX-ADA-HA" is Plan 3CX-ADA, "1923-321" is Plan 1923): the longest such Plan, only when
  // no other Plan is as long.
  const words = (value) => String(value ?? '').toUpperCase().trim().replace(/\s+/gu, ' ')
  const printedBase = words(base)
  const starts = [...byKey.values()]
    .filter((plan, index, all) => all.indexOf(plan) === index)
    .map((plan) => ({ plan, code: words(plan.code) }))
    .filter(({ code }) => code && printedBase.length > code.length && printedBase.startsWith(code)
      && /^[\s/-]/u.test(printedBase.slice(code.length)))
    .sort((left, right) => right.code.length - left.code.length)
  if (starts.length > 0 && (starts.length === 1 || starts[0].code.length > starts[1].code.length)) {
    const { plan } = starts[0]
    return { id: String(plan.id), code: plan.code, name: plan.name ?? '', reversed }
  }
  return null
}
