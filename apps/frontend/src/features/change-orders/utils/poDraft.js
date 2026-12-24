import { emptyChangeOrder } from '../data/changeOrders.js'
import { changeOrderProblems, toCreateChangeOrderRpc } from '../services/changeOrderRecord.js'
import { coveredLots } from './coverage.js'
import { prefillFromPo, samePoNumber } from './poPrefill.js'
import { buildChangeOrderLines, buildPlaceLines, summarizeChangeOrderLines } from './pricing.js'

// A Draft Extra / CO made straight from an order read from the builder's PO, without the form: what the
// form would be filled with (`prefillFromPo`) is checked like the form checks it, and when nothing is
// missing it is what `create_change_order` is called with. An order that still needs a person (one amount
// for several Lots, a line with no place, no order number) is not saved half-filled: it says what is
// missing and waits to be opened in the form, already filled with the rest.

/**
 * What to do with `order` (as `toPoOrder` gives it) for `job` (a Job of the app, with its Sequence Sheet):
 *   { ok: true, rpc, filled, notes, lines, total }   the arguments of `create_change_order` for a Draft;
 *   { ok: false, reasons, filled, notes, lines, total }   why a person must finish it in the form.
 * `notes` are things to look at either way; `lines` how many lines it has and `total` what they add up to.
 */
export function draftFromPo(order, job) {
  const { changes, filled, notes, checks } = prefillFromPo(order, job)
  const values = {
    ...emptyChangeOrder,
    ...changes,
    jobId: job.id,
    builderId: job.builderId,
    community: job.community ?? '',
    status: 'DRAFT',
  }
  const extraNotes = []
  if (!String(values.requestedBy ?? '').trim()) {
    // Who asked for it is required; a PO that does not say gets the Builder, to be corrected on review.
    values.requestedBy = String(job.builder ?? '').trim().slice(0, 100)
    if (values.requestedBy) {
      extraNotes.push(`The PO does not say who asked for it: "${values.requestedBy}" was written in Requested By. Change it if you know who it was.`)
    }
  }

  const rows = coveredLots(job, {
    mode: 'lots',
    lotIds: values.lotIds,
    recordIds: values.recordIds,
    planIds: values.planIds,
  })
  const lines = buildChangeOrderLines(rows, {
    defaultScope: values.defaultScope,
    defaultAmount: values.defaultAmount,
    lineOverrides: values.lineOverrides,
    rulesByPlan: null,
  })
  const places = buildPlaceLines(values.placeLines)
  const total = summarizeChangeOrderLines(lines, places).total

  const reasons = changeOrderProblems(values, { lines, places }).map((problem) => problem.message)
  // Without its number a second upload of the same PO could not be told from the first.
  if (!order.number) reasons.unshift('The PO has no order number printed.')
  if ((order.lines ?? []).some((line) => (line.lots ?? []).length === 0 && line.plan && !line.place)) {
    reasons.push('The PO charges a Plan without Lots: choose the coverage.')
  }
  // A price per Lot that does not add up (Lots read against Lots charged, or against the amount printed).
  reasons.push(...checks)

  // The checks are said once, as reasons.
  const result = {
    filled,
    notes: [...extraNotes, ...notes.filter((note) => !checks.includes(note))],
    lines: lines.length + places.length,
    total,
  }
  if (reasons.length > 0) return { ok: false, reasons, ...result }
  return {
    ok: true,
    rpc: toCreateChangeOrderRpc(values, { lines, places, links: {}, status: 'DRAFT' }),
    ...result,
  }
}

/**
 * The Extras / COs of the Job that already carry the number of `order` (`existing` as
 * `listJobChangeOrderPoNumbers` gives them): a PO is not turned into an Extra / CO twice.
 */
export function changeOrdersOfPo(order, existing = []) {
  if (!order.number) return []
  return existing.filter((changeOrder) => samePoNumber(changeOrder.poCoNumber, order.number))
}
