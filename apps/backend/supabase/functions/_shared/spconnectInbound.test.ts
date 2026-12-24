import { assertEquals, assertThrows } from '@std/assert'
import {
  environmentForKey,
  MAX_JSON_DEPTH,
  parseSpconnectBody,
  receivedAcknowledgement,
  sha256Hex,
  SpconnectBodyError,
} from './spconnectInbound.ts'

const UAT = 'u'.repeat(64)
const PROD = 'p'.repeat(64)

Deno.test('the key decides the environment', async () => {
  assertEquals(await environmentForKey(UAT, { UAT, PROD }), 'UAT')
  assertEquals(await environmentForKey(PROD, { UAT, PROD }), 'PROD')
})

Deno.test('a wrong, missing or empty key matches nothing', async () => {
  assertEquals(await environmentForKey('nope', { UAT, PROD }), null)
  assertEquals(await environmentForKey(null, { UAT, PROD }), null)
  assertEquals(await environmentForKey('', { UAT, PROD }), null)
  assertEquals(await environmentForKey(UAT.slice(0, 63), { UAT }), null)
})

Deno.test('a key that is not configured, or too short, never matches', async () => {
  assertEquals(await environmentForKey(UAT, { PROD }), null)
  assertEquals(await environmentForKey('short', { UAT: 'short' }), null)
  assertEquals(await environmentForKey('', { UAT: '' }), null)
})

const order = {
  header: { id: 21929357, builderOrderNumber: 'ABC_009093', purpose: 'Original' },
  items: [],
}
const changeOrder = {
  header: {
    id: '202425036',
    changeOrderNumber: 'Z098Y76X-W543-21V0-98U7-TS654321098R',
    changeOrderSequence: '1',
    builderOrderNumber: 'ABC_009093',
    purpose: 'Original',
  },
  items: [],
}

Deno.test('an Order is read from its header', () => {
  const message = parseSpconnectBody(JSON.stringify(order))
  assertEquals(message.kind, 'ORDER')
  assertEquals(message.orderId, 21929357)
  assertEquals(message.builderOrderNumber, 'ABC_009093')
  assertEquals(message.purpose, 'Original')
  assertEquals(message.changeOrderNumber, null)
})

Deno.test('a Change Order is told apart by its changeOrderNumber; a string id is accepted', () => {
  const message = parseSpconnectBody(JSON.stringify(changeOrder))
  assertEquals(message.kind, 'CHANGE_ORDER')
  assertEquals(message.orderId, 202425036)
  assertEquals(message.changeOrderSequence, '1')
})

Deno.test('a body that is not a JSON object or array is refused with a reason', () => {
  for (const body of ['not json', '', 'null', '5', '"text"', 'true']) {
    assertThrows(() => parseSpconnectBody(body), SpconnectBodyError, undefined, body)
  }
})

Deno.test('a body without a usable header.id is kept as UNKNOWN, not refused', () => {
  for (const body of [
    '[]',
    '{}',
    '{"header": []}',
    '{"header": {}}',
    '{"header": {"id": "abc"}}',
    '{"header": {"id": 0}}',
    '{"header": {"id": -5}}',
    '{"header": {"id": 1.5}}',
    '{"header": {"id": "123456789012345678"}}',
  ]) {
    const message = parseSpconnectBody(body)
    assertEquals(message.kind, 'UNKNOWN', body)
    assertEquals(message.orderId, null, body)
    assertEquals(message.changeOrderNumber, null, body)
    assertEquals(message.payload, JSON.parse(body), body)
  }
})

Deno.test('an UNKNOWN message keeps header.orderId (the ASN field) when it has one', () => {
  const goodsReceipt = {
    header: {
      orderId: '22327684',
      builderOrderNumber: '48949975-150',
      purpose: 'Original',
      changeOrderNumber: 'ignored without header.id',
    },
    items: [{ lineItemNum: 115910447, receivedQty: 1 }],
  }
  const message = parseSpconnectBody(JSON.stringify(goodsReceipt))
  assertEquals(message.kind, 'UNKNOWN')
  assertEquals(message.orderId, 22327684)
  assertEquals(message.builderOrderNumber, '48949975-150')
  assertEquals(message.purpose, 'Original')
  assertEquals(message.changeOrderNumber, null)
  assertEquals(message.payload, goodsReceipt)
})

Deno.test('the acknowledgement of an UNKNOWN message says so', () => {
  const ack = receivedAcknowledgement(parseSpconnectBody('{"header": {}}'), {
    messageId: 9,
    duplicate: false,
    receivedAt: '2026-12-02T18:00:00.000Z',
  })
  assertEquals(ack, {
    message: 'Received',
    additionalInfo: {
      orderId: null,
      type: 'Unknown',
      receiptId: 9,
      receivedAt: '2026-12-02T18:00:00.000Z',
      duplicate: false,
    },
  })
})

// The shape Hyphen sent in UAT (contacts and addresses left out).
const goodsReceipt = {
  header: {
    id: '22328214',
    receiptId: 'DE3B0395-9393-4AA1-AB6A-F1377D826DFC',
    issueDate: '2026-12-02T14:25:58',
    purpose: 'Other',
    buyerOrderNumber: '22417553-093',
    deliveryComplete: 'true',
  },
  items: [{
    builderLineItemNumber: '115536092',
    quantities: { received: 1, cancelled: 0, returned: 0, shippedToDate: 0, damaged: 0, unusable: 0 },
  }],
}

Deno.test('a Goods Receipt is told apart by header.receiptId, never taken for an Order', () => {
  const message = parseSpconnectBody(JSON.stringify(goodsReceipt))
  assertEquals(message.kind, 'GOODS_RECEIPT')
  assertEquals(message.orderId, 22328214)
  assertEquals(message.receiptId, 'DE3B0395-9393-4AA1-AB6A-F1377D826DFC')
  assertEquals(message.builderOrderNumber, '22417553-093')
  assertEquals(message.purpose, 'Other')
  assertEquals(message.changeOrderNumber, null)
  assertEquals(message.payload, goodsReceipt)
})

Deno.test('Orders and Change Orders have no receiptId', () => {
  assertEquals(parseSpconnectBody(JSON.stringify(order)).receiptId, null)
  assertEquals(parseSpconnectBody(JSON.stringify(changeOrder)).receiptId, null)
})

Deno.test('a receiptId without a usable header.id is kept as UNKNOWN, with its receiptId', () => {
  const message = parseSpconnectBody(
    '{"header": {"receiptId": "ABC", "orderId": 22328214}}',
  )
  assertEquals(message.kind, 'UNKNOWN')
  assertEquals(message.orderId, 22328214)
  assertEquals(message.receiptId, 'ABC')
  assertEquals(parseSpconnectBody('{"header": {"id": 7, "receiptId": "  "}}').kind, 'ORDER')
})

Deno.test('the acknowledgement of a Goods Receipt names it and its receiptId', () => {
  const ack = receivedAcknowledgement(parseSpconnectBody(JSON.stringify(goodsReceipt)), {
    messageId: 28,
    duplicate: false,
    receivedAt: '2026-12-02T20:26:46.232Z',
  })
  assertEquals(ack, {
    message: 'Received',
    additionalInfo: {
      orderId: 22328214,
      type: 'GoodsReceipt',
      goodsReceiptId: 'DE3B0395-9393-4AA1-AB6A-F1377D826DFC',
      receiptId: 28,
      receivedAt: '2026-12-02T20:26:46.232Z',
      duplicate: false,
    },
  })
})

Deno.test('a U+0000 in a text or a key is stored as U+FFFD, since jsonb cannot hold it', () => {
  const message = parseSpconnectBody(
    '{"header": {"id": 5, "notes": "a\\u0000b"}, "k\\u0000": ["\\u0000"]}',
  )
  assertEquals(message.payload, {
    header: { id: 5, notes: 'a�b' },
    'k�': ['�'],
  })
})

Deno.test('a body nested past the limit is refused, a normal depth is kept', () => {
  const deep = (levels: number) =>
    `{"header": {"id": 5}, "x": ${'['.repeat(levels)}${']'.repeat(levels)}}`
  assertThrows(() => parseSpconnectBody(deep(100_000)), SpconnectBodyError)
  // The root object is level 0 and "x" sits at level 1, so its arrays end at
  // level `levels`.
  assertThrows(() => parseSpconnectBody(deep(MAX_JSON_DEPTH + 1)), SpconnectBodyError)
  assertEquals(parseSpconnectBody(deep(MAX_JSON_DEPTH)).orderId, 5)
})

Deno.test('the acknowledgement follows section 4 (message + additionalInfo)', () => {
  const message = parseSpconnectBody(JSON.stringify(changeOrder))
  const ack = receivedAcknowledgement(message, {
    messageId: 7,
    duplicate: false,
    receivedAt: '2026-11-13T18:00:00.000Z',
  })
  assertEquals(ack, {
    message: 'Received',
    additionalInfo: {
      orderId: 202425036,
      type: 'ChangeOrder',
      changeOrderNumber: 'Z098Y76X-W543-21V0-98U7-TS654321098R',
      receiptId: 7,
      receivedAt: '2026-11-13T18:00:00.000Z',
      duplicate: false,
    },
  })
})

Deno.test('a retry is acknowledged as already received', () => {
  const message = parseSpconnectBody(JSON.stringify(order))
  const ack = receivedAcknowledgement(message, {
    messageId: 3,
    duplicate: true,
    receivedAt: '2026-11-13T18:00:00.000Z',
  })
  assertEquals(ack.message, 'Already received')
  assertEquals((ack.additionalInfo as Record<string, unknown>).type, 'Order')
  assertEquals((ack.additionalInfo as Record<string, unknown>).duplicate, true)
})

Deno.test('the body hash is the SHA-256 of the exact bytes', async () => {
  assertEquals(
    await sha256Hex(new TextEncoder().encode('abc')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  )
})
