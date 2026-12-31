// Some builders write their Options in the line itself: "BATH-UPG1_BATH-UPG1: Bathroom Package - Upg 1". This reads
// them and puts each one next to the Lot. Pure: no I/O (tests/hyphen-coded-options.test.mjs). hyphenSheetProposal
// decides what of it is filled in.

export const CODED_STATE = {
  SAME: 'SAME', // the Lot has it, at the same price
  STANDARD: 'STANDARD', // the finish every house has, at $0: the Sheets do not list it
  MISSING: 'MISSING', // an Option of the Plan the Lot does not have
  PRICE: 'PRICE', // the Plan has another price for it
  OTHER: 'OTHER', // the Lot has another choice of the same thing: another finish, another size
  NOT_IN_PLAN: 'NOT_IN_PLAN', // the Plan has no Option with this code
  UNKNOWN: 'UNKNOWN', // no Lot in Valtrim to compare with
}

const text = (value) => String(value ?? '').trim()
const upper = (value) => text(value).toUpperCase()
const cents = (value) => Math.round(Number(value ?? 0) * 100)
const NEEDS_A_PERSON = new Set([CODED_STATE.MISSING, CODED_STATE.PRICE, CODED_STATE.OTHER, CODED_STATE.NOT_IN_PLAN])

/** What the choices of one thing share: "DOOR-FIN001" and "DOOR-FIN002" are "DOOR-FIN". */
export const codeStem = (code) => upper(code).replace(/[0-9]+$/u, '')

/** { code, description } when the line names an Option, or null. The code comes twice, before the colon. */
export function readCodedLine(description) {
  const [, first, second, rest] = text(description).match(/^([A-Z0-9]+(?:-[A-Z0-9]+)+)_([A-Z0-9-]+):\s*(.+)$/iu) ?? []
  if (!first || upper(first) !== upper(second)) return null
  return { code: upper(first), description: rest.split(' ** ')[0].replace(/\s+/gu, ' ').trim() }
}

/** The Lot of an order in its Job: { phase, lot, plan }, or null. */
export function placeOf(order, jobs) {
  const job = jobs.find((candidate) => Number(candidate.id) === order.jobId)
  for (const phase of job?.sequenceSheet?.phases ?? []) {
    const lot = (phase.lots ?? []).find((candidate) => Number(candidate.id) === order.lotId)
    if (lot) return { job, phase, lot, plan: (job.sequenceSheet.plans ?? []).find((plan) => plan.id === lot.planId) ?? null }
  }
  return null
}

/** The price of an Option for this Lot: the one it was saved with, or the one of its Plan while it does not have it. */
export const priceFor = (place, option) => place.lot.optionPrices?.[option.id]?.price ?? option.price ?? null

/** The Options the lines name, each with its state against the Lot: [{ key, code, description, total, price, state }]. */
export function compareCodedOptions(lines, place) {
  return (lines ?? []).flatMap((line, index) => {
    const coded = readCodedLine(line.description)
    if (!coded) return []
    const total = Number(line.total ?? 0)
    const units = Math.max(1, Math.abs(Number(line.quantity) || 1))
    const row = { key: `${coded.code}|${index}`, ...coded, total, price: null, quantity: units, optionId: null }
    const isStandard = cents(total) === 0 && /(^|-\s*)std\b/iu.test(coded.description)
    if (!place?.plan) return [{ ...row, state: CODED_STATE.UNKNOWN }]

    const options = place.plan.options ?? []
    const onLot = options.filter((candidate) => (place.lot.optionIds ?? []).some((id) => String(id) === String(candidate.id)))
    const other = onLot.find((candidate) => upper(candidate.code) !== coded.code && codeStem(candidate.code) === codeStem(coded.code))
    if (other) return [{ ...row, other: other.code, state: CODED_STATE.OTHER }]
    const option = options.find((candidate) => candidate.isActive !== false && upper(candidate.code) === coded.code)
    if (!option) return [{ ...row, state: isStandard ? CODED_STATE.STANDARD : CODED_STATE.NOT_IN_PLAN }]
    const selected = onLot.includes(option)
    const price = selected ? priceFor(place, option) : option.price ?? null
    let state = CODED_STATE.SAME
    if (price !== null && cents(price * units) !== cents(total)) state = CODED_STATE.PRICE
    else if (!selected) state = isStandard ? CODED_STATE.STANDARD : CODED_STATE.MISSING
    return [{ ...row, optionId: option.id, price, selected, state }]
  })
}

export const needsAPerson = (row) => NEEDS_A_PERSON.has(row.state)

/** What is wrong with one Option, in a few words. */
export function describeCoded(row, money) {
  if (row.state === CODED_STATE.PRICE) return `${money(row.price)} in Valtrim${row.selected ? '' : ', and not on the Lot'}`
  if (row.state === CODED_STATE.OTHER) return `The Lot has ${row.other}`
  return {
    [CODED_STATE.SAME]: 'On the Lot',
    [CODED_STATE.STANDARD]: 'Standard finish',
    [CODED_STATE.MISSING]: 'Not on the Lot',
    [CODED_STATE.NOT_IN_PLAN]: 'Not an Option of its Plan',
    [CODED_STATE.UNKNOWN]: 'No Lot to compare with',
  }[row.state]
}
