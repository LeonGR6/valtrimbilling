// Which Hyphen orders are extra work, and what their Extra / CO would say. Pure: no I/O
// (tests/change-order-hyphen-extras.test.mjs). A person confirms before anything is created.
//
// - "ExtraPO" with an amount: extra work, or a back charge when it is negative. At $0 it is a warranty visit.
// - "PurchaseOrder": the contract itself, paid through Draw Packages. It is only extra work when a line says so
//   ("(2) Spring Hinges - CO 3"): some builders send their Change Orders this way. A line of the base house is the
//   contract even when it names one ("Base Model, ..., C/O #1: PO Price Update"): that only tells why its price changed.

const text = (value) => String(value ?? '').trim()
const SAYS_EXTRA = /\bC\/?O\s*#?\s*[0-9]|\bchange\s+order\b|\bback\s*charge\b|\bEPO\b/iu
const BASE_HOUSE = /^[\s_]*(?:CONTRACT\s+)?_*\s*base\s+model\b/iu

/** 'EXTRA', 'BACK_CHARGE', or null when the order is not extra work. */
export function extraKind(order) {
  const total = Number(order.total)
  if (!order.hasOriginal || !Number.isFinite(total) || total === 0) return null
  const extra = order.type === 'ExtraPO' || order.lines.some((line) => SAYS_EXTRA.test(line) && !BASE_HOUSE.test(line))
  if (!extra) return null
  return total < 0 ? 'BACK_CHARGE' : 'EXTRA'
}

/** What the builder wrote without Hyphen's own marks: "_Lot 75 - Hinges" → "Lot 75 - Hinges". */
function cleanLine(value) {
  return text(value).replace(/^(?:CONTRACT\s+)?_+\s*/u, '').replace(/\s+/gu, ' ')
}

/**
 * The Scope of Work of the Extra / CO: what the lines say, with the builder's note as the reason. `hasReason` is
 * false for a back charge that explains nothing.
 */
export function extraScope(order) {
  const lines = [...new Set(order.lines.map(cleanLine).filter(Boolean))]
  const note = order.notes.map((value) => text(value).replace(/\s+/gu, ' ')).filter(Boolean).join(' ')
  // "Back Charge EPO" is only the name of the order: the reason is in the note.
  const onlyAName = lines.every((line) => /^back\s*charge(\s+EPO)?$/iu.test(line))
  if (onlyAName) return { scope: note ? `Back charge: ${note}` : 'Back charge', hasReason: Boolean(note) }
  return { scope: [lines.join('; '), note].filter(Boolean).join(' - ').slice(0, 1000), hasReason: true }
}

/** One order as this page reads it, from valtrim.spconnect_extra_orders(). */
export function toHyphenExtra(row) {
  return {
    orderId: Number(row.order_id),
    poNumber: text(row.po_number),
    type: row.order_type ?? null,
    status: row.status,
    hasOriginal: Boolean(row.has_original),
    issueDate: row.issue_date ?? null,
    completedAt: row.completed_at ?? null,
    total: row.order_total === null || row.order_total === undefined ? null : Number(row.order_total),
    notes: Array.isArray(row.notes) ? row.notes : [],
    subdivision: row.subdivision ?? null,
    lot: text(row.lot).replace(/^0+(?=[0-9])/u, ''),
    jobId: row.job_id ?? null,
    jobCode: row.job_code ?? null,
    community: row.community ?? null,
    dismissed: Boolean(row.dismissed),
    lines: (Array.isArray(row.lines) ? row.lines : []).map((line) => text(line.description)),
    changeOrders: (Array.isArray(row.change_orders) ? row.change_orders : []).map((changeOrder) => ({
      id: Number(changeOrder.id),
      number: changeOrder.number,
      status: changeOrder.status,
      amount: Number(changeOrder.amount),
      jobCode: changeOrder.job_code,
      community: changeOrder.community,
      lots: changeOrder.lots ?? '',
    })),
    withoutPo: row.without_po ? { id: Number(row.without_po.id), number: row.without_po.number } : null,
  }
}

/**
 * What to do with the orders:
 * - ready: extra work with no Extra / CO yet, filled in, to confirm.
 * - waiting: the same, but its community has no Job.
 * - finished: the builder accepted the work and the Extra / CO is still not approved, so it cannot be billed yet.
 * - different: Hyphen cancelled the order or has another amount than its Extra / CO.
 * - dismissed: a person said they are not an Extra / CO.
 */
export function groupHyphenExtras(orders) {
  const groups = { ready: [], waiting: [], finished: [], different: [], dismissed: [] }
  for (const order of orders) {
    if (order.changeOrders.length > 0) {
      const open = order.changeOrders.filter((changeOrder) => changeOrder.status !== 'CANCELLED')
      if (open.length === 0) continue // It was cancelled here: a person already decided.
      if (order.status === 'CANCELLED') {
        groups.different.push(...open.map((changeOrder) => ({ order, changeOrder, reason: 'cancelled' })))
        continue
      }
      // One PO on several Extras / COs: together they are the order.
      const amount = open.reduce((sum, changeOrder) => sum + changeOrder.amount, 0)
      if (order.hasOriginal && order.total && Math.abs(order.total - amount) > 0.01) {
        groups.different.push({ order, changeOrder: open[0], amount, reason: 'amount' })
      }
      if (order.status === 'COMPLETE') {
        groups.finished.push(...open
          .filter((changeOrder) => changeOrder.status !== 'APPROVED' && changeOrder.amount > 0)
          .map((changeOrder) => ({ order, changeOrder })))
      }
      continue
    }

    const kind = extraKind(order)
    if (!kind || order.status === 'CANCELLED' || !order.poNumber) continue
    const item = { ...order, kind, ...extraScope(order) }
    if (order.dismissed) groups.dismissed.push(item)
    else if (order.jobId) groups.ready.push(item)
    else groups.waiting.push(item)
  }
  return groups
}

/** What the database receives for the orders left ticked. */
export function toCreateExtrasPayload(items) {
  return items.map((item) => ({
    order_id: item.orderId,
    scope: item.scope,
    ...(item.withoutPo ? { change_order_id: item.withoutPo.id } : {}),
  }))
}

/** "6 Extras / COs created. PO # added to CO-0016." */
export function describeCreatedExtras(results) {
  const created = results.filter((result) => !result.linked)
  const linked = results.filter((result) => result.linked)
  return [
    created.length === 1 && `${created[0].number} created. It is waiting for approval.`,
    created.length > 1 && `${created.length} Extras / COs created. They are waiting for approval.`,
    linked.length > 0 && `PO # added to ${linked.map((result) => result.number).join(', ')}.`,
  ].filter(Boolean).join(' ')
}
