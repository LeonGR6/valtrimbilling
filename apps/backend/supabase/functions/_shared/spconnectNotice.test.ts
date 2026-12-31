import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1'
import { parseSpconnectBody } from './spconnectInbound.ts'
import { buildSpconnectNotice, inboxUrlFrom, noticeRecipients, shouldNotify } from './spconnectNotice.ts'

const order = {
  header: {
    id: 900001,
    purpose: 'Original',
    builderOrderNumber: 'PO-0001',
    builder: { id: 'B', address: { name: 'Sample Builder <Inc>' } },
    job: {
      subdivision: 'Sample Community',
      lot: '0042',
      plan: 'AD7',
      primaryFirstName: 'Pat',
      primaryLastName: 'Example',
      primaryEmailAddress: 'pat@example.com',
      primaryPhoneNumber: '555-0100',
    },
    task: { name: 'Finish Carpentry' },
    startDate: '2026-12-11T00:00:00',
    endDate: '2026-12-15T00:00:00',
    shippingInformation: { primaryContacts: { name: 'Pat Example', email: 'pat@example.com' } },
  },
  items: [{ builderLineItemNum: '1', total: 7192.4 }],
  summary: { orderTotal: 7192.4 },
}

const details = { environment: 'PROD' as const, messageId: 33, inboxUrl: 'https://app.example.com/hyphen-orders' }

Deno.test('the notice names the order and never the homeowner', () => {
  const notice = buildSpconnectNotice(parseSpconnectBody(JSON.stringify(order)), details)
  assertEquals(notice.subject, 'Hyphen New Order 900001 — Sample Community · Lot 0042')
  assertStringIncludes(notice.html, 'PO-0001')
  assertStringIncludes(notice.html, '$7,192.40')
  assertStringIncludes(notice.html, '2026-12-11 → 2026-12-15')
  assertStringIncludes(notice.html, 'https://app.example.com/hyphen-orders?message=33')
  assertStringIncludes(notice.html, 'Sample Builder &lt;Inc&gt;')
  for (const personal of ['Pat', 'Example', 'pat@example.com', '555-0100']) {
    assert(!notice.subject.includes(personal) && !notice.html.includes(personal), personal)
  }
})

Deno.test('cancellations, change orders and UAT are told apart in the subject', () => {
  const cancel = { ...order, header: { ...order.header, purpose: 'Cancellation' } }
  assertEquals(buildSpconnectNotice(parseSpconnectBody(JSON.stringify(cancel)), details).subject.startsWith('Hyphen Cancellation 900001'), true)
  const change = { ...order, header: { ...order.header, changeOrderNumber: 'GUID', changeOrderSequence: '2', changeType: 'Reschedule' } }
  const notice = buildSpconnectNotice(parseSpconnectBody(JSON.stringify(change)), { ...details, environment: 'UAT' })
  assertEquals(notice.subject.startsWith('[UAT] Hyphen Change Order (Reschedule) 900001'), true)
})

Deno.test('Goods Receipts and retries send nothing', () => {
  const receipt = parseSpconnectBody(JSON.stringify({ header: { id: 900001, receiptId: 'R-1', purpose: 'Other' }, items: [] }))
  assertEquals(shouldNotify(receipt, false), false)
  const message = parseSpconnectBody(JSON.stringify(order))
  assertEquals(shouldNotify(message, true), false)
  assertEquals(shouldNotify(message, false), true)
  assertEquals(shouldNotify(parseSpconnectBody('[1]'), false), true)
})

Deno.test('an unknown message still gets a readable notice with no link when the app URL is missing', () => {
  const notice = buildSpconnectNotice(parseSpconnectBody('[1]'), { ...details, inboxUrl: null })
  assertEquals(notice.subject, 'Hyphen Unrecognized message')
  assertStringIncludes(notice.html, 'Open Hyphen Orders in Valtrim Billing')
})

Deno.test('recipients and the inbox address are read safely', () => {
  assertEquals(noticeRecipients(' A@Example.com; b@example.com,not-an-email, a@example.com '), ['a@example.com', 'b@example.com'])
  assertEquals(noticeRecipients(undefined), [])
  assertEquals(inboxUrlFrom('https://app.example.com/accept-invite'), 'https://app.example.com/hyphen-orders')
  assertEquals(inboxUrlFrom('http://evil.example.com'), null)
  assertEquals(inboxUrlFrom('nope'), null)
})
