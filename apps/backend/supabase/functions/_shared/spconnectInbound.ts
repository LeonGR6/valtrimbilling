// Pure rules of the Hyphen SPConnect receiver (spconnect-orders): which API key
// was used, whether the body is an Order, a Change Order, a Goods Receipt or
// something else, and the acknowledgement Hyphen expects back (spec v13, section 4: { message,
// additionalInfo }). No I/O here, so every rule is tested on its own.
//
// A Goods Receipt (sent when the builder completes the order in BuildPro, after
// our ASN) is not in the v13 spec; it is told apart by header.receiptId and
// also carries header.id, so it must be checked before the Order rule.
//
// Hyphen can send other messages the spec does not describe. Any JSON object or
// array that is none of the above is kept as UNKNOWN instead of refused, so nothing Hyphen sends is lost before we know
// its shape; the raw payload is stored either way and can be classified later.

export type SpconnectEnvironment = 'UAT' | 'PROD'
export type SpconnectKind = 'ORDER' | 'CHANGE_ORDER' | 'GOODS_RECEIPT' | 'UNKNOWN'

export const MAX_BODY_BYTES = 5 * 1024 * 1024
export const API_KEY_HEADER = 'x-api-key'

export interface SpconnectMessage {
  kind: SpconnectKind
  // Always set for ORDER, CHANGE_ORDER and GOODS_RECEIPT; for UNKNOWN only
  // when the body carries a usable header.orderId (the field the ASN uses).
  orderId: number | null
  // header.receiptId (Hyphen's own id for a Goods Receipt) when the body has one.
  receiptId: string | null
  builderOrderNumber: string | null
  purpose: string | null
  changeOrderNumber: string | null
  changeOrderSequence: string | null
  payload: Record<string, unknown> | unknown[]
}

export class SpconnectBodyError extends Error {}

const encoder = new TextEncoder()

async function sha256Bytes(value: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', value))
}

export async function sha256Hex(value: Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = await sha256Bytes(value)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// Both sides are hashed first so the comparison always walks 32 bytes, whatever
// the length of what was sent: the time taken says nothing about the key.
async function sameSecret(given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    sha256Bytes(encoder.encode(given)),
    sha256Bytes(encoder.encode(expected)),
  ])
  let difference = 0
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index]
  return difference === 0
}

// Returns the environment whose key matches, or null. A key that is not
// configured (missing or shorter than 32 characters) never matches.
export async function environmentForKey(
  given: string | null,
  keys: Partial<Record<SpconnectEnvironment, string | undefined>>,
): Promise<SpconnectEnvironment | null> {
  if (!given) return null
  for (const environment of ['UAT', 'PROD'] as const) {
    const expected = keys[environment]
    if (!expected || expected.length < 32) continue
    if (await sameSecret(given, expected)) return environment
  }
  return null
}

function text(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const result = String(value).trim()
  return result === '' ? null : result
}

// Hyphen sends numbers as numbers or as strings ("jioId": "0"), so the Order id
// is accepted either way as long as it is a positive whole number. Anything
// else gives null.
function orderIdOf(value: unknown): number | null {
  const raw = text(value)
  if (raw === null || !/^\d{1,18}$/u.test(raw)) return null
  const id = Number(raw)
  if (!Number.isSafeInteger(id) || id <= 0) return null
  return id
}

function objectOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

// Hyphen's payloads are a few levels deep; anything past this is not an Order
// and Postgres would refuse to store it (stack depth), which would answer 500
// and make Hyphen retry forever.
export const MAX_JSON_DEPTH = 64

// Postgres jsonb cannot hold U+0000 in a string or a key, so the stored copy
// carries U+FFFD in its place. The body hash is taken from the bytes as sent,
// so a retry is still recognised.
function storable(value: unknown, depth: number): unknown {
  if (depth > MAX_JSON_DEPTH) {
    throw new SpconnectBodyError(`The body is nested deeper than ${MAX_JSON_DEPTH} levels.`)
  }
  if (typeof value === 'string') return value.replaceAll('\u0000', '�')
  if (Array.isArray(value)) return value.map((item) => storable(item, depth + 1))
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      result[key.replaceAll('\u0000', '�')] = storable(item, depth + 1)
    }
    return result
  }
  return value
}

export function parseSpconnectBody(body: string): SpconnectMessage {
  let payload: unknown
  try {
    payload = JSON.parse(body)
  } catch {
    throw new SpconnectBodyError('The body is not valid JSON.')
  }
  // A bare number, text or null is no message at all (and a JSON null could
  // not be stored), so only objects and arrays are accepted.
  if (!payload || typeof payload !== 'object') {
    throw new SpconnectBodyError('The body must be a JSON object.')
  }
  const stored = storable(payload, 0) as Record<string, unknown> | unknown[]
  const fields = Array.isArray(stored) ? null : objectOf(stored.header)
  const orderId = orderIdOf(fields?.id)
  const receiptId = text(fields?.receiptId)

  // A Goods Receipt has header.id too, so it is checked first; it is never a
  // new Order (its purpose is "Other").
  if (fields && receiptId !== null && orderId !== null) {
    return {
      kind: 'GOODS_RECEIPT',
      orderId,
      receiptId,
      builderOrderNumber: text(fields.buyerOrderNumber),
      purpose: text(fields.purpose),
      changeOrderNumber: null,
      changeOrderSequence: null,
      payload: stored,
    }
  }

  // An Order or a Change Order always has header.id (spec v13, sections 2-3).
  if (fields && receiptId === null && orderId !== null) {
    const changeOrderNumber = text(fields.changeOrderNumber)
    return {
      kind: changeOrderNumber ? 'CHANGE_ORDER' : 'ORDER',
      orderId,
      receiptId: null,
      builderOrderNumber: text(fields.builderOrderNumber),
      purpose: text(fields.purpose),
      changeOrderNumber,
      changeOrderSequence: text(fields.changeOrderSequence),
      payload: stored,
    }
  }

  return {
    kind: 'UNKNOWN',
    orderId: orderIdOf(fields?.orderId),
    receiptId,
    builderOrderNumber: text(fields?.builderOrderNumber),
    purpose: text(fields?.purpose),
    changeOrderNumber: null,
    changeOrderSequence: null,
    payload: stored,
  }
}

const ACK_TYPE: Record<SpconnectKind, string> = {
  ORDER: 'Order',
  CHANGE_ORDER: 'ChangeOrder',
  GOODS_RECEIPT: 'GoodsReceipt',
  UNKNOWN: 'Unknown',
}

export interface Acknowledgement {
  message: string
  additionalInfo: Record<string, unknown> | string
}

export function receivedAcknowledgement(
  message: SpconnectMessage,
  stored: { messageId: number; duplicate: boolean; receivedAt: string },
): Acknowledgement {
  return {
    message: stored.duplicate ? 'Already received' : 'Received',
    additionalInfo: {
      orderId: message.orderId,
      type: ACK_TYPE[message.kind],
      ...(message.changeOrderNumber ? { changeOrderNumber: message.changeOrderNumber } : {}),
      ...(message.kind === 'GOODS_RECEIPT' ? { goodsReceiptId: message.receiptId } : {}),
      receiptId: stored.messageId,
      receivedAt: stored.receivedAt,
      duplicate: stored.duplicate,
    },
  }
}

export function errorAcknowledgement(message: string, detail: string): Acknowledgement {
  return { message, additionalInfo: detail }
}
