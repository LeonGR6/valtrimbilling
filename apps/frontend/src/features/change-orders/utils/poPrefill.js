import { normalizeBuildingCode, normalizePhaseCode } from '../../sequence-sheets/utils/phaseBuildingCodes.js'
import { listCoverageLots } from './coverage.js'
import { matchJobPlan, planKey, printedPlan } from './planMatch.js'

// Filling a new Extra / CO from an order read from the builder's PO PDF. Only what the PO prints is
// filled; what it does not say (the Calendar event, who asked for it) is left for the person, and
// anything doubtful is said in `notes` instead of guessed.

const SCOPE_MAX = 1000
const REQUESTED_BY_MAX = 100
const PLACE_MAX = 100

/** A Lot as compared: upper case, letters and digits only, no "LOT" word, no leading zeros ("Lot 012" -> "12"). */
export function poLotKey(value) {
  return String(value ?? '')
    .toUpperCase()
    .replace(/^\s*(?:LOTS?|LT)\b\.?/u, '')
    .replace(/[^A-Z0-9.]/gu, '')
    .replace(/^0+(?=\d)/u, '')
}

// The Phase and Building a PO prints for a Lot, as kept on a line without a Lot ("Phase 05" -> "5").
const PHASE_MAX = 40
const BUILDING_MAX = 80
const PLAN_MAX = 40
const phaseOf = (value) => normalizePhaseCode(value).replace(/^0+(?=\d)/u, '').slice(0, PHASE_MAX)
const buildingOf = (value) => normalizeBuildingCode(value).replace(/^0+(?=\d)/u, '').slice(0, BUILDING_MAX)

const money = (value) => `$${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const amountText = (value) => (value === null || value === undefined ? '' : Number(value).toFixed(2))
// A PO line often starts with its line number ("0050 - Add Attic Access…"): it is not part of the work.
const clean = (text) => String(text ?? '')
  .replace(/\s+/gu, ' ')
  .trim()
  .replace(/^\d{2,6}\s*[-–:.]\s+(?=\S)/u, '')
  .slice(0, SCOPE_MAX)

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

/** Lots in short, in order, without leading zeros: "Lots 2, 4, 6–9". */
export function lotList(lots) {
  const unique = [...new Set(lots.map((lot) => String(lot).trim().replace(/^0+(?=\d)/u, '')))]
  const numeric = unique.filter((lot) => /^\d+$/u.test(lot)).map(Number).sort((left, right) => left - right)
  const other = unique.filter((lot) => !/^\d+$/u.test(lot)).sort()
  const parts = []
  for (let index = 0; index < numeric.length; index += 1) {
    let end = index
    while (end + 1 < numeric.length && numeric[end + 1] === numeric[end] + 1) end += 1
    if (end - index >= 2) parts.push(`${numeric[index]}–${numeric[end]}`)
    else for (let at = index; at <= end; at += 1) parts.push(String(numeric[at]))
    index = end
  }
  parts.push(...other)
  return `${unique.length === 1 ? 'Lot' : 'Lots'} ${parts.join(', ')}`
}

/**
 * The form changes that an order read from a PO (`order`, as `toPoOrder` gives it) makes for `job`
 * (a Job of the app, with its Sequence Sheet). Returns `{ changes, filled, notes }`: `changes` go into
 * the form values, `filled` says in a few words what was filled and `notes` what the person must look at.
 */
export function prefillFromPo(order, job) {
  const jobLots = listCoverageLots(job)
  const jobPlans = job?.sequenceSheet?.plans ?? []
  const lotByKey = new Map(jobLots.map((row) => [poLotKey(row.lot), row]))
  const notes = []
  const filled = []
  const changes = { coverageMode: 'lots' }
  // Some builders put a letter before the Lot number ("H0051" is Lot 51): when the Lot as printed is not
  // in the Job, its number alone is tried, and said.
  const renamed = new Map()
  const findLot = (lot) => {
    const key = poLotKey(lot)
    const exact = lotByKey.get(key)
    if (exact) return exact
    const bare = key.replace(/^[A-Z]+0*(?=\d)/u, '')
    const row = bare !== key ? lotByKey.get(bare) : null
    if (row) renamed.set(key, row.lot)
    return row ?? null
  }

  if (order.number) {
    changes.poCoNumber = order.number
    filled.push('PO / CO #')
  } else {
    notes.push('The PO has no order number printed: write the PO / CO # yourself.')
  }
  if (order.issuedDate) {
    changes.requestDate = order.issuedDate
    filled.push('Request Date')
  }
  if (order.requestedBy) {
    changes.requestedBy = String(order.requestedBy).trim().slice(0, REQUESTED_BY_MAX)
    filled.push('Requested By')
  }

  // Every Lot of the PO found in the Job, with what the PO says of it.
  const byLot = new Map()
  // Lots of the PO the Sequence Sheet does not have yet: an Extra / CO can come before them, so each one
  // becomes a line without a Lot named "Lot 45" (the Sequence Sheet says so when it adds the Lot later). It keeps
  // what the PO says of the Lot: its Phase, its Building and its Plan, taken as a Plan of the Job when there is one
  // like it ("3B-R", the Reverse of 3B, is Plan 3B).
  const missing = new Map()
  // The Plans as printed that were taken as another code of the Job, and the ones the Job has none like.
  const planTaken = new Map()
  const planUnknown = new Map()
  const placePlanOf = (printed, lot) => {
    const text = printedPlan(printed)
    if (!text) return { planId: '', plan: '' }
    const plan = matchJobPlan(text, jobPlans)
    if (plan) {
      if (planKey(text) !== planKey(plan.code)) planTaken.set(text, plan.code)
      return { planId: plan.id, plan: plan.code }
    }
    if (!planUnknown.has(text)) planUnknown.set(text, [])
    planUnknown.get(text).push(lot)
    return { planId: '', plan: text.slice(0, PLAN_MAX) }
  }
  const unchecked = []
  const shared = []
  const planOnly = []
  const places = []
  // What a person must check before the PO becomes a Draft by itself (the form still fills the rest).
  const checks = []
  const fallbackScope = clean(order.description)
  // An order with one line has one scope of work, written on the order or on the line: the fuller text is
  // taken (the other is often only a cost code or a trade, "Interior Trim - Material"). With several lines
  // each keeps its own, and the order's fills the gaps.
  const singleLine = (order.lines ?? []).length === 1
  const fuller = (left, right) => (right.length > left.length ? right : left)

  for (const line of order.lines ?? []) {
    const scope = singleLine
      ? fuller(fallbackScope, clean(line.description))
      : clean(line.description) || fallbackScope
    const lots = line.lots ?? []
    if (lots.length === 0) {
      const place = String(line.place ?? '').replace(/\s+/gu, ' ').trim().slice(0, PLACE_MAX)
      if (line.plan && !place) {
        planOnly.push(line)
        continue
      }
      places.push({ location: place, scope, amount: amountText(line.amount) })
      continue
    }
    if (!line.lotsChecked) unchecked.push(...lots)
    // One amount printed for several Lots is not split: the person writes each Lot's amount. Unless the PO
    // prints the price of each Lot ("20 lots x $495.00"): every Lot of the line gets it.
    const lotAmount = lots.length > 1 && line.lotAmount !== null && line.lotAmount !== undefined ? line.lotAmount : null
    const own = lots.length === 1 ? line.amount : lotAmount
    if (lotAmount !== null) {
      const printed = line.lotsPrinted ? `${line.lotsPrinted} Lots × ${money(lotAmount)}` : `${money(lotAmount)} per Lot`
      notes.push(`The PO prints ${printed}: each of its ${lots.length} Lots got ${money(lotAmount)}.`)
      if (line.lotsPrinted && line.lotsPrinted !== lots.length) {
        checks.push(`The PO charges ${line.lotsPrinted} Lots but ${lots.length} were read: check the Lots.`)
      }
      if (line.amount !== null && line.amount !== undefined && Math.round(lotAmount * lots.length * 100) !== Math.round(line.amount * 100)) {
        checks.push(`${lots.length} Lots × ${money(lotAmount)} is ${money(lotAmount * lots.length)}, but the PO amount is ${money(line.amount)}.`)
      }
    } else if (lots.length > 1 && line.amount !== null && line.amount !== undefined) {
      shared.push(`${lotList(lots)} share one amount of ${money(line.amount)}`)
    }
    for (const lot of lots) {
      const row = findLot(lot)
      if (!row) {
        const key = poLotKey(lot)
        const found = missing.get(key)
        if (found) found.amount = found.amount === null || own === null || own === undefined ? null : found.amount + own
        else {
          missing.set(key, {
            lot: key,
            scope,
            amount: own ?? null,
            phase: phaseOf(line.phase),
            building: buildingOf(line.building),
            ...placePlanOf(line.plan, key),
          })
        }
        continue
      }
      const found = byLot.get(row.lotId)
      if (found) {
        // The same Lot on two lines of the PO: its amounts add up, its first scope stays.
        found.amount = found.amount === null || own === null || own === undefined ? null : found.amount + own
        continue
      }
      byLot.set(row.lotId, { scope, amount: own ?? null })
    }
  }

  const entries = [...byLot.entries()]
  changes.lotIds = new Set(entries.map(([lotId]) => lotId))
  changes.recordIds = new Set()
  changes.planIds = new Set()

  // What most Lots say becomes the default; a Lot that says something else keeps its own.
  const defaultScope = mostCommon(entries.map(([, entry]) => entry.scope))
  const defaultAmount = mostCommon(entries.map(([, entry]) => amountText(entry.amount)))
  const lineOverrides = {}
  for (const [lotId, entry] of entries) {
    const own = {}
    if (entry.scope !== defaultScope) own.scope = entry.scope
    if (amountText(entry.amount) !== defaultAmount) own.amount = amountText(entry.amount)
    if (Object.keys(own).length > 0) lineOverrides[lotId] = own
  }
  changes.defaultScope = defaultScope
  changes.defaultAmount = defaultAmount
  changes.lineOverrides = lineOverrides
  const missingLines = [...missing.values()]
    .sort((left, right) => left.lot.localeCompare(right.lot, 'en', { numeric: true }))
    .map((entry) => ({
      location: `Lot ${entry.lot}`,
      scope: entry.scope,
      amount: amountText(entry.amount),
      ...(entry.phase ? { phase: entry.phase } : {}),
      ...(entry.building ? { building: entry.building } : {}),
      ...(entry.plan ? { plan: entry.plan } : {}),
      ...(entry.planId ? { planId: entry.planId } : {}),
    }))
  changes.placeLines = [...missingLines, ...places]
    .map((place, index) => ({ id: index + 1, ...place }))

  if (entries.length > 0) filled.push(`${entries.length} ${entries.length === 1 ? 'Lot' : 'Lots'}`)
  if (missingLines.length > 0) filled.push(`${missingLines.length} ${missingLines.length === 1 ? 'Lot' : 'Lots'} not in the Sequence Sheet yet (Other lines)`)
  const allPlaces = changes.placeLines
  if (entries.some(([, entry]) => entry.scope) || allPlaces.some((place) => place.scope)) filled.push('Scope of Work')
  if (entries.some(([, entry]) => entry.amount !== null) || allPlaces.some((place) => place.amount)) filled.push('Amounts')

  if (missingLines.length > 0) {
    const list = lotList(missingLines.map((line) => line.location.slice(4)))
    notes.push(`${list} of the PO ${missingLines.length === 1 ? 'is' : 'are'} not in this Job's Sequence Sheet yet, so ${missingLines.length === 1 ? 'it was' : 'they were'} added as Other lines, one per Lot, with the Phase, Building and Plan the PO prints. Check ${missingLines.length === 1 ? 'it' : 'them'}.`)
  }
  if (planTaken.size > 0) {
    const pairs = [...planTaken].map(([printed, code]) => `${printed} as Plan ${code}`).join(', ')
    notes.push(`Plans of the PO taken as Plans of the Job (a Reverse "-R" house is the same Plan): ${pairs}.`)
  }
  for (const [printed, lots] of planUnknown) {
    notes.push(`Plan ${printed} of the PO (${lotList(lots)}) is not a Plan of this Job: it is kept as printed. Choose the Plan on the line if it is another one.`)
  }
  if (unchecked.length > 0) {
    notes.push(`${lotList([...new Set(unchecked)])} could not be found printed in the PDF: check ${unchecked.length === 1 ? 'it' : 'them'}.`)
  }
  for (const text of shared) notes.push(`${text}: write the amount of each Lot.`)
  for (const line of planOnly) {
    notes.push(`The PO charges Plan ${line.plan}${line.amount === null || line.amount === undefined ? '' : ` (${money(line.amount)})`} without Lots: choose the coverage yourself (for example Specific Plan Types).`)
  }
  const unplaced = places.filter((place) => !place.location).length
  if (unplaced > 0) {
    notes.push(`${unplaced === 1 ? 'A line' : `${unplaced} lines`} of the PO ${unplaced === 1 ? 'has' : 'have'} no Lot: write where ${unplaced === 1 ? 'it is' : 'each one is'} (Sales Office, model…).`)
  }
  for (const [printed, lot] of renamed) notes.push(`Lot ${printed} of the PO was taken as Lot ${lot} of the Job.`)
  if (entries.some(([, entry]) => !entry.scope) || allPlaces.some((place) => !place.scope)) {
    notes.push('Some lines have no description in the PO: write their Scope of Work.')
  }
  if (entries.length === 0 && allPlaces.length === 0 && planOnly.length === 0) {
    notes.push('No Lot of this Job was found in the PO: choose the Lots yourself.')
  }
  for (const warning of order.warnings ?? []) notes.push(warning)

  for (const check of checks) notes.push(check)

  return { changes, filled, notes, checks }
}

/** Whether a PO / CO # is the same as another, letters and digits only ("1277447-000" = "1277447000"). */
export function samePoNumber(left, right) {
  const key = (value) => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/gu, '')
  return key(left) !== '' && key(left) === key(right)
}
