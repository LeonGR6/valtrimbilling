import { cleanElevation } from './lotElevation.js'
import { detailOf, isDefaultDetail } from './optionDetails.js'

// Saving a Phase replaces all of it. When someone else (or a Purchase Order, KB or Hyphen) changed it
// after the form was opened, both changes are joined Lot by Lot and Option by Option; only what both
// changed in a different way stops the save. The three versions have the shape of the form. Pure.

const text = (value) => String(value ?? '').trim().toUpperCase()

/** The current Phase (valtrim.sequence_sheet_phase_state) in the shape of the form. */
export function toPhaseForm(state) {
  return {
    phaseName: state.code,
    building: state.building ?? '',
    lots: state.lots.map((lot) => ({
      id: lot.id,
      lotNumber: lot.is_utility_building ? '' : lot.lot_number,
      utilityName: lot.utility_name ?? '',
      planId: lot.plan_id,
      elevation: lot.elevation ?? '',
      reverse: Boolean(lot.is_reverse),
      optionIds: lot.options.map((option) => option.option_id),
      optionDetails: Object.fromEntries(lot.options.flatMap((option) => {
        const detail = detailOf({ [option.option_id]: option }, option.option_id)
        return isDefaultDetail(detail) ? [] : [[String(option.option_id), detail]]
      })),
      isUtilityBuilding: Boolean(lot.is_utility_building),
    })),
  }
}

/** The Phase the form was opened with, in the shape of the form. */
export function openedPhaseForm(phase) {
  return { phaseName: phase.name, building: phase.building ?? '', lots: phase.lots ?? [] }
}

const FIELDS = [
  ['lotNumber', 'number', (lot) => (lot.isUtilityBuilding ? '' : text(lot.lotNumber))],
  ['utilityName', 'name', (lot) => (lot.isUtilityBuilding ? String(lot.utilityName ?? '').trim() : '')],
  ['planId', 'Plan', (lot) => String(lot.planId)],
  ['elevation', 'Elevation', (lot) => (lot.isUtilityBuilding ? '' : cleanElevation(lot.elevation))],
  ['reverse', 'Reverse', (lot) => String(Boolean(lot.reverse))],
]

const optionText = (lot, id) => (
  (lot.optionIds ?? []).map(String).includes(id) ? JSON.stringify(detailOf(lot.optionDetails, id)) : ''
)
const optionKeys = (...lots) => [...new Set(lots.flatMap((lot) => (lot.optionIds ?? []).map(String)))]
const sameOptions = (left, right) => optionKeys(left, right).every((id) => optionText(left, id) === optionText(right, id))
const sameLot = (left, right) => FIELDS.every(([, , read]) => read(left) === read(right)) && sameOptions(left, right)

const nameOf = (lot) => (lot.isUtilityBuilding ? String(lot.utilityName || 'Utility row') : `Lot ${lot.lotNumber}`)

function mergeLot(base, mine, latest, conflicts, kept) {
  const merged = { ...mine }
  const own = nameOf(latest)
  let taken = false
  for (const [field, label, read] of FIELDS) {
    const [b, m, l] = [read(base), read(mine), read(latest)]
    if (l === b || l === m) continue
    if (m === b) {
      merged[field] = latest[field]
      taken = true
    } else {
      conflicts.push(`${own}: ${label}`)
    }
  }

  const planMoved = String(base.planId) !== String(mine.planId) || String(base.planId) !== String(latest.planId)
  if (planMoved) {
    // The Options are of the Plan, so they go with whoever changed it.
    const mineMoved = String(base.planId) !== String(mine.planId)
    const [mover, other] = mineMoved ? [mine, latest] : [latest, mine]
    if (!sameOptions(other, base) && String(mine.planId) !== String(latest.planId)) conflicts.push(`${own}: Options`)
    else if (String(mine.planId) === String(latest.planId) && !sameOptions(mine, latest)) conflicts.push(`${own}: Options`)
    merged.optionIds = [...(mover.optionIds ?? [])]
    merged.optionDetails = { ...(mover.optionDetails ?? {}) }
  } else {
    const ids = []
    const details = {}
    for (const id of optionKeys(mine, latest, base)) {
      const [b, m, l] = [optionText(base, id), optionText(mine, id), optionText(latest, id)]
      let from = mine
      if (l !== b && l !== m) {
        if (m === b) {
          from = latest
          taken = true
        } else if (!conflicts.includes(`${own}: Options`)) {
          conflicts.push(`${own}: Options`)
        }
      }
      if (!optionText(from, id)) continue
      ids.push(Number(id))
      const detail = detailOf(from.optionDetails, id)
      if (!isDefaultDetail(detail)) details[id] = detail
    }
    merged.optionIds = ids
    merged.optionDetails = details
  }
  if (taken) kept.push(own)
  return merged
}

/** { form, conflicts, kept }: what to save, what both changed, and what others changed that stays. */
export function mergePhaseForm(base, mine, latest) {
  const conflicts = []
  const kept = []
  const merged = { ...mine }
  for (const [field, label] of [['phaseName', 'Phase code'], ['building', 'Building']]) {
    const [b, m, l] = [text(base[field]), text(mine[field]), text(latest[field])]
    if (l === b || l === m) continue
    if (m === b) {
      merged[field] = latest[field]
      kept.push(label)
    } else {
      conflicts.push(label)
    }
  }

  const byId = (form) => new Map(form.lots.filter((lot) => lot.id != null).map((lot) => [String(lot.id), lot]))
  const [baseLots, mineLots, latestLots] = [byId(base), byId(mine), byId(latest)]

  merged.lots = mine.lots.flatMap((lot) => {
    if (lot.id == null) return [lot]
    const opened = baseLots.get(String(lot.id))
    const current = latestLots.get(String(lot.id))
    if (!opened) return current ? [lot] : []
    if (!current) {
      // Someone removed it; it goes unless this person was changing it.
      if (sameLot(opened, lot)) kept.push(`${nameOf(opened)} (removed)`)
      else conflicts.push(`${nameOf(opened)}: it was removed`)
      return []
    }
    return [mergeLot(opened, lot, current, conflicts, kept)]
  })

  for (const [id, current] of latestLots) {
    if (mineLots.has(id)) continue
    const opened = baseLots.get(id)
    if (!opened) {
      merged.lots.push(current)
      kept.push(`${nameOf(current)} (added)`)
    } else if (!sameLot(opened, current)) {
      conflicts.push(`${nameOf(current)}: you removed it and someone changed it`)
    }
  }

  // Two people added, or renamed to, the same Lot.
  const numbers = merged.lots.filter((lot) => !lot.isUtilityBuilding).map((lot) => text(lot.lotNumber))
  const wasRepeated = new Set(mine.lots.map((lot) => text(lot.lotNumber)).filter((number, at, all) => all.indexOf(number) !== at))
  for (const number of new Set(numbers.filter((value, at) => numbers.indexOf(value) !== at))) {
    if (!wasRepeated.has(number)) conflicts.push(`Lot ${number}: someone added it too`)
  }
  return { form: merged, conflicts: [...new Set(conflicts)], kept }
}

const list = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)

export function phaseKeptMessage(kept) {
  return kept.length > 0 ? ` Changes someone else made meanwhile were kept: ${list(kept)}.` : ''
}
