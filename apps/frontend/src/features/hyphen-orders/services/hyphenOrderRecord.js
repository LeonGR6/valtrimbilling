// What the Hyphen Orders page reads from a stored SPConnect message, and the
// Order Response, Change Order Response and ASN it prepares for Postman. Pure:
// no I/O, so every rule is tested on its own (tests/hyphen-orders.test.mjs).
//
// The payload comes from valtrim.spconnect_message(), already without the
// homeowner. Hyphen's own shapes (spec v13 and what UAT sent):
// - Order lines: builderLineItemNum, builderSupplierSKU, builderTotalQuantity, total, itemOptions.
// - Change Order lines: { changeCode, originalLineNum, originalItemDetailWithChanges: <Order line> }, or the
//   Order line itself; every CO resends ALL the lines, a quantity change is a -1 line plus a new one.
// - Goods Receipt lines: builderLineItemNumber, quantities { received, damaged, ... }.
// - Dates without a zone are US Central time (CST, CDT in summer).

export const KIND_LABELS = {
  ORDER: 'Order',
  CHANGE_ORDER: 'Change Order',
  GOODS_RECEIPT: 'Goods Receipt',
  UNKNOWN: 'Unrecognized',
}

const CENTRAL_TIME_ZONE = 'America/Chicago'

function objectOf(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null
}

function textOf(value) {
  if (value === null || value === undefined || typeof value === 'object') return null
  const text = String(value).trim()
  return text === '' ? null : text
}

function numberOf(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function round(value, places = 4) {
  const factor = 10 ** places
  return Math.round(value * factor) / factor
}

/** What the list shows for a row of valtrim.spconnect_inbox(). */
export function toInboxRow(row) {
  const cancellation = textOf(row.purpose)?.toLowerCase() === 'cancellation'
  return {
    id: Number(row.id),
    environment: row.environment,
    kind: row.kind,
    kindLabel: cancellation ? 'Cancellation' : (KIND_LABELS[row.kind] ?? row.kind),
    isCancellation: cancellation,
    orderId: row.order_id === null ? null : Number(row.order_id),
    poNumber: row.po_number ?? null,
    purpose: row.purpose ?? null,
    changeType: row.change_type ?? null,
    changeOrderSequence: row.change_order_sequence ?? null,
    receiptId: row.receipt_id ?? null,
    builderName: row.builder_name ?? null,
    accountNumber: row.account_number ?? null,
    builderId: row.builder_id === null || row.builder_id === undefined ? null : Number(row.builder_id),
    valtrimBuilderName: row.valtrim_builder_name ?? null,
    subdivision: row.subdivision ?? null,
    lot: row.lot ?? null,
    plan: row.plan ?? null,
    taskName: row.task_name ?? null,
    orderTotal: numberOf(row.order_total),
    lineCount: row.line_count === null ? null : Number(row.line_count),
    startDate: textOf(row.start_date)?.slice(0, 10) ?? null,
    endDate: textOf(row.end_date)?.slice(0, 10) ?? null,
    issueDate: row.issue_date ?? null,
    receivedAt: row.received_at,
    reviewedAt: row.reviewed_at ?? null,
    reviewedByName: row.reviewed_by_name ?? null,
    reviewNote: row.review_note ?? null,
  }
}

/** The words a search looks in. */
export function searchText(row) {
  return [
    row.orderId, row.poNumber, row.builderName, row.valtrimBuilderName, row.accountNumber, row.subdivision, row.lot, row.plan,
    row.taskName, row.kindLabel, row.changeType, row.reviewNote, row.jobCode, row.jobCommunity, row.address,
  ].filter((value) => value !== null && value !== undefined).join(' ').toLowerCase()
}

/** Value of the Builder filter for messages whose Hyphen account has no Valtrim Builder. */
export const NO_BUILDER = 'none'

/** builder: 'all', NO_BUILDER, or a Valtrim Builder id. */
export function filterInbox(rows, { status = 'pending', search = '', builder = 'all' } = {}) {
  const words = search.trim().toLowerCase().split(/\s+/u).filter(Boolean)
  return rows.filter((row) => {
    if (status === 'pending' && row.reviewedAt) return false
    if (status === 'reviewed' && !row.reviewedAt) return false
    if (builder === NO_BUILDER && row.builderId !== null) return false
    if (builder !== 'all' && builder !== NO_BUILDER && row.builderId !== Number(builder)) return false
    if (!words.length) return true
    const text = searchText(row)
    return words.every((word) => text.includes(word))
  })
}

export const ORDER_STATUS_LABELS = {
  OPEN: 'Open',
  COMPLETE: 'Complete',
  CANCELLED: 'Cancelled',
}

/** How an order is tied to a Valtrim Job and Lot (migration 20270107121000). */
export const LINK_STATUS_LABELS = {
  LINKED: 'Linked',
  NO_DATA: 'No community or Lot',
  NO_JOB: 'No Valtrim Job',
  NO_LOT: 'Lot not in the Job',
  SEVERAL_LOTS: 'Several Lots match',
}

// Tooltip texts of the badges on the Hyphen Orders page.

/** What each kind of Hyphen message is. */
export const KIND_HELP = {
  ORDER: 'A new purchase order the builder sent through Hyphen.',
  CHANGE_ORDER: 'A change to an order already sent: lines, quantities, prices or dates. Hyphen resends every line of the order.',
  GOODS_RECEIPT: 'The builder confirms in Hyphen that the work or material was received.',
  UNKNOWN: 'Hyphen sent a message Valtrim does not recognize. Open it to see what came.',
  CANCELLATION: 'The builder cancelled this order in Hyphen.',
}

/** The help of a kind badge; a cancellation has its own. */
export function kindHelp(row) {
  if (row?.isCancellation) return KIND_HELP.CANCELLATION
  return KIND_HELP[row?.kind] ?? KIND_HELP.UNKNOWN
}

/** What each order status means. */
export const ORDER_STATUS_HELP = {
  OPEN: 'The order is still open: Hyphen has not reported it as fully received.',
  COMPLETE: 'A Goods Receipt marked the order as fully received or complete.',
  CANCELLED: 'The builder sent a cancellation for this order.',
}

/** Why an order is or is not tied to a Valtrim Job and Lot. */
export const LINK_STATUS_HELP = {
  LINKED: 'The order is tied to this Valtrim Job and Lot.',
  NO_DATA: 'Hyphen sent no community or Lot for this order (usually a Goods Receipt only), so it cannot be tied to a Job.',
  NO_JOB: 'No active Valtrim Job of this builder matches the Hyphen community. Open the order and choose the Job.',
  NO_LOT: 'The Job was found, but it has no Lot with this number in an active Phase. Add the Lot in the Sequence Sheet, then use Match Lots again.',
  SEVERAL_LOTS: 'More than one Lot of the Job has this number. Check the Sequence Sheet for a repeated Lot.',
}

/** Other badges of the page. */
export const BADGE_HELP = {
  review: 'Something in this order needs a person to look at it.',
  pending: 'Nobody has marked this message as reviewed yet.',
  reviewed: 'Someone checked this message and marked it as reviewed.',
  noValtrimBuilder: 'This Hyphen account is not tied to a Valtrim Builder yet.',
  changedLine: 'A Change Order changed this line.',
  processError: 'Valtrim could not process this message. It is stored, but its order may be incomplete.',
  changeType: 'The kind of change, as Hyphen named it.',
  environment: 'This message came from Hyphen\'s test environment, not from production.',
}

/** The help of a Review badge: what it means, then its reasons. */
export function reviewHelp(reasons) {
  const list = (reasons ?? []).filter(Boolean)
  return list.length ? `${BADGE_HELP.review} ${list.join(' ')}` : BADGE_HELP.review
}

/** The help of a Reviewed badge: what it means, then the note. */
export function reviewedHelp(note) {
  const text = typeof note === 'string' ? note.trim() : ''
  return text ? `${BADGE_HELP.reviewed} Note: ${text}` : BADGE_HELP.reviewed
}

function idOf(value) {
  return value === null || value === undefined ? null : Number(value)
}

/** What the Orders list shows for a row of valtrim.spconnect_order_list(). */
export function toOrderRow(row) {
  return {
    id: Number(row.order_id),
    orderId: Number(row.order_id),
    environment: row.environment,
    status: row.status,
    statusLabel: ORDER_STATUS_LABELS[row.status] ?? row.status,
    hasOriginal: Boolean(row.has_original),
    poNumber: row.po_number ?? null,
    orderType: row.order_type ?? null,
    accountNumber: row.account_number ?? null,
    builderName: row.hyphen_builder_name ?? null,
    builderId: row.builder_id === null || row.builder_id === undefined ? null : Number(row.builder_id),
    valtrimBuilderName: row.valtrim_builder_name ?? null,
    subdivision: row.subdivision ?? null,
    lot: row.lot ?? null,
    plan: row.plan ?? null,
    taskName: row.task_name ?? null,
    startDate: row.start_date ?? null,
    endDate: row.end_date ?? null,
    issueDate: row.issue_date ?? null,
    orderTotal: numberOf(row.order_total),
    lineCount: Number(row.line_count ?? 0),
    completedAt: row.completed_at ?? null,
    cancelledAt: row.cancelled_at ?? null,
    needsReview: Boolean(row.needs_review),
    reviewReasons: Array.isArray(row.review_reasons) ? row.review_reasons : [],
    messageCount: Number(row.message_count ?? 0),
    pendingMessages: Number(row.pending_messages ?? 0),
    lastMessageAt: row.last_message_at ?? null,
    linkStatus: row.link_status ?? null,
    jobId: idOf(row.job_id),
    jobCode: row.job_code ?? null,
    jobCommunity: row.job_community ?? null,
    lotId: idOf(row.lot_id),
    lotNumber: row.lot_number ?? null,
    // The house address Hyphen sent, in one line; null when it sent none.
    address: row.address ?? null,
    // For searchText and the shared filters.
    kindLabel: ORDER_STATUS_LABELS[row.status] ?? row.status,
    changeType: null,
    reviewNote: null,
    reviewedAt: null,
  }
}

/** status: 'open' | 'complete' | 'cancelled' | 'review' | 'all'; builder as in filterInbox. */
export function filterOrders(rows, { status = 'all', search = '', builder = 'all' } = {}) {
  const byStatus = rows.filter((row) => {
    if (status === 'open') return row.status === 'OPEN'
    if (status === 'complete') return row.status === 'COMPLETE'
    if (status === 'cancelled') return row.status === 'CANCELLED'
    if (status === 'review') return row.needsReview
    return true
  })
  return filterInbox(byStatus, { status: 'all', search, builder })
}

/** The Builders the list can be filtered by, from the rows themselves, by name. */
export function builderChoices(rows) {
  const byId = new Map()
  let unassigned = 0
  for (const row of rows) {
    if (row.builderId === null) unassigned += 1
    else byId.set(row.builderId, row.valtrimBuilderName ?? `Builder ${row.builderId}`)
  }
  return {
    builders: [...byId].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
    unassigned,
  }
}

function optionsOf(itemOptions) {
  if (!Array.isArray(itemOptions)) return []
  return itemOptions.map((option) => ({
    name: textOf(option?.optionName),
    locations: (Array.isArray(option?.locations) ? option.locations : []).map((location) => ({
      location: textOf(location?.location),
      quantity: textOf(location?.quantity),
      preferences: (Array.isArray(location?.preferences) ? location.preferences : [])
        .map((preference) => [textOf(preference?.name), textOf(preference?.value)].filter(Boolean).join(': '))
        .filter(Boolean),
    })),
  }))
}

/** The lines of any message, in one shape. */
export function linesOf(payload) {
  const items = Array.isArray(objectOf(payload)?.items) ? payload.items : []
  return items.map((raw, index) => {
    const wrapper = objectOf(raw) ?? {}
    const item = objectOf(wrapper.originalItemDetailWithChanges) ?? wrapper
    const quantities = objectOf(item.quantities)
    const ordered = objectOf(item.builderTotalQuantity)
    const quantity = numberOf(ordered?.quantityOrdered)
    const total = numberOf(item.total)
    const requested = numberOf(item.requestedUnitPrice)
    let unitPrice = null
    if (quantity && total !== null) unitPrice = round(total / quantity)
    else if (requested) unitPrice = requested
    return {
      key: `${index}`,
      lineNum: textOf(item.builderLineItemNum) ?? textOf(item.builderLineItemNumber)
        ?? textOf(wrapper.originalLineNum) ?? null,
      originalLineNum: textOf(wrapper.originalLineNum),
      changeCode: textOf(wrapper.changeCode),
      sku: textOf(item.builderSupplierSKU) ?? textOf(item.supplierSKU),
      description: textOf(item.itemDescription),
      quantity,
      unit: textOf(ordered?.unitOfMeasurement) ?? 'EA',
      unitPrice,
      total,
      options: optionsOf(item.itemOptions),
      received: quantities ? {
        received: numberOf(quantities.received),
        damaged: numberOf(quantities.damaged),
        returned: numberOf(quantities.returned),
        unusable: numberOf(quantities.unusable),
        cancelled: numberOf(quantities.cancelled),
      } : null,
    }
  })
}

/** The facts of the message header, filled in from the first Order when a Change Order leaves them out. */
export function factsOf(detail) {
  const header = objectOf(objectOf(detail?.payload)?.header) ?? {}
  const job = objectOf(header.job) ?? {}
  const order = objectOf(detail?.order) ?? {}
  const address = objectOf(header.shippingAddress) ?? {}
  return {
    orderId: detail?.orderId ?? numberOf(header.id),
    poNumber: textOf(header.builderOrderNumber) ?? textOf(header.buyerOrderNumber) ?? textOf(order.poNumber),
    builderId: textOf(objectOf(header.builder)?.id) ?? textOf(order.builderId),
    builderName: textOf(objectOf(objectOf(header.builder)?.address)?.name),
    accountNumber: textOf(header.accountNumber) ?? textOf(order.accountNumber),
    subdivision: textOf(job.subdivision),
    lot: textOf(job.lot),
    plan: textOf(job.plan),
    elevation: textOf(job.elevation),
    swing: textOf(job.swing),
    jobNumber: textOf(job.jobNum),
    street: textOf(job.street) ?? textOf(address.street),
    city: textOf(job.city) ?? textOf(address.city),
    taskName: textOf(objectOf(header.task)?.name),
    purpose: textOf(header.purpose),
    changeType: textOf(header.changeType),
    note: textOf(header.changeOrderHeaderNote) ?? textOf(header.orderHeaderNote),
    startDate: textOf(header.startDate),
    endDate: textOf(header.endDate),
    issueDate: textOf(header.issueDate) ?? textOf(header.changeOrderIssueDate) ?? textOf(header.receivedDate),
    deliveryComplete: textOf(header.deliveryComplete),
    orderTotal: numberOf(objectOf(detail?.payload?.summary)?.orderTotal),
    options: (Array.isArray(header.options) ? header.options : []).map((option) => ({
      name: textOf(option?.name),
      // Hyphen repeats the first description as "Description 1": each one once.
      descriptions: [...new Set((Array.isArray(option?.values) ? option.values : [])
        .map((value) => textOf(value?.description))
        .filter(Boolean))],
    })),
  }
}

/** "2026-12-08T09:30:00": the time now in US Central time, the way Hyphen writes dates (no zone). */
export function centralNow(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: CENTRAL_TIME_ZONE,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now).map((part) => [part.type, part.value]),
  )
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`
}

function lineNumber(value) {
  const number = Number(value)
  return Number.isSafeInteger(number) ? number : value
}

/** Which responses a message can get. */
export function responsesFor(detail) {
  if (detail?.kind === 'ORDER' && textOf(detail.purpose)?.toLowerCase() !== 'cancellation') {
    return ['orderResponse', 'asn']
  }
  if (detail?.kind === 'CHANGE_ORDER') return ['changeOrderResponse', 'asn']
  return []
}

/**
 * The Accepted Order Response (or Change Order Response) for a message, every line accepted at its own
 * quantity and price, ready to send from Postman. Same shape as the ones Hyphen accepted in UAT.
 */
export function buildOrderResponse(detail, { now = new Date() } = {}) {
  const facts = factsOf(detail)
  const changeOrder = detail.kind === 'CHANGE_ORDER'
  const sequence = Number(detail.changeOrderSequence)
  const responseNumber = changeOrder
    ? `VT-${facts.orderId}-${Number.isFinite(sequence) ? sequence + 1 : 2}`
    : `VT-${facts.orderId}-1`

  return {
    header: {
      builderId: facts.builderId,
      builderAccNum: facts.accountNumber,
      issueDate: centralNow(now),
      supplierOrderResponseNumber: responseNumber,
      sellerOrderNumber: null,
      type: changeOrder ? 'ChangeOrderResponse' : 'OrderResponse',
      responseType: 'Accepted',
      changeOrderReferenceNumber: changeOrder ? detail.changeOrderNumber : null,
      purpose: 'Original',
      orderId: facts.orderId,
      poNumber: facts.poNumber,
      startDate: facts.startDate,
      endDate: facts.endDate,
      responseNote: null,
    },
    items: linesOf(detail.payload).map((line) => ({
      itemResponse: 'ItemAccepted',
      lineItemNum: lineNumber(line.lineNum),
      supplierSku: line.sku,
      substitutions: null,
      responseQty: { value: line.quantity, uom: line.unit },
      orderedQty: { value: line.quantity, uom: line.unit },
      qtyRespCodes: [{ value: line.quantity, uom: line.unit, type: 'Accepted' }],
      pricing: { prices: [{ type: 'Accepted', unitPrice: line.unitPrice }] },
    })),
    summary: { errorInfoMsg: null },
  }
}

/**
 * The ASN saying the order was delivered complete today: every line with a positive quantity shipped in
 * full. Reversal lines (-1) are left out; when a Change Order has them, the line they cancel is still in
 * the list, because Hyphen does not say which one it is: the page warns to check it (hasReversalLines).
 */
export function buildAsn(detail, { now = new Date() } = {}) {
  const facts = factsOf(detail)
  const today = `${centralNow(now).slice(0, 10)}T00:00:00`
  return {
    header: {
      orderId: facts.orderId,
      asnRefNum: `VT-ASN-${facts.orderId}-1`,
      builderId: facts.builderId,
      builderAccNum: facts.accountNumber,
      buyerOrderNumber: facts.poNumber,
      sellerOrderReferenceNumber: null,
      issueDate: centralNow(now),
      type: 'Delivered',
      status: 'CompleteOrder',
      purpose: 'Original',
      dateDelivered: today,
      dateShipped: today,
      additionalReferenceNumber: null,
      sellerReferenceNumber: null,
      crewId: null,
      note: null,
    },
    items: linesOf(detail.payload)
      .filter((line) => (line.quantity ?? 0) > 0)
      .map((line) => ({
        lineItemNum: lineNumber(line.lineNum),
        supplierSku: line.sku,
        shippedQty: line.quantity,
        orderedQty: line.quantity,
      })),
  }
}

/** Whether the message has lines with a negative quantity (a Change Order undoing an earlier line). */
export function hasReversalLines(detail) {
  return linesOf(detail?.payload).some((line) => (line.quantity ?? 0) < 0)
}

export const RESPONSE_TARGETS = {
  orderResponse: { label: 'Order Response', endpoint: 'orderResponse' },
  changeOrderResponse: { label: 'Change Order Response', endpoint: 'orderResponse' },
  asn: { label: 'ASN', endpoint: 'advanceShipmentNotice' },
}

export function buildResponse(kind, detail, options) {
  return kind === 'asn' ? buildAsn(detail, options) : buildOrderResponse(detail, options)
}
