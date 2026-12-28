// Saving an activity sends EXT, DM and HW together. When someone else changed it after it was opened,
// what they changed stays and what this person changed goes in; only an event both changed stops the
// save. The three versions have the shape of the save itself (toProductionActivityRpc):
// { p_lot_ids, p_stages, p_notes }. Pure.

const STAGE_LABELS = { EXT: 'EXT', SHUTTER: 'Shutter', DM: 'DM', HW: 'HW' }

const sameIds = (left, right) => (
  left.length === right.length && [...left].map(Number).sort((a, b) => a - b)
    .every((id, index) => id === [...right].map(Number).sort((a, b) => a - b)[index])
)

/** The activity as the save would send it untouched, from valtrim.production_activity_state or a loaded one. */
export function toActivityPayload({ notes, lotIds, stages }) {
  return {
    p_lot_ids: lotIds.map(Number),
    p_stages: stages.map((stage) => ({
      type: stage.type,
      orderMaterial: Boolean(stage.orderMaterial),
      schedules: stage.schedules.map((schedule) => ({
        id: Number(schedule.id),
        variant: schedule.variant,
        date: schedule.date,
        dateOwner: schedule.dateOwner || 'TENTATIVE',
        note: schedule.note?.trim() || null,
        lotIds: schedule.lotIds.map(Number),
        confirmed: Boolean(schedule.confirmed),
      })),
    })),
    p_notes: notes?.trim() || null,
  }
}

// What a stage says, to compare. An event with every Lot of the activity says so instead of naming
// them, so a Lot added to the Phase is not a change of each event.
function stageText(payload, type) {
  const stage = payload.p_stages.find((candidate) => candidate.type === type)
  if (!stage) return 'none'
  return JSON.stringify([
    Boolean(stage.orderMaterial),
    stage.schedules.map((schedule) => [
      schedule.id ?? null, schedule.variant, schedule.date, schedule.dateOwner || 'TENTATIVE', schedule.note || null, Boolean(schedule.confirmed),
      sameIds(schedule.lotIds, payload.p_lot_ids) ? 'all' : [...schedule.lotIds].map(Number).sort((a, b) => a - b),
    ]).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
  ])
}

/** A stage of one version with the Lots of another, or null when its divided dates would not have each Lot once. */
function withLots(payload, type, lotIds) {
  const stage = payload.p_stages.find((candidate) => candidate.type === type)
  if (!stage || sameIds(payload.p_lot_ids, lotIds)) return stage ?? null
  const schedules = stage.schedules.map((schedule) => (
    sameIds(schedule.lotIds, payload.p_lot_ids) ? { ...schedule, lotIds: [...lotIds] } : schedule
  ))
  const divided = schedules.filter((schedule) => schedule.variant === 'DIVISION').flatMap((schedule) => schedule.lotIds)
  if (divided.length > 0 && !sameIds(divided, lotIds)) return null
  return { ...stage, schedules }
}

/**
 * { payload, conflicts, kept }: what to save; the events both changed (then nothing is saved); and
 * the ones only the other person changed, that stay as they left them.
 */
export function mergeProductionActivity(base, mine, latest) {
  const conflicts = []
  const kept = []
  const pick = (label, b, m, l) => {
    if (m === l || l === b) return 'mine'
    if (m === b) {
      kept.push(label)
      return 'latest'
    }
    conflicts.push(label)
    return 'mine'
  }

  const types = [...new Set([...mine.p_stages, ...latest.p_stages].map((stage) => stage.type))]
  const lotIds = latest.p_lot_ids
  const stages = types.flatMap((type) => {
    const label = STAGE_LABELS[type] ?? type
    const from = pick(label, stageText(base, type), stageText(mine, type), stageText(latest, type))
    if (from === 'latest') return latest.p_stages.filter((stage) => stage.type === type)
    if (!mine.p_stages.some((stage) => stage.type === type)) return []
    const stage = withLots(mine, type, lotIds)
    if (stage) return [stage]
    if (!conflicts.includes(label)) conflicts.push(label)
    return []
  })
  const notes = pick('Notes', base.p_notes || null, mine.p_notes || null, latest.p_notes || null) === 'latest'
    ? latest.p_notes
    : mine.p_notes

  return { payload: { ...mine, p_lot_ids: [...lotIds], p_stages: stages, p_notes: notes }, conflicts, kept }
}

const list = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)

export function activityConflictMessage(conflicts) {
  return `Someone else changed ${list(conflicts)} while you had this open. Nothing was saved, so their change is not lost. Close it and open the event again to see it, then make your change.`
}

export function activityKeptMessage(kept) {
  return kept.length > 0 ? ` ${list(kept)} was changed by someone else meanwhile and stays as they left it.` : ''
}
