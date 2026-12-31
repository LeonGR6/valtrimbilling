// What the Hyphen orders would write in a Sequence Sheet, next to what the Sheet has today. Pure: no I/O,
// so every rule is tested on its own (tests/hyphen-sheet-proposal.test.mjs). Nothing is saved from here:
// the page shows the proposal and a person chooses what to keep.
//
// What an order says about a Lot, and how far it can be trusted:
// - Lot, Plan and address: every builder sends them.
// - Elevation: a letter for some builders (it is part of our Plan code), Toll's own number ("38") for Toll. The
//   letter of a Toll number is learned from Lots already matched, never guessed.
// - Options: in the lines that carry itemOptions (Toll), which list all of them, or written in the line itself
//   (Trumark), where each order has only a part: those are put together and never say that one is missing.
// - Phase: Toll always sends "Phase 001". It is only offered when the builder's other orders got it right.
// - Swing (L / R): NOT our Reverse. It is shown, never written.

import { normalizePhaseCode } from '../../sequence-sheets/utils/phaseBuildingCodes.js'
import { detailOf } from '../../sequence-sheets/utils/optionDetails.js'
import { formatUsd } from '../../../utils/format.js'
import { CODED_STATE, codeStem, compareCodedOptions, describeCoded, readCodedLine } from './hyphenCodedOptions.js'
import { linesInForce } from './hyphenLines.js'

/** What happens with one field of a Lot. */
export const FIELD_STATE = {
  SAME: 'SAME', // the Sheet already says this
  FILL: 'FILL', // the Sheet has nothing and the order says something
  CHANGE: 'CHANGE', // both say something, and it is different
  ASK: 'ASK', // the order is not enough to decide: a person does
  NONE: 'NONE', // the order says nothing about it
}

const text = (value) => String(value ?? '').trim()
const upper = (value) => text(value).toUpperCase()
const wordsOf = (value) => upper(value).split(/[^A-Z0-9]+/u).filter(Boolean)
const flat = (value) => upper(value).replace(/[^A-Z0-9]/gu, '')

/** "0025" and "25" are the same Lot; "12.1" and "SB1024" stay as they are. */
export function lotKey(value) {
  return upper(value).replace(/^0+(?=[0-9])/u, '')
}

/** An order for a whole building ("BLDG10 (BLDG10 - 6 PLEX)") is not about a Lot. */
export function isBuildingOrder(order) {
  return /^(BLDG|BUILDING)/u.test(upper(order.plan))
}

/** The elevation when it is a letter ("B"); null for a number, "See Start" or "**N/A". */
export function elevationLetter(value) {
  return /^[A-Z]$/u.test(upper(value)) ? upper(value) : null
}

/** "Phase 001" → "1", "Ph 02" → "2", "Phase 00 (Models)" → "M" (how the Sheets name the Models). */
export function hyphenPhaseCode(value) {
  if (/MODEL/u.test(upper(value))) return 'M'
  return normalizePhaseCode(upper(value).replace(/^PH(?:ASE)?\s+/u, '')).replace(/^0+(?=[0-9])/u, '')
}

// --- Plan ------------------------------------------------------------------------------------------------

/** "2-3398 (2-3398 B)" → 2 and 3398; "0002" → 2; "AD7 Tula" → AD7. */
function planWords(value) {
  const first = upper(value).split(/[\s(]/u)[0]
  const [head, ...rest] = first.split('-')
  return {
    first,
    number: /^[0-9]+[A-Z]?$/u.test(head) ? head.replace(/^0+(?=[0-9])/u, '') : null,
    tail: rest.join('-') || null,
  }
}

/**
 * What the Lots already matched teach: which letter of our Plan codes goes with each elevation of a builder, and
 * whether its Phase is the Phase of our Sheet. `skip` leaves out the Lots being worked out, so a Lot never
 * proves itself.
 */
export function learnFromMatches(matches, { skip = () => false } = {}) {
  const letters = new Map()
  const phases = new Map()
  for (const match of matches) {
    if (skip(match)) continue
    const letter = upper(match.planCode).match(/^[0-9]+X?([A-Z])$/u)?.[1]
    const elevation = upper(match.elevation)
    if (letter && /^[0-9A-Z]+$/u.test(elevation)) {
      const key = `${match.builderId}|${elevation}`
      if (!letters.has(key)) letters.set(key, new Set())
      letters.get(key).add(letter)
    }
    const seen = phases.get(match.builderId) ?? { right: new Set(), wrong: 0 }
    const phase = hyphenPhaseCode(match.hyphenPhase)
    if (phase === normalizePhaseCode(match.phaseCode)) seen.right.add(phase)
    else seen.wrong += 1
    phases.set(match.builderId, seen)
  }
  return {
    // Only when every matched Lot says the same letter.
    letterOf(builderId, elevation) {
      const found = letters.get(`${builderId}|${upper(elevation)}`)
      return found?.size === 1 ? [...found][0] : null
    },
    // Right on two different Phases at least: a builder that always sends "Phase 001" is right on Phase 1 by chance.
    phaseIsReliable(builderId) {
      const seen = phases.get(builderId)
      return Boolean(seen && seen.right.size > 1 && seen.wrong === 0)
    },
  }
}

/** The Plan of the Job an order talks about: { plan, candidates, reason }. plan is null when it cannot be told. */
export function matchPlan(order, plans, learned) {
  const { first, number, tail } = planWords(order.plan)
  if (!first) return { plan: null, candidates: [], reason: 'The order has no Plan.' }
  const letter = elevationLetter(order.elevation)

  if (number) {
    const exact = letter ? plans.filter((plan) => upper(plan.code) === `${number}${letter}`) : []
    if (exact.length === 1) return { plan: exact[0], candidates: exact, reason: null }
    const byCode = plans.filter((plan) => upper(plan.code) === number)
    if (byCode.length === 1) return { plan: byCode[0], candidates: byCode, reason: null }
  }

  const byName = plans.filter((plan) => {
    const name = wordsOf(plan.name)[0]
    return Boolean(name) && (name === first || (tail && name === tail))
  })
  if (byName.length === 1) return { plan: byName[0], candidates: byName, reason: null }
  if (byName.length > 1) {
    const learnedLetter = letter ?? learned.letterOf(order.builderId, order.elevation)
    const chosen = learnedLetter ? byName.filter((plan) => upper(plan.code).endsWith(learnedLetter)) : []
    if (chosen.length === 1) return { plan: chosen[0], candidates: byName, reason: null }
    return {
      plan: null,
      candidates: byName,
      reason: `Hyphen says ${order.plan}, elevation ${order.elevation ?? '—'}. ${byName.length} Plans have that name.`,
    }
  }
  // Without a Job or a price list there is nothing to match; the page says that once, not on every Lot.
  if (plans.length === 0) return { plan: null, candidates: [], reason: null }
  return { plan: null, candidates: [], reason: `No Plan of this Job matches "${order.plan}".` }
}

// --- Options ---------------------------------------------------------------------------------------------

// The Option's own name already says it ("Powder Room Bath Hrdwr"), so the Sheets leave the place empty.
const PLACES_IN_THE_NAME = new Set(['POWDERRM', 'PRIMARYBATH', 'PERPLAN'])

/** A Hyphen place the way the Sheets write it: HALLBATH3RDFLR → "3rd floor". '' = nothing to write. */
export function readableLocation(value) {
  const place = flat(value)
  if (!place || PLACES_IN_THE_NAME.has(place)) return ''
  const floor = place.match(/([0-9])(ST|ND|RD|TH)FLR$/u)
  if (floor) return `${floor[1]}${floor[2].toLowerCase()} floor`
  const bedroom = place.match(/^BED([0-9])(BATH)?$/u)
  if (bedroom) return `Bed ${bedroom[1]}${bedroom[2] ? ' Bath' : ''}`
  return text(value)
}

/** Hyphen cuts the place at 10 letters; the whole word is at the end of the description. */
function wholeLocation(cut, description) {
  const last = text(description).split(' - ').at(-1)
  return cut && upper(last).startsWith(upper(cut)) ? last : text(cut)
}

/** The Options of an order: [{ code, words, locations, quantity }], one entry per code and finish. */
export function orderOptions(lines) {
  const { kept, problems } = linesInForce(lines ?? [])
  const found = new Map()
  for (const line of kept) {
    const entries = Array.isArray(line.item_options) ? line.item_options : []
    if (entries.length === 0) continue
    for (const entry of entries) {
      const code = upper(entry?.optionName)
      if (!code) continue
      const places = Array.isArray(entry.locations) ? entry.locations : []
      const preferences = places.flatMap((place) => (Array.isArray(place?.preferences) ? place.preferences : []))
        .map((preference) => text(preference?.value).replace(/^[A-Z]+-/u, ''))
        .filter(Boolean)
      const words = [...new Set(preferences.flatMap(wordsOf))].sort()
      const key = `${code}|${words.join(' ')}`
      const option = found.get(key) ?? { code, words, preferences: [...new Set(preferences)], quantity: 0, locations: [] }
      const units = Math.max(1, Number(line.quantity) || 1)
      option.quantity += units
      const place = readableLocation(wholeLocation(places[0]?.location, line.description))
      if (place) option.locations.push(place)
      found.set(key, option)
    }
  }
  return { options: [...found.values()], problems }
}

/** The Option of a Plan: by its code, or by its finish when the Sheet has one code per finish (INDH0001-01, -02). */
export function matchOption(option, planOptions) {
  const exact = planOptions.filter((candidate) => upper(candidate.code) === option.code)
  if (exact.length === 1) return { option: exact[0], reason: null }

  const variants = planOptions.filter((candidate) => upper(candidate.code).startsWith(`${option.code}-`))
  if (variants.length === 0) return { option: null, reason: `${option.code} is not an Option of this Plan.` }

  // Only the words that tell the variants apart count.
  const variantWords = variants.map((variant) => new Set(wordsOf(variant.description)))
  const shared = [...variantWords[0]].filter((word) => variantWords.every((words) => words.has(word)))
  const wanted = new Set(option.words)
  const fitting = variants.filter((variant, index) => {
    const own = [...variantWords[index]].filter((word) => !shared.includes(word))
    return own.length > 0 && own.every((word) => wanted.has(word))
  })
  if (fitting.length === 1) return { option: fitting[0], reason: null }
  return {
    option: null,
    reason: option.preferences.length > 0
      ? `${option.code} (${option.preferences.join(', ')}): ${fitting.length === 0 ? 'no finish' : 'more than one finish'} of this Plan matches.`
      : `${option.code} comes without its finish.`,
  }
}

const samePlaces = (left, right) => (
  left.map(flat).sort().join('|') === right.map(flat).sort().join('|')
)

/**
 * The Options written in the lines ("CODE_CODE: name"), of every order of the Lot, the newest first. An Option of the
 * Plan at the Plan's own price is filled in; anything else is asked, and the Lot stays as it is.
 */
function proposeCodedOptions({ orders, plan, lot }) {
  if (!plan) return []
  const place = { plan, lot: lot ?? { optionIds: [] } }
  const stems = new Map()
  const rows = []
  for (const order of orders) {
    for (const row of compareCodedOptions(linesInForce(order.lines ?? []).kept, place)) {
      // An older order with another finish of the same thing was replaced by the newer one.
      const stem = codeStem(row.code)
      if (stems.has(stem) && (stems.get(stem) !== order.orderId || rows.some((other) => other.code === row.code))) continue
      stems.set(stem, order.orderId)
      if (row.state === CODED_STATE.STANDARD) continue
      let state = { [CODED_STATE.SAME]: FIELD_STATE.SAME, [CODED_STATE.MISSING]: FIELD_STATE.FILL }[row.state] ?? FIELD_STATE.ASK
      const today = state === FIELD_STATE.SAME ? detailOf(lot?.optionDetails, row.optionId) : null
      if (today && today.quantity !== row.quantity) state = FIELD_STATE.CHANGE
      const asks = state === FIELD_STATE.ASK
      rows.push({
        key: asks ? `${row.code}|ask` : String(row.optionId), state, code: row.code, optionId: asks ? null : row.optionId,
        description: asks ? '' : row.description, quantity: row.quantity, locations: today?.locations ?? [], total: row.total,
        ...(today && { today }),
        coded: { ...row, orderId: order.orderId },
        note: asks ? `${row.code} ${row.description}, ${formatUsd(row.total)}: ${describeCoded(row, formatUsd)}.` : null,
      })
    }
  }
  return rows
}

function proposeOptions({ lines, plan, lot }) {
  const { options, problems } = orderOptions(lines)
  if (options.length === 0) return { listed: false, rows: [], problems }
  if (!plan) return { listed: true, rows: [], problems: [...problems, 'Choose the Plan first: the Options depend on it.'] }

  const selected = new Set((lot?.optionIds ?? []).map(String))
  const seen = new Set()
  const rows = options.map((wanted) => {
    const { option, reason } = matchOption(wanted, plan.options ?? [])
    if (!option) {
      return { key: `${wanted.code}|${wanted.words.join(' ')}`, state: FIELD_STATE.ASK, code: wanted.code, optionId: null, description: '', quantity: wanted.quantity, locations: wanted.locations, note: reason }
    }
    seen.add(String(option.id))
    const row = {
      key: String(option.id),
      code: option.code,
      optionId: option.id,
      description: option.description,
      quantity: wanted.quantity,
      locations: wanted.locations,
      note: null,
    }
    if (!selected.has(String(option.id))) return { ...row, state: FIELD_STATE.FILL }
    const today = detailOf(lot.optionDetails, option.id)
    const same = today.quantity === wanted.quantity && samePlaces(today.locations, wanted.locations)
    return { ...row, today, state: same ? FIELD_STATE.SAME : FIELD_STATE.CHANGE }
  })

  // An Option of the Sheet the order does not list is told, never taken out.
  for (const id of selected) {
    if (seen.has(id)) continue
    const option = (plan.options ?? []).find((candidate) => String(candidate.id) === id)
    rows.push({
      key: id,
      state: FIELD_STATE.ASK,
      code: option?.code ?? `Option ${id}`,
      optionId: null,
      description: option?.description ?? '',
      ...detailOf(lot.optionDetails, id),
      note: `${option?.code ?? 'An Option'} is in the Sheet but not in the order. It stays.`,
    })
  }
  return { listed: true, rows, problems }
}

// --- Lots ------------------------------------------------------------------------------------------------

/** The Phase and Lots of the Job by Lot number. A repeated number has no answer. */
function lotsByNumber(job) {
  const found = new Map()
  for (const phase of job?.sequenceSheet?.phases ?? []) {
    for (const lot of phase.lots ?? []) {
      if (lot.isUtilityBuilding) continue
      const key = lotKey(lot.lotNumber)
      found.set(key, [...(found.get(key) ?? []), { phase, lot }])
    }
  }
  return found
}

/** Every matched order as evidence for learnFromMatches. */
export function matchesOf(orders, jobs) {
  const jobsById = new Map(jobs.map((job) => [Number(job.id), job]))
  return orders.flatMap((order) => {
    const job = jobsById.get(order.jobId)
    if (!job || isBuildingOrder(order)) return []
    const places = lotsByNumber(job).get(lotKey(order.lot)) ?? []
    if (places.length !== 1) return []
    const [{ phase, lot }] = places
    const plan = (job.sequenceSheet?.plans ?? []).find((candidate) => candidate.id === lot.planId)
    return [{
      builderId: order.builderId,
      jobId: order.jobId,
      phaseId: phase.id,
      planCode: plan?.code ?? '',
      elevation: order.elevation,
      hyphenPhase: order.phase,
      phaseCode: phase.name,
    }]
  })
}

// The orders a builder sends the same day for the same task.
function batchOf(order) {
  const task = text(order.taskName).split(' [')[0]
  return order.issueDate && task ? `${text(order.issueDate).slice(0, 10)}|${task}` : null
}

function proposeField(today, proposed) {
  if (!proposed) return { state: FIELD_STATE.NONE, today, proposed: null }
  if (!today) return { state: FIELD_STATE.FILL, today: null, proposed }
  return { state: wordsOf(today).join(' ') === wordsOf(proposed).join(' ') ? FIELD_STATE.SAME : FIELD_STATE.CHANGE, today, proposed }
}

/**
 * The proposal of one Hyphen community: one row per Lot, with every field next to what the Sheet has. `mine` are
 * the orders of the community and `orders` all of them, to learn from the Lots already matched.
 *
 * The Plan is worked out without looking at the Lots of its own Phase, so comparing it with the Sheet also
 * answers "what would Hyphen fill if this Sheet were empty?".
 */
export function proposeCommunity({ orders, mine: communityOrders, job, jobs }) {
  const plans = job?.sequenceSheet?.plans ?? []
  const places = lotsByNumber(job)
  const evidence = matchesOf(orders, jobs)
  const mine = communityOrders.filter((order) => text(order.lot))

  const grouped = new Map()
  const buildings = []
  for (const order of mine) {
    if (isBuildingOrder(order)) {
      buildings.push(order)
      continue
    }
    const key = lotKey(order.lot)
    grouped.set(key, [...(grouped.get(key) ?? []), order])
  }

  const lots = [...grouped].map(([key, lotOrders]) => {
    // The newest order speaks for the Lot; the Options come from the newest one that lists them.
    const byNewest = [...lotOrders].sort((left, right) => right.orderId - left.orderId)
    const main = byNewest[0]
    const withOptions = byNewest.find((order) => orderOptions(order.lines).options.length > 0)
    const found = places.get(key) ?? []
    const place = found.length === 1 ? found[0] : null
    const lot = place?.lot ?? null

    const learned = learnFromMatches(evidence, {
      skip: (match) => match.jobId === main.jobId && (!place || match.phaseId === place.phase.id),
    })
    const match = matchPlan(main, plans, learned)
    const todayPlan = lot ? plans.find((plan) => plan.id === lot.planId) ?? null : null
    let planState = FIELD_STATE.ASK
    if (match.plan) {
      if (!todayPlan) planState = FIELD_STATE.FILL
      else planState = todayPlan.id === match.plan.id ? FIELD_STATE.SAME : FIELD_STATE.CHANGE
    }

    // The Options are compared on the Plan the Lot has; a Lot that is not there yet uses the proposed one.
    const listed = proposeOptions({ lines: withOptions?.lines ?? [], plan: todayPlan ?? match.plan, lot })
    const coded = proposeCodedOptions({ orders: byNewest, plan: todayPlan ?? match.plan, lot })
    const options = { ...listed, listed: listed.listed || coded.length > 0, rows: [...listed.rows, ...coded] }
    const problems = [...options.problems]
    if (found.length > 1) problems.unshift(`Lot ${key} is ${found.length} times in this Job.`)

    return {
      key,
      lotNumber: key,
      orders: byNewest,
      isNew: found.length === 0,
      isRepeated: found.length > 1,
      phaseId: place?.phase.id ?? null,
      phaseLabel: place ? { name: place.phase.name, building: place.phase.building } : null,
      lotId: lot?.id ?? null,
      hyphenPhase: main.phase ?? null,
      proposedPhase: learned.phaseIsReliable(main.builderId) ? hyphenPhaseCode(main.phase) : '',
      plan: { state: planState, today: todayPlan, proposed: match.plan, candidates: match.candidates, reason: match.reason, hyphen: main.plan, elevation: main.elevation },
      address: proposeField(lot?.address?.text ?? null, main.address),
      reverse: { today: lot ? Boolean(lot.reverse) : null, swing: main.swing ?? null },
      options,
      optionsBilled: byNewest.some((order) => order.optionsBilled),
      batches: byNewest.map(batchOf).filter(Boolean),
      problems,
    }
  }).sort((left, right) => left.key.localeCompare(right.key, 'en', { numeric: true }))

  return { lots, buildings }
}

// --- What the person confirms ----------------------------------------------------------------------------

const WRITES = new Set([FIELD_STATE.FILL, FIELD_STATE.CHANGE])

/**
 * The Option rows that go to the Sheet when the Lot is confirmed. Options already billed stay as they are, and a
 * Lot on another Plan is not touched. A Plan change is never written: it would reprice the Lot.
 */
export function optionsToWrite(lot, plan = null) {
  if (lot.isRepeated || lot.optionsBilled || lot.plan.state === FIELD_STATE.CHANGE) return []
  // Another Plan chosen by hand has other Options: they are chosen in the Sheet.
  if (lot.isNew && plan && plan !== lot.plan.proposed?.id) return []
  return lot.options.rows.filter((row) => WRITES.has(row.state) && row.optionId)
}

/**
 * Of the orders of these new Lots, the ones that are done once the Lots are added. An order with an Option that was not
 * written stays to be approved: one its Plan does not have, or all of them when a person chose the Plan.
 */
export function ordersDone(lots, planIds = {}) {
  return lots.flatMap((lot) => {
    const written = new Set(optionsToWrite(lot, planIds[lot.key] ?? lot.plan.proposed?.id ?? null).map((row) => row.key))
    const left = lot.options.rows.filter((row) => row.state !== FIELD_STATE.SAME && !written.has(row.key))
    const listed = (order) => (order.lines ?? []).some((line) => readCodedLine(line.description) || (line.item_options ?? []).length > 0)
    const byHand = !lot.plan.proposed || (planIds[lot.key] && planIds[lot.key] !== lot.plan.proposed.id)
    return lot.orders.filter((order) => !(byHand && listed(order)) && !left.some((row) => (row.coded ? row.coded.orderId === order.orderId : listed(order))))
      .map((order) => order.orderId)
  })
}

/** NEW: the Lot is added. UPDATE: it gets Options. DONE: the Sheet already has it all. */
export function lotWork(lot) {
  if (lot.isNew) return 'NEW'
  return optionsToWrite(lot).length > 0 ? 'UPDATE' : 'DONE'
}

/** What a person should know about a Lot, in plain words. Empty most of the time. */
export function attentionOf(lot) {
  const notes = [...lot.problems]
  if (lot.plan.state === FIELD_STATE.CHANGE) {
    notes.push(`The Sheet has Plan ${lot.plan.today.code} and Hyphen says ${lot.plan.proposed.code}. The Lot stays as it is.`)
  }
  if (lot.optionsBilled && lot.options.rows.some((row) => WRITES.has(row.state))) {
    notes.push('Hyphen lists other Options, but this Lot is already billed. They stay as they are.')
  }
  return [...notes, ...lot.options.rows.filter((row) => row.state === FIELD_STATE.ASK).map((row) => row.note)]
}

/**
 * The Phase of the new Lots: where the other Lots of the same batch are, or what Hyphen says when the builder is
 * always right about it. { phaseId, name, reason }: 'batch', 'hyphen' or null (a person chooses).
 */
export function suggestPhase(lots, phases) {
  const newLots = lots.filter((lot) => lot.isNew)
  const known = new Map()
  for (const lot of lots) {
    if (lot.isNew || !lot.phaseId) continue
    for (const batch of lot.batches) known.set(batch, new Set([...(known.get(batch) ?? []), lot.phaseId]))
  }
  const byBatch = newLots.map((lot) => new Set(lot.batches.flatMap((batch) => [...(known.get(batch) ?? [])])))
  const found = new Set(byBatch.flatMap((ids) => [...ids]))
  if (newLots.length > 0 && found.size === 1 && byBatch.every((ids) => ids.size === 1)) {
    return { phaseId: [...found][0], name: '', reason: 'batch' }
  }

  const names = new Set(newLots.map((lot) => lot.proposedPhase))
  const [name] = names
  if (names.size === 1 && name) {
    const matches = phases.filter((phase) => normalizePhaseCode(phase.name) === name)
    // Several Buildings share a Phase code: the order does not say which one.
    if (matches.length < 2) return { phaseId: matches[0]?.id ?? null, name: matches.length === 0 ? name : '', reason: 'hyphen' }
  }
  return { phaseId: null, name: '', reason: null }
}

/** A Lot of the Sheet the way its form saves it. */
export const toLotForm = (lot) => ({
  id: lot.id,
  lotNumber: lot.lotNumber ?? '',
  utilityName: lot.utilityName ?? '',
  planId: lot.planId,
  reverse: Boolean(lot.reverse),
  elevation: lot.elevation ?? '',
  optionIds: lot.optionIds ?? [],
  optionDetails: lot.optionDetails ?? {},
  isUtilityBuilding: Boolean(lot.isUtilityBuilding),
})

/** A Lot with these Options added, or with the quantity and places they say. */
export function withOptions(lot, rows) {
  const optionIds = [...(lot.optionIds ?? [])]
  const optionDetails = { ...(lot.optionDetails ?? {}) }
  for (const row of rows) {
    if (!optionIds.map(String).includes(String(row.optionId))) optionIds.push(row.optionId)
    optionDetails[String(row.optionId)] = detailOf(
      { [row.optionId]: { quantity: row.quantity, locations: row.locations } }, row.optionId,
    )
  }
  return { ...lot, optionIds, optionDetails }
}

/**
 * Everything the person confirmed, as whole Phases ready to save: [{ phase, form }], phase null for a new one. One
 * Phase is saved once, with its Lots updated and the new ones after them. Rows nobody touched go as they are.
 *
 * `included` has the Lots left ticked, `planIds` a Plan chosen by hand and `reversed` the new Lots marked Reverse.
 */
export function confirmedForms({ phases, lots, included, planIds = {}, reversed = new Set(), target = {} }) {
  const chosen = lots.filter((lot) => included.has(lot.key) && lotWork(lot) !== 'DONE')
  const updates = new Map(chosen.filter((lot) => !lot.isNew).map((lot) => [String(lot.lotId), lot]))
  const added = chosen.filter((lot) => lot.isNew).map((lot) => {
    const planId = planIds[lot.key] ?? lot.plan.proposed?.id ?? ''
    return withOptions({
      lotNumber: lot.lotNumber,
      planId,
      reverse: reversed.has(lot.key),
      elevation: '',
      optionIds: [],
      optionDetails: {},
      isUtilityBuilding: false,
    }, optionsToWrite(lot, planId))
  })

  const forms = phases
    .filter((phase) => (
      (added.length > 0 && phase.id === target.phaseId) || phase.lots.some((lot) => updates.has(String(lot.id)))
    ))
    .map((phase) => ({
      phase,
      form: {
        phaseName: phase.name,
        building: phase.building ?? '',
        lots: [
          ...phase.lots.map((lot) => withOptions(toLotForm(lot), updates.has(String(lot.id)) ? optionsToWrite(updates.get(String(lot.id))) : [])),
          ...(phase.id === target.phaseId ? added : []),
        ],
      },
    }))
  if (added.length > 0 && !target.phaseId) {
    forms.push({ phase: null, form: { phaseName: target.name ?? '', building: target.building ?? '', lots: added } })
  }
  return forms
}

/** One order as the proposal reads it, from valtrim.spconnect_sheet_orders(). */
export function toSheetOrder(detail) {
  return {
    orderId: Number(detail.order_id),
    poNumber: detail.po_number ?? null,
    status: detail.status,
    builderId: detail.builder_id ?? null,
    accountNumber: detail.account_number ?? null,
    subdivision: detail.subdivision ?? null,
    jobId: detail.job_id === null || detail.job_id === undefined ? null : Number(detail.job_id),
    lot: detail.lot ?? null,
    plan: detail.plan ?? null,
    elevation: detail.elevation ?? null,
    swing: detail.swing ?? null,
    phase: detail.phase ?? null,
    address: detail.address ?? null,
    issueDate: detail.issue_date ?? null,
    taskName: detail.task_name ?? null,
    optionsBilled: Boolean(detail.options_billed),
    lines: Array.isArray(detail.lines) ? detail.lines : [],
  }
}

/** The communities with orders, each with its Job (null = none yet). */
export function communitiesOf(orders, jobs) {
  const jobsById = new Map(jobs.map((job) => [Number(job.id), job]))
  const found = new Map()
  for (const order of orders) {
    if (!order.subdivision || order.status === 'CANCELLED') continue
    const key = `${order.accountNumber}|${order.subdivision}`
    const community = found.get(key) ?? {
      key, name: order.subdivision, accountNumber: order.accountNumber, job: jobsById.get(order.jobId) ?? null, orders: [],
    }
    community.orders.push(order)
    found.set(key, community)
  }
  return [...found.values()].sort((left, right) => left.name.localeCompare(right.name))
}

/**
 * The communities by what their Sequence Sheet needs: `ready` to confirm, `check` (only something to look at),
 * `waiting` for a Job or its price list, and `done`.
 */
export function groupSheets(orders, jobs) {
  const found = { ready: [], waiting: [], check: [], done: [] }
  for (const community of communitiesOf(orders, jobs)) {
    const proposal = proposeCommunity({ orders, mine: community.orders, job: community.job, jobs })
    const item = { ...community, proposal }
    if (proposal.lots.length === 0) continue // Orders of a whole building fill no Lot.
    if (!community.job || (community.job.sequenceSheet?.plans ?? []).length === 0) found.waiting.push(item)
    else if (community.job.isActive && proposal.lots.some((lot) => lotWork(lot) !== 'DONE')) found.ready.push(item)
    else if (proposal.lots.some((lot) => attentionOf(lot).length > 0)) found.check.push(item)
    else found.done.push(item)
  }
  return found
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`

/** "4 new Lots and 8 Options": what would be saved of these Lots. */
export function describeSheetWork(lots, planIds = {}) {
  const added = lots.filter((lot) => lot.isNew).length
  const options = lots.reduce((total, lot) => total + optionsToWrite(lot, planIds[lot.key] ?? null).length, 0)
  return [added > 0 && plural(added, 'new Lot'), options > 0 && plural(options, 'Option')].filter(Boolean).join(' and ')
}
