import { PO_KIND_LABELS, describeOrderLots } from '../services/changeOrderPoFileRecord.js'
import { chargedText, orderCharges } from './chargedLots.js'
import { changeOrdersOfPo, draftFromPo } from './poDraft.js'

// The "upload the PO first" screen, without the network: what each order read from a PDF needs next and
// how a PDF reads in a line. The hook `usePoImport` does the uploading, reading and saving.

const money = (value) => `$${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** "Purchase Order 4010-C-003232 · Lots 4, 6 · $3,379.20". */
export function poOrderLabel(order) {
  const kind = order.kindLabel ?? PO_KIND_LABELS[order.kind] ?? 'Order'
  return [
    order.number ? `${kind} ${order.number}` : `${kind} without a number`,
    describeOrderLots(order),
    order.total === null || order.total === undefined ? null : money(order.total),
  ].filter(Boolean).join(' · ')
}

/**
 * Where an order stands once its Job is known:
 *   { state: 'exists', changeOrders }            its PO / CO # is already on Extras / COs of the Job;
 *   { state: 'charged', changeOrders, lots, draft }
 *                                                every Lot of it is already charged for the same amount by
 *                                                other Extras / COs (a "Specific plan types" rule, an earlier
 *                                                PO): a Draft would charge them twice;
 *   { state: 'ready', draft }                    nothing is missing: a Draft can be created as it is;
 *   { state: 'review', reasons, notes }          a person must finish it in the form (some of its Lots
 *                                                already charged is one of the reasons).
 * `existing` are the Extras / COs of the Job with a PO / CO # (`listJobChangeOrderPoNumbers`), `charged` what
 * the live Extras / COs of the Job charge (`toChargedLine`). With `ignoreCharged` the person already said it
 * is other work.
 */
export function orderNextStep(order, job, existing = [], charged = [], { ignoreCharged = false } = {}) {
  const changeOrders = changeOrdersOfPo(order, existing)
  if (changeOrders.length > 0) return { state: 'exists', changeOrders }
  const draft = draftFromPo(order, job)
  const overlap = ignoreCharged ? { all: false, some: false, lots: [] } : orderCharges(order, charged)
  if (overlap.all) {
    return { state: 'charged', changeOrders: overlap.changeOrders, lots: overlap.lots, draft, notes: draft.notes }
  }
  if (overlap.some) {
    return {
      state: 'review',
      reasons: [`${chargedText(overlap.lots)} Take them off or confirm it is other work.`, ...(draft.ok ? [] : draft.reasons)],
      notes: draft.notes,
    }
  }
  if (draft.ok) return { state: 'ready', draft, notes: draft.notes }
  return { state: 'review', reasons: draft.reasons, notes: draft.notes }
}

/**
 * The Extra / CO whose PO / CO # the PO's number can be written on, when every Lot of the PO is charged by
 * one Extra / CO that has no PO / CO # yet (the one a "Specific plan types" rule made, typically); else null.
 */
export function poNumberTarget(outcome) {
  if (outcome?.state !== 'charged' || outcome.changeOrders.length !== 1) return null
  const [changeOrder] = outcome.changeOrders
  return changeOrder.poCoNumber ? null : changeOrder
}

/** The form of a new Extra / CO, opened filled from one order of a PDF. */
export function reviewPath(jobId, fileId, orderId) {
  const query = new URLSearchParams({ job: String(jobId), poFile: String(fileId), poOrder: String(orderId) })
  return `/change-orders/new?${query}`
}

/** What a PDF prints about whose it is, for the person who has to choose its Job: "KB Home · Monet at Contour". */
export function poPrintedProject(orders = []) {
  const seen = new Set()
  const parts = []
  for (const order of orders) {
    for (const value of [order.builder, order.project, order.community]) {
      const text = String(value ?? '').trim()
      if (text && !seen.has(text.toLowerCase())) {
        seen.add(text.toLowerCase())
        parts.push(text)
      }
    }
  }
  return parts.slice(0, 4).join(' · ')
}

// What an order of a PDF can still become: a Draft to create or finish, or one to look at before.
const OPEN_STATES = ['review', 'failed', 'ready', 'charged']

/** How many orders of a PDF (`item` as `usePoImport` keeps it) still wait for their Extra / CO. */
export function openOrderCount(item) {
  return Object.values(item?.outcomes ?? {}).filter((outcome) => OPEN_STATES.includes(outcome.state)).length
}

/**
 * The PDFs whose Extras / COs are still to be created, as they were saved (not the ones being uploaded now): read,
 * and waiting for their Job or with an order to review, to finish in the form or to create as a Draft.
 */
export function pendingPoItems(items = []) {
  return items.filter((item) => !item.fresh && item.phase === 'ready' && !item.busy
    && (!item.jobId || openOrderCount(item) > 0))
}

/**
 * What a batch of PDFs came to, in words: "3 Drafts created · 1 to review · 1 PDF needs its Job".
 * `items` as the hook keeps them (`outcomes` by order id, `jobId`, `phase`).
 */
export function importSummary(items = []) {
  let created = 0
  let review = 0
  let exists = 0
  let needJob = 0
  let failed = 0
  for (const item of items) {
    if (item.phase === 'failed') failed += 1
    else if (item.phase === 'ready' && !item.jobId) needJob += 1
    for (const outcome of Object.values(item.outcomes ?? {})) {
      if (outcome.state === 'created') created += 1
      else if (outcome.state === 'review' || outcome.state === 'failed' || outcome.state === 'ready') review += 1
      else if (outcome.state === 'exists' || outcome.state === 'charged') exists += 1
    }
  }
  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`
  return [
    created > 0 && `${plural(created, 'Draft', 'Drafts')} created`,
    review > 0 && `${review} to review`,
    exists > 0 && `${exists} already on an Extra / CO`,
    needJob > 0 && `${plural(needJob, 'PDF needs', 'PDFs need')} ${needJob === 1 ? 'its' : 'their'} Job`,
    failed > 0 && `${plural(failed, 'PDF', 'PDFs')} could not be read`,
  ].filter(Boolean).join(' · ')
}

/**
 * The Draft to open right away, when the person uploaded one PDF with one order and its Draft was created:
 * the id of the Extra / CO, or null (several orders, or anything left to decide, stay on the screen).
 */
export function singleDraftToOpen(items = []) {
  if (items.length !== 1) return null
  const outcomes = Object.values(items[0].outcomes ?? {})
  return outcomes.length === 1 && outcomes[0].state === 'created' ? outcomes[0].changeOrderId : null
}
