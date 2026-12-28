import { normalizeCodeKey } from './paymentScheduleRecord.js'

// Some builders name the second home of a Lot in words ("001 ADU") where the Sequence Sheet gives it a number of its own
// ("1.1"). The Lots of a schedule are matched by number, so those amounts would be found by no Package. Here the app
// says which Lot each one looks like, with what supports it, and the reviewer answers. Nothing is changed without a yes.
// Pure: no network, no React.

const WITH_ADU = /^0*(\d+)[\s.,#_-]*A\.?D\.?U\.?$/iu
const ADU_FIRST = /^A\.?D\.?U\.?[\s.,#_-]*0*(\d+)$/iu
// The letter alone can also be a unit of a building or a Plan, so it needs more to be proposed.
const WITH_LETTER = /^0*(\d+)[\s-]*A$/iu
const EXTRA_HOME = /^0*(\d+)\.\d+$/u
const ADU_PLAN = /(?:^|[^A-Z])ADU(?:$|[^A-Z])/iu

/** The Lot an ADU belongs to: "001 ADU", "1-ADU" and "ADU 1" are of Lot "1". Null for any other text. */
export function lotOfAdu(value) {
  const text = String(value ?? '').trim()
  return (text.match(WITH_ADU) ?? text.match(ADU_FIRST))?.[1] ?? null
}

/** The Lot that "1A" or "1 A" would be the second home of: "1". Null for any other text. */
export function lotOfLetter(value) {
  return String(value ?? '').trim().match(WITH_LETTER)?.[1] ?? null
}

/** The only Lot number among them ("1.1" in two Phases is one number), or null. */
function onlyLot(lots) {
  const keys = new Set(lots.map(({ lot }) => normalizeCodeKey(lot)))
  return keys.size === 1 ? lots[0].lot : null
}

/**
 * The Lots the PDF names as an ADU and the Job has under a number, or null when there are none:
 * `{ names: [{ printed, lot, total, price }], pricesChecked, pricesMatching, allAduPlans }`.
 *
 * `cells`: the amounts as printed. `jobLots`: `{ lot, phase, plan, price }`. A Lot is only proposed when the Job has one
 * that fits ("1.1" for "001 ADU"; of several, the one with an ADU Plan) and the PDF does not name that one by its number.
 * When either name has only the letter ("1A", "1 A"), the Lot must have an ADU Plan and the very price the PDF adds up to.
 */
export function suggestLotNames(cells, jobLots) {
  const known = new Set((jobLots ?? []).map(({ lot }) => normalizeCodeKey(lot)))
  const totals = new Map()
  for (const { lot, amount } of cells) {
    totals.set(lot, (totals.get(lot) ?? 0) + Math.round(amount * 100))
  }
  const printedKeys = new Set([...totals.keys()].map(normalizeCodeKey))

  const names = []
  let allAduPlans = true
  for (const [printed, cents] of totals) {
    const adu = lotOfAdu(printed)
    const base = adu ?? lotOfLetter(printed)
    if (base === null || known.has(normalizeCodeKey(printed))) continue
    const free = jobLots.filter(({ lot }) => !printedKeys.has(normalizeCodeKey(lot)))
    const sure = free.filter(({ lot }) => (String(lot).match(EXTRA_HOME)?.[1] ?? lotOfAdu(lot)) === base)
    const byLetter = (adu === null ? [...sure, ...free.filter(({ lot }) => lotOfLetter(lot) === base)]
      : free.filter(({ lot }) => lotOfLetter(lot) === base))
      .filter(({ plan, price }) => ADU_PLAN.test(plan ?? '') && price != null && Math.round(price * 100) === cents)
    const candidates = adu !== null && sure.length > 0 ? sure : byLetter
    const withAduPlan = candidates.filter(({ plan }) => ADU_PLAN.test(plan ?? ''))
    const lot = onlyLot(withAduPlan) ?? onlyLot(candidates)
    if (lot === null) continue

    const same = candidates.filter((candidate) => normalizeCodeKey(candidate.lot) === normalizeCodeKey(lot))
    if (!same.every(({ plan }) => ADU_PLAN.test(plan ?? ''))) allAduPlans = false
    // Two Phases with that Lot and different prices: neither is the one to compare with.
    const prices = new Set(same.map(({ price }) => price ?? null))
    names.push({ printed, lot, total: cents / 100, price: prices.size === 1 ? [...prices][0] : null })
  }

  // Two printed names for one Lot ("1 ADU" and "ADU 1"): the PDF means something else.
  const times = new Map()
  for (const { lot } of names) times.set(normalizeCodeKey(lot), (times.get(normalizeCodeKey(lot)) ?? 0) + 1)
  const clear = names.filter(({ lot }) => times.get(normalizeCodeKey(lot)) === 1)
  if (clear.length === 0) return null

  const checked = clear.filter(({ price }) => price !== null)
  return {
    names: clear,
    pricesChecked: checked.length,
    pricesMatching: checked.filter(({ total, price }) => Math.round(total * 100) === Math.round(price * 100)).length,
    allAduPlans,
  }
}

/** The amounts under the Lot numbers of the Job. `printedLot` keeps the name of the PDF, to find it there. */
export function applyLotNames(cells, names) {
  if (!names?.length) return cells
  const byPrinted = new Map(names.map(({ printed, lot }) => [printed, lot]))
  return cells.map((cell) => (
    byPrinted.has(cell.lot) ? { ...cell, lot: byPrinted.get(cell.lot), printedLot: cell.lot } : cell
  ))
}

/** What supports the suggestion, in short sentences. */
export function describeLotNameChecks({ names, pricesChecked, pricesMatching, allAduPlans }) {
  const checks = []
  if (pricesChecked > 0) {
    checks.push(pricesMatching === pricesChecked
      ? `${pricesChecked === 1 ? 'Its amounts add' : `The amounts of all ${pricesChecked} add`} up to the price of the Lot in the Job.`
      : `The amounts of ${pricesMatching} of ${pricesChecked} add up to the price of the Lot in the Job.`)
  }
  if (allAduPlans) checks.push(names.length === 1 ? 'The Lot has an ADU Plan in the Job.' : 'All of them have an ADU Plan in the Job.')
  return checks
}

/**
 * The problems of the analysis that still stand with these amounts. The analysis read the printed names: once a Lot goes
 * by its number, it is no longer unknown, and its number is no longer missing.
 */
export function currentIssues(issues, cells, jobLots) {
  const printed = new Set(cells.map(({ lot }) => normalizeCodeKey(lot)))
  const standing = issues.filter(({ code, lot }) => code !== 'unknown_lot' || printed.has(normalizeCodeKey(lot)))
  if (standing.length === issues.length || !jobLots?.length) return standing

  // As the analysis does: only the Phases this PDF covers.
  const covered = new Set(
    jobLots.filter(({ lot }) => printed.has(normalizeCodeKey(lot))).map(({ phase }) => normalizeCodeKey(phase)),
  )
  const absent = jobLots.filter(({ lot, phase }) => (
    covered.has(normalizeCodeKey(phase)) && !printed.has(normalizeCodeKey(lot))
  ))
  return standing.flatMap((issue) => {
    if (issue.code !== 'missing_lots') return [issue]
    if (absent.length === 0) return []
    return [{
      ...issue,
      message: `Lots of the Job not found in the PDF: ${absent.map(({ lot, phase }) => `${lot} (Phase ${phase})`).join(', ')}.`,
    }]
  })
}
