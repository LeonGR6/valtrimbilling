// What KB Home already pays and no Package bills yet, one suggestion per Job. Pure: no I/O
// (tests/kb-ready-to-bill.test.mjs).

import { formatLotRanges } from './lotRanges.js'

const cents = (value) => Math.round((Number(value) || 0) * 100)
const cellKey = (lotId, drawIndex) => `${lotId}|${drawIndex}`

/**
 * One suggestion per Job, the largest amount first, in the shape the suggestion cards and Create Package read. `rows`
 * are the `ready` ones of valtrim.kb_portal_ready_to_bill(). A cell a Package took since they were read is left out,
 * and so is one of a Job or Lot that is not loaded.
 */
export function buildKbReadySuggestions({ rows = [], jobs = [], packages = [] }) {
  const billed = new Set(packages
    .filter((record) => record.status !== 'CANCELLED')
    .flatMap((record) => (record.selections ?? []).map(({ lotId, drawIndex }) => cellKey(lotId, drawIndex))))
  const jobById = new Map(jobs.map((job) => [String(job.id), job]))
  const byJob = new Map()

  for (const row of rows) {
    const job = jobById.get(String(row.jobId))
    const phase = job?.sequenceSheet?.phases?.find((candidate) => String(candidate.id) === String(row.phaseId))
    const lot = phase?.lots?.find((candidate) => String(candidate.id) === String(row.lotId))
    const drawIndex = Number(row.draw) - 1
    if (!lot || billed.has(cellKey(lot.id, drawIndex))) continue

    const found = byJob.get(String(job.id)) ?? { job, cells: [] }
    found.cells.push({
      phase, lotId: lot.id, lotNumber: String(row.lotNumber), drawIndex, amount: cents(row.amount),
      readAt: row.readAt, readFailed: Boolean(row.readFailed),
    })
    byJob.set(String(job.id), found)
  }

  return [...byJob.values()].map(({ job, cells }) => {
    const phases = [...new Set(cells.map(({ phase }) => phase))]
    const draws = [...new Set(cells.map(({ drawIndex }) => drawIndex))].sort((left, right) => left - right)
    return {
      job,
      phases,
      initialPhaseId: phases[0].id,
      initialSelections: cells.map(({ phase, lotId, drawIndex }) => ({ phaseId: phase.id, lotId, drawIndex })),
      draws: draws.map((drawIndex) => ({
        drawNumber: drawIndex + 1,
        lots: formatLotRanges(cells.filter((cell) => cell.drawIndex === drawIndex).map(({ lotNumber }) => lotNumber)),
      })),
      amount: cells.reduce((sum, cell) => sum + cell.amount, 0) / 100,
      readAt: cells.map(({ readAt }) => readAt).filter(Boolean).sort()[0] ?? null,
      readFailed: cells.some(({ readFailed }) => readFailed),
    }
  }).sort((left, right) => right.amount - left.amount)
}
