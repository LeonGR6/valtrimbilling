// The Lots of KB Orders in sections: each Job, and inside it each Phase. Pure: no I/O (tests/kb-sections.test.mjs).

import { formatPhaseBuilding } from '../../sequence-sheets/utils/phaseBuildingCodes.js'
import { houseKey } from './kbHouse.js'

export const NO_LOT = 'NO_LOT'
const NO_PHASE = 'NO_PHASE'
const bySize = new Intl.Collator('en', { numeric: true })

/** The Phase of a Lot, as it goes in the address of the page. A Phase with two Buildings is two of them. */
export const phaseOf = (lot) => (lot.phaseId ? String(lot.phaseId) : lot.status === NO_LOT ? NO_LOT : NO_PHASE)

function phaseLabel(lot, buildings) {
  const key = phaseOf(lot)
  if (key === NO_LOT) return 'Not in Valtrim'
  if (key === NO_PHASE) return 'Without a Phase'
  return formatPhaseBuilding(lot.phase, buildings?.get(key)) || 'Phase without a name'
}

/** { phase id: Building }, from the Jobs the app already has. */
export const buildingsOf = (jobs) => new Map(
  jobs.flatMap((job) => (job.sequenceSheet?.phases ?? []).map((phase) => [String(phase.id), phase.building])),
)

/** The houses of the PDFs do not say their Phase: it is the one of the same Lot in the comparison. */
export function withPhases(houses, lots) {
  const known = new Map(lots.map((lot) => [houseKey(lot), lot]))
  return houses.map((house) => {
    const lot = known.get(houseKey(house))
    return { ...house, phaseId: lot?.phaseId ?? null, phase: lot?.phase ?? null, status: lot?.status ?? null }
  })
}

/**
 * [{ key, jobCode, jobCommunity, communities, lots, phases: [{ key, label, lots }] }]. Jobs and Phases go by number, what is not
 * in Valtrim last, and the Lots keep the order they came in.
 */
export function sectionLots(lots, buildings) {
  const jobs = new Map()
  for (const lot of lots) {
    const jobKey = String(lot.jobId)
    if (!jobs.has(jobKey)) jobs.set(jobKey, { key: jobKey, jobCode: lot.jobCode, jobCommunity: lot.jobCommunity, communities: [], lots: [], phases: new Map() })
    const job = jobs.get(jobKey)
    if (!job.communities.includes(lot.community)) job.communities.push(lot.community)
    const phaseKey = phaseOf(lot)
    if (!job.phases.has(phaseKey)) job.phases.set(phaseKey, { key: phaseKey, label: phaseLabel(lot, buildings), lots: [] })
    job.phases.get(phaseKey).lots.push(lot)
  }
  const last = ({ key }) => (key === NO_LOT ? 2 : key === NO_PHASE ? 1 : 0)
  return [...jobs.values()]
    .map((job) => {
      const phases = [...job.phases.values()].sort((a, b) => last(a) - last(b) || bySize.compare(a.label, b.label))
      return { ...job, phases, lots: phases.flatMap((phase) => phase.lots) }
    })
    .sort((a, b) => bySize.compare(a.jobCode ?? '', b.jobCode ?? ''))
}

/** The Lots of one Job, or of one of its Phases. Nothing chosen: all of them. */
export const inScope = (lots, { job, phase }) => lots.filter((lot) => (
  (!job || String(lot.jobId) === job) && (!phase || phaseOf(lot) === phase)
))

/** What the address asks for, without a Job or a Phase that is not there (an old link). */
export function knownScope(sections, { job, phase }) {
  const chosen = sections.find(({ key }) => key === job)
  if (!chosen) return { job: '', phase: '' }
  return { job, phase: chosen.phases.some(({ key }) => key === phase) ? phase : '' }
}

/** What the differences of a section add up to. A dollar or less per Lot is only the rounding of KB Home. */
export function sectionDifference(lots) {
  const real = lots.map(({ difference }) => difference ?? 0).filter((value) => Math.abs(value) > 1)
  return { count: real.length, total: Math.round(real.reduce((sum, value) => sum + value, 0) * 100) / 100 }
}
