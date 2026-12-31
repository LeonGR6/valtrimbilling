// What a Package bills, as the email to the Builder says it: Phase, Building, Lots and Draws.
// The Package's own number (DP-, CP-, ...) is internal and is never part of it.

import { formatPhaseBuilding, normalizePhaseCode } from '../../sequence-sheets/utils/phaseBuildingCodes.js'
import { formatLotRanges } from './lotRanges.js'

const EVENT_NAMES = { EXT: 'Exterior Frames', DM: 'Doors & Molding', HW: 'Hardware' }

const naturalCompare = (left, right) => String(left).localeCompare(String(right), 'en', {
  numeric: true,
  sensitivity: 'base',
})
const oneLine = (text) => String(text ?? '').replace(/\s+/gu, ' ').trim()

function drawWork(number, name) {
  if (number == null) return null
  const drawName = oneLine(name)
  return { order: Number(number), text: `Draw ${number}${drawName ? ` - ${drawName}` : ''}` }
}

// The Hardware or the Utility billed by a Calendar event is on no Draw: it goes after them.
function eventWork(kind, event) {
  return event ? { order: Number.MAX_SAFE_INTEGER, text: `${kind} (${EVENT_NAMES[event] ?? event})` } : null
}

function toItem(line, work) {
  const isUtility = Boolean(line.isUtilityBuilding)
  return {
    phase: line.phaseCode,
    building: line.building,
    lot: isUtility ? '' : oneLine(line.lotNumber),
    place: isUtility ? oneLine(line.utilityLabel ?? line.lotNumber) : '',
    work,
  }
}

const drawItems = (record) => (record.persistedDrawLines ?? [])
  .map((line) => toItem(line, drawWork(line.drawIndex == null ? null : line.drawIndex + 1, line.drawName)))
const hardwareItems = (record) => (record.persistedHardwareLines ?? [])
  .map((line) => toItem(line, eventWork('Hardware', line.hardwareEventType)))
const utilityItems = (record) => (record.persistedUtilityLines ?? [])
  .map((line) => toItem(line, eventWork('Utility', line.utilityEventType)))

// A Retention Release only keeps which lines it releases: what they are is on the Packages that billed them.
function retentionItems(release, packages) {
  const byId = new Map(packages.map((record) => [String(record.id), record]))
  const linesOf = (packageId, field) => byId.get(String(packageId))?.[field] ?? []

  return [
    ...(release?.sourceLines ?? []).flatMap((source) => drawItems({
      persistedDrawLines: linesOf(source.sourcePackageId, 'persistedDrawLines').filter((line) => (
        String(line.lotId) === String(source.sourceLotId) && String(line.drawId) === String(source.sourceDrawId)
      )),
    })),
    ...(release?.sourceHardwareLines ?? []).flatMap((source) => hardwareItems({
      persistedHardwareLines: linesOf(source.sourcePackageId, 'persistedHardwareLines')
        .filter((line) => String(line.id) === String(source.sourceHardwareLineId)),
    })),
    ...(release?.sourceUtilityLines ?? []).flatMap((source) => utilityItems({
      persistedUtilityLines: linesOf(source.sourcePackageId, 'persistedUtilityLines')
        .filter((line) => String(line.id) === String(source.sourceUtilityLineId)),
    })),
    ...(release?.sourceOptionLines ?? []).flatMap((source) => linesOf(source.sourcePackageId, 'persistedOptionLines')
      .filter((line) => String(line.lotId) === String(source.sourceLotId)
        && String(line.optionId) === String(source.sourceOptionId)
        && Number(line.unitNo ?? 1) === Number(source.sourceUnitNo ?? 1))
      .map((line) => toItem(line, null))),
  ]
}

function changeOrderItem(line) {
  const scope = oneLine(line.scope)
  return {
    phase: line.isPlace ? line.billingPhase : line.phase,
    building: line.isPlace ? line.billingBuilding : line.building,
    lot: line.isPlace ? '' : oneLine(line.lot),
    place: line.isPlace ? oneLine(line.location) : '',
    work: scope ? { order: 0, text: scope } : null,
  }
}

function itemsOf(record, { packages, changeOrderLines }) {
  switch (record.packageType) {
    case 'CHANGE_ORDER':
      return changeOrderLines.map(changeOrderItem)
    case 'RETENTION_RELEASE':
      return retentionItems(record.retentionRelease, packages)
    case 'PRICE_ADJUSTMENT':
      return (record.priceAdjustment?.lines ?? []).map((line) => (
        toItem(line, drawWork(line.drawNumber, '') ?? eventWork('Hardware', line.hardwareEventType))
      ))
    case 'OPTIONS':
      return (record.persistedOptionLines ?? []).map((line) => toItem(line, null))
    default:
      return [...drawItems(record), ...hardwareItems(record), ...utilityItems(record)]
  }
}

// "Lots 1-4, 7 · Utility 1", or '' when there is neither.
function placesText(items) {
  const lots = [...new Set(items.map((item) => item.lot).filter(Boolean))]
  const places = [...new Set(items.map((item) => item.place).filter(Boolean))].sort(naturalCompare)
  return [formatLotRanges(lots), ...places].filter(Boolean).join(' · ')
}

/**
 * What the Package bills, one entry per Phase and Building in natural order:
 * `{ phase, title: "Phase 5 · Building 5", places: "Lots 23–28", works: [{ text, places }] }`. A work (a Draw, or the
 * Scope of Work of an Extra / CO) only has its own `places` when it is not on everything the entry covers.
 * `packages` are the Job's (a Retention Release reads its Draws from them) and `changeOrderLines` the lines of the
 * Extra / CO a CHANGE_ORDER Package invoices.
 */
export function packageEmailScope(record, { packages = [], changeOrderLines = [] } = {}) {
  const groups = new Map()
  for (const item of itemsOf(record, { packages, changeOrderLines })) {
    const title = formatPhaseBuilding(item.phase, item.building)
    if (!groups.has(title)) groups.set(title, { phase: normalizePhaseCode(item.phase), title, items: [] })
    groups.get(title).items.push(item)
  }

  return [...groups.values()]
    .sort((left, right) => naturalCompare(left.title, right.title))
    .map(({ phase, title, items }) => {
      const places = placesText(items)
      const works = new Map()
      for (const item of items) {
        if (!item.work) continue
        const work = works.get(item.work.text) ?? { ...item.work, items: [] }
        work.items.push(item)
        works.set(item.work.text, work)
      }
      return {
        phase,
        title,
        places,
        works: [...works.values()]
          .sort((left, right) => left.order - right.order || naturalCompare(left.text, right.text))
          .map((work) => {
            const own = placesText(work.items)
            return { text: work.text, places: own === places ? '' : own }
          }),
      }
    })
}

/** "Phase 5", "Phases 1, 2, 10", or '' when what is billed has no Phase. */
export function emailPhasesText(scope) {
  const phases = [...new Set(scope.map((entry) => entry.phase).filter(Boolean))].sort(naturalCompare)
  if (phases.length === 0) return ''
  return `${phases.length === 1 ? 'Phase' : 'Phases'} ${phases.join(', ')}`
}

/** The entries as the lines of the email; `detailed` false leaves only the Lots. */
export function emailScopeText(scope, { detailed = true } = {}) {
  return scope
    .map((entry) => [
      entry.title,
      entry.places,
      ...(detailed ? entry.works.map((work) => `${work.text}${work.places ? `: ${work.places}` : ''}`) : []),
    ].filter(Boolean).join('\n'))
    .filter(Boolean)
    .join('\n\n')
}
