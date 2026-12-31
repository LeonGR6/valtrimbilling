import assert from 'node:assert/strict'
import test from 'node:test'

import {
  NO_BUILDER,
  buildAsn,
  builderChoices,
  buildOrderResponse,
  centralNow,
  factsOf,
  filterInbox,
  KIND_HELP,
  KIND_LABELS,
  LINK_STATUS_HELP,
  LINK_STATUS_LABELS,
  ORDER_STATUS_HELP,
  ORDER_STATUS_LABELS,
  kindHelp,
  reviewHelp,
  reviewedHelp,
  filterOrders,
  hasReversalLines,
  linesOf,
  responsesFor,
  toInboxRow,
  toOrderRow,
} from '../src/features/hyphen-orders/services/hyphenOrderRecord.js'

// A Hyphen Order as valtrim.spconnect_message() returns it (sample values, no homeowner).
const order = {
  id: 33,
  environment: 'PROD',
  kind: 'ORDER',
  orderId: 900001,
  purpose: 'Original',
  changeOrderNumber: null,
  changeOrderSequence: null,
  payload: {
    header: {
      id: 900001,
      purpose: 'Original',
      builderOrderNumber: 'PO-0001',
      accountNumber: 'ACC-1',
      builder: { id: 'BUILDER-GUID', address: { name: 'Sample Builder' } },
      job: { subdivision: 'Sample Community', lot: '0042', plan: 'AD7', elevation: '37', swing: 'L' },
      task: { name: 'Finish Carpentry' },
      startDate: '2026-12-11T00:00:00',
      endDate: '2026-12-15T00:00:00',
      options: [{ name: 'OPT1', values: [{ name: 'OPT1', description: 'Option one' }, { name: 'Description 1', description: 'Option one' }, { name: 'Description 2', description: 'Finish' }] }],
    },
    items: [
      {
        builderLineItemNum: '114449046',
        builderSupplierSKU: 'CONTRACT',
        itemDescription: 'Finish Carpentry - POWDERRM',
        requestedUnitPrice: 0,
        total: 129,
        builderTotalQuantity: { quantityOrdered: 1, unitOfMeasurement: 'EA' },
        itemOptions: [{ optionName: 'OPT1', locations: [{ location: 'POWDERRM', quantity: '0', preferences: [{ name: 'FIN', value: 'Nickel' }] }] }],
      },
      {
        builderLineItemNum: '115910479',
        builderSupplierSKU: 'CONTRACT',
        itemDescription: 'Finish Carpentry',
        requestedUnitPrice: 0,
        total: 6395.4,
        builderTotalQuantity: { quantityOrdered: 1, unitOfMeasurement: 'EA' },
        itemOptions: null,
      },
    ],
    summary: { orderTotal: 6524.4 },
  },
  order: { messageId: 33, builderId: 'BUILDER-GUID', accountNumber: 'ACC-1', poNumber: 'PO-0001' },
}

// A Change Order that doubles a line: the original, a -1 reversal and the new line, as Hyphen sent in UAT.
const changeOrder = {
  ...order,
  id: 34,
  kind: 'CHANGE_ORDER',
  changeOrderNumber: 'CO-GUID',
  changeOrderSequence: '1',
  payload: {
    header: { id: 900001, changeType: 'ChangeInDetailSection', startDate: '2026-12-12T00:00:00', endDate: '2026-12-16T00:00:00' },
    items: [
      { changeCode: 'ReplaceAllValues', originalLineNum: '213', originalItemDetailWithChanges: { builderLineItemNum: '213', builderSupplierSKU: 'CONTRACT', total: 234, builderTotalQuantity: { quantityOrdered: 1 } } },
      { changeCode: 'ReplaceAllValues', originalLineNum: '214', originalItemDetailWithChanges: { builderLineItemNum: '214', builderSupplierSKU: 'CONTRACT', total: -234, builderTotalQuantity: { quantityOrdered: -1 } } },
      { changeCode: 'ReplaceAllValues', originalLineNum: '215', originalItemDetailWithChanges: { builderLineItemNum: '215', builderSupplierSKU: 'CONTRACT', total: 468, builderTotalQuantity: { quantityOrdered: 2 } } },
    ],
  },
}

// 2026-12-08 14:30 UTC is 08:30 in Chicago (CST); 2026-07-01 14:30 UTC is 09:30 (CDT).
const winter = new Date('2026-12-08T14:30:00Z')

test('dates are written in US Central time, daylight saving included', () => {
  assert.equal(centralNow(winter), '2026-12-08T08:30:00')
  assert.equal(centralNow(new Date('2026-07-01T14:30:00Z')), '2026-07-01T09:30:00')
})

test('the Order Response accepts every line at its own quantity and unit price', () => {
  const response = buildOrderResponse(order, { now: winter })
  assert.deepEqual(response.header, {
    builderId: 'BUILDER-GUID',
    builderAccNum: 'ACC-1',
    issueDate: '2026-12-08T08:30:00',
    supplierOrderResponseNumber: 'VT-900001-1',
    sellerOrderNumber: null,
    type: 'OrderResponse',
    responseType: 'Accepted',
    changeOrderReferenceNumber: null,
    purpose: 'Original',
    orderId: 900001,
    poNumber: 'PO-0001',
    startDate: '2026-12-11T00:00:00',
    endDate: '2026-12-15T00:00:00',
    responseNote: null,
  })
  assert.deepEqual(response.items[1], {
    itemResponse: 'ItemAccepted',
    lineItemNum: 115910479,
    supplierSku: 'CONTRACT',
    substitutions: null,
    responseQty: { value: 1, uom: 'EA' },
    orderedQty: { value: 1, uom: 'EA' },
    qtyRespCodes: [{ value: 1, uom: 'EA', type: 'Accepted' }],
    pricing: { prices: [{ type: 'Accepted', unitPrice: 6395.4 }] },
  })
})

test('a Change Order Response takes the builder from the Order and keeps the -1 line at its unit price', () => {
  const response = buildOrderResponse(changeOrder, { now: winter })
  assert.equal(response.header.type, 'ChangeOrderResponse')
  assert.equal(response.header.changeOrderReferenceNumber, 'CO-GUID')
  assert.equal(response.header.supplierOrderResponseNumber, 'VT-900001-2')
  assert.equal(response.header.builderId, 'BUILDER-GUID')
  assert.equal(response.header.poNumber, 'PO-0001')
  assert.equal(response.header.startDate, '2026-12-12T00:00:00')
  assert.deepEqual(response.items.map((item) => [item.lineItemNum, item.responseQty.value, item.pricing.prices[0].unitPrice]),
    [[213, 1, 234], [214, -1, 234], [215, 2, 234]])
})

test('the ASN ships every positive line today and warns about reversals', () => {
  const asn = buildAsn(order, { now: winter })
  assert.equal(asn.header.asnRefNum, 'VT-ASN-900001-1')
  assert.equal(asn.header.buyerOrderNumber, 'PO-0001')
  assert.equal(asn.header.dateDelivered, '2026-12-08T00:00:00')
  assert.deepEqual(asn.items, [
    { lineItemNum: 114449046, supplierSku: 'CONTRACT', shippedQty: 1, orderedQty: 1 },
    { lineItemNum: 115910479, supplierSku: 'CONTRACT', shippedQty: 1, orderedQty: 1 },
  ])
  assert.equal(hasReversalLines(order), false)
  assert.equal(hasReversalLines(changeOrder), true)
  assert.deepEqual(buildAsn(changeOrder, { now: winter }).items.map((item) => item.lineItemNum), [213, 215])
})

test('responses are offered for Orders and Change Orders only, never for a cancellation', () => {
  assert.deepEqual(responsesFor(order), ['orderResponse', 'asn'])
  assert.deepEqual(responsesFor(changeOrder), ['changeOrderResponse', 'asn'])
  assert.deepEqual(responsesFor({ ...order, purpose: 'Cancellation' }), [])
  assert.deepEqual(responsesFor({ ...order, kind: 'GOODS_RECEIPT' }), [])
})

test('lines and facts read Orders, Change Orders and Goods Receipts', () => {
  const [first] = linesOf(order.payload)
  assert.equal(first.options[0].locations[0].preferences[0], 'FIN: Nickel')
  assert.deepEqual(linesOf({ items: [{ builderLineItemNumber: '9', quantities: { received: 1, damaged: 0 } }] })[0].received,
    { received: 1, damaged: 0, returned: null, unusable: null, cancelled: null })
  assert.deepEqual(linesOf(null), [])
  const facts = factsOf(changeOrder)
  assert.equal(facts.changeType, 'ChangeInDetailSection')
  assert.equal(facts.accountNumber, 'ACC-1')
  assert.deepEqual(factsOf(order).options, [{ name: 'OPT1', descriptions: ['Option one', 'Finish'] }])
})

test('the inbox filters by review status and every search word', () => {
  const rows = [
    toInboxRow({ id: 1, environment: 'PROD', kind: 'ORDER', order_id: 900001, po_number: 'PO-0001', purpose: 'Original', subdivision: 'Sample Community', lot: '0042', received_at: '2026-12-08', reviewed_at: null, line_count: 2 }),
    toInboxRow({ id: 2, environment: 'PROD', kind: 'ORDER', order_id: 900002, po_number: 'PO-0002', purpose: 'Cancellation', subdivision: 'Other', lot: '7', received_at: '2026-12-08', reviewed_at: '2026-12-08', review_note: 'corr-1', line_count: null }),
  ]
  assert.equal(rows[1].kindLabel, 'Cancellation')
  assert.deepEqual(filterInbox(rows).map((row) => row.id), [1])
  assert.deepEqual(filterInbox(rows, { status: 'reviewed' }).map((row) => row.id), [2])
  assert.deepEqual(filterInbox(rows, { status: 'all', search: 'sample 0042' }).map((row) => row.id), [1])
  assert.deepEqual(filterInbox(rows, { status: 'all', search: 'corr-1' }).map((row) => row.id), [2])
})

test('the list carries the Valtrim Builder of the Hyphen account and filters by it', () => {
  const rows = [
    toInboxRow({ id: 1, kind: 'ORDER', builder_name: 'Sample Builder - Division', account_number: 'ACC-1', builder_id: 4, valtrim_builder_name: 'SAMPLE HOMES', received_at: '2026-12-14T20:00:00Z' }),
    toInboxRow({ id: 2, kind: 'GOODS_RECEIPT', builder_name: 'Sample Builder - Other', account_number: 'ACC-2', builder_id: 4, valtrim_builder_name: 'SAMPLE HOMES', received_at: '2026-12-14T20:01:00Z' }),
    toInboxRow({ id: 3, kind: 'ORDER', builder_name: 'Unknown Builder', account_number: 'ACC-9', builder_id: null, valtrim_builder_name: null, received_at: '2026-12-14T20:02:00Z' }),
    toInboxRow({ id: 4, kind: 'ORDER', builder_name: 'Another', account_number: 'ACC-3', builder_id: '7', valtrim_builder_name: 'ANOTHER HOMES', received_at: '2026-12-14T20:03:00Z' }),
  ]
  assert.equal(rows[0].accountNumber, 'ACC-1')
  assert.equal(rows[3].builderId, 7)
  assert.deepEqual(builderChoices(rows), {
    builders: [{ id: 7, name: 'ANOTHER HOMES' }, { id: 4, name: 'SAMPLE HOMES' }],
    unassigned: 1,
  })
  const ids = (builder) => filterInbox(rows, { status: 'all', builder }).map((row) => row.id)
  assert.deepEqual(ids('all'), [1, 2, 3, 4])
  assert.deepEqual(ids('4'), [1, 2])
  assert.deepEqual(ids(NO_BUILDER), [3])
  assert.deepEqual(filterInbox(rows, { status: 'all', search: 'acc-9' }).map((row) => row.id), [3])
  assert.deepEqual(filterInbox(rows, { status: 'all', search: 'another homes' }).map((row) => row.id), [4])
})

test('orders: status tabs, review, receipt-only orders and Builder filter', () => {
  const base = { environment: 'PROD', message_count: 2, pending_messages: 1, review_reasons: [] }
  const rows = [
    toOrderRow({ ...base, order_id: 1, status: 'OPEN', has_original: true, subdivision: 'Sample Park', lot: '0074', order_total: '29.30', builder_id: 4, valtrim_builder_name: 'SAMPLE HOMES', account_number: 'ACC-1' }),
    toOrderRow({ ...base, order_id: 2, status: 'COMPLETE', has_original: true, order_total: '-260.00', builder_id: 4, valtrim_builder_name: 'SAMPLE HOMES', needs_review: true, review_reasons: ['Changed after it was received complete.'] }),
    toOrderRow({ ...base, order_id: 3, status: 'COMPLETE', has_original: false, po_number: 'PO-OLD', order_total: null, builder_id: null }),
    toOrderRow({ ...base, order_id: 4, status: 'CANCELLED', has_original: true, builder_id: 7, valtrim_builder_name: 'OTHER HOMES' }),
  ]
  assert.equal(rows[0].orderTotal, 29.3)
  assert.equal(rows[1].orderTotal, -260)
  assert.equal(rows[2].hasOriginal, false)
  assert.equal(rows[0].statusLabel, 'Open')
  const ids = (options) => filterOrders(rows, options).map((row) => row.id)
  assert.deepEqual(ids({ status: 'open' }), [1])
  assert.deepEqual(ids({ status: 'complete' }), [2, 3])
  assert.deepEqual(ids({ status: 'cancelled' }), [4])
  assert.deepEqual(ids({ status: 'review' }), [2])
  assert.deepEqual(ids({ status: 'all', builder: '4' }), [1, 2])
  assert.deepEqual(ids({ status: 'all', builder: NO_BUILDER }), [3])
  assert.deepEqual(ids({ status: 'all', search: 'po-old' }), [3])
  assert.deepEqual(ids({ status: 'all', search: 'sample park 0074' }), [1])
})

test('an order row carries its Valtrim Job, Lot and the house address', () => {
  const row = toOrderRow({
    order_id: 9001,
    status: 'OPEN',
    has_original: true,
    subdivision: '2039DP - Sample at Example',
    lot: '0078',
    link_status: 'LINKED',
    job_id: 36,
    job_code: '1324',
    job_community: 'SAMPLE',
    lot_id: '485',
    lot_number: '78',
    address: '100 Sample Lane, Exampleton, CA',
  })

  assert.equal(row.linkStatus, 'LINKED')
  assert.equal(row.jobId, 36)
  assert.equal(row.lotId, 485)
  assert.equal(row.lotNumber, '78')
  assert.equal(row.address, '100 Sample Lane, Exampleton, CA')
  assert.equal(LINK_STATUS_LABELS.NO_JOB, 'No Valtrim Job')
  assert.equal(filterOrders([row], { status: 'all', search: '1324 sample lane' }).length, 1)

  const unlinked = toOrderRow({ order_id: 9002, status: 'COMPLETE', link_status: 'NO_DATA' })
  assert.equal(unlinked.jobId, null)
  assert.equal(unlinked.address, null)
})

test('every Hyphen badge has a tooltip text', () => {
  for (const kind of Object.keys(KIND_LABELS)) assert.ok(KIND_HELP[kind], kind)
  for (const status of Object.keys(ORDER_STATUS_LABELS)) assert.ok(ORDER_STATUS_HELP[status], status)
  for (const status of Object.keys(LINK_STATUS_LABELS)) assert.ok(LINK_STATUS_HELP[status], status)

  assert.equal(kindHelp({ kind: 'ORDER' }), KIND_HELP.ORDER)
  assert.equal(kindHelp({ kind: 'ORDER', isCancellation: true }), KIND_HELP.CANCELLATION)
  assert.equal(kindHelp({ kind: 'SOMETHING_NEW' }), KIND_HELP.UNKNOWN)

  assert.match(reviewHelp(['The Lot has another address in Valtrim']), /needs a person.*another address/)
  assert.doesNotMatch(reviewHelp([]), /undefined/)
  assert.match(reviewedHelp('  Checked with the builder '), /Note: Checked with the builder$/)
  assert.doesNotMatch(reviewedHelp(null), /Note/)
})
