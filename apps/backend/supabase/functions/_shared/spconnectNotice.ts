// The email that tells Valtrim a new Hyphen message arrived (spconnect-orders).
// Pure: who gets it and what it says. The homeowner never appears in it, and
// neither does anything else from the payload beyond the order's own facts.
//
// Sent for every new Order, Change Order, cancellation and unknown message.
// Goods Receipts and repeated bodies (Hyphen retries) send nothing.

import type { SpconnectEnvironment, SpconnectMessage } from './spconnectInbound.ts'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u

/** The addresses of a comma or semicolon separated list; the invalid ones are left out. */
export function noticeRecipients(value: string | undefined): string[] {
  return [...new Set(
    (value ?? '')
      .split(/[,;]/u)
      .map((address) => address.trim().toLowerCase())
      .filter((address) => EMAIL.test(address)),
  )]
}

export function shouldNotify(message: SpconnectMessage, duplicate: boolean): boolean {
  return !duplicate && message.kind !== 'GOODS_RECEIPT'
}

function objectOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function textOf(value: unknown): string | null {
  if (value === null || value === undefined || typeof value === 'object') return null
  const text = String(value).trim()
  return text === '' ? null : text
}

function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function money(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return value.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}

/** What the message is, in words: "New Order", "Change Order (Reschedule)", "Cancellation"... */
export function noticeTitle(message: SpconnectMessage, header: Record<string, unknown> | null): string {
  if (message.purpose?.toLowerCase() === 'cancellation') return 'Cancellation'
  if (message.kind === 'ORDER') return 'New Order'
  if (message.kind === 'CHANGE_ORDER') {
    const changeType = textOf(header?.changeType)
    return changeType ? `Change Order (${changeType})` : 'Change Order'
  }
  return 'Unrecognized message'
}

export interface SpconnectNotice {
  subject: string
  html: string
}

export function buildSpconnectNotice(
  message: SpconnectMessage,
  details: { environment: SpconnectEnvironment; messageId: number; inboxUrl: string | null },
): SpconnectNotice {
  const payload = objectOf(message.payload)
  const header = objectOf(payload?.header)
  const job = objectOf(header?.job)
  const task = objectOf(header?.task)
  const builder = objectOf(objectOf(header?.builder)?.address)
  const summary = objectOf(payload?.summary)

  const title = noticeTitle(message, header)
  const subdivision = textOf(job?.subdivision)
  const lot = textOf(job?.lot)
  const test = details.environment === 'UAT' ? '[UAT] ' : ''
  const where = [subdivision, lot ? `Lot ${lot}` : null].filter(Boolean).join(' · ')
  const subject = `${test}Hyphen ${title}${message.orderId ? ` ${message.orderId}` : ''}${where ? ` — ${where}` : ''}`

  const rows: Array<[string, string | null]> = [
    ['Hyphen Order', message.orderId ? String(message.orderId) : null],
    ['PO', message.builderOrderNumber],
    ['Builder', textOf(builder?.name)],
    ['Community', subdivision],
    ['Lot', lot],
    ['Plan', textOf(job?.plan)],
    ['Task', textOf(task?.name)],
    ['Dates', [textOf(header?.startDate)?.slice(0, 10), textOf(header?.endDate)?.slice(0, 10)].filter(Boolean).join(' → ') || null],
    ['Order total', money(summary?.orderTotal)],
    ['Change Order #', message.changeOrderSequence],
    ['Received as', `message ${details.messageId} (${details.environment})`],
  ]

  const table = rows
    .filter((row): row is [string, string] => Boolean(row[1]))
    .map(([label, value]) =>
      `<tr><td style="padding:4px 12px 4px 0;color:#555">${escapeHtml(label)}</td><td style="padding:4px 0"><strong>${escapeHtml(value)}</strong></td></tr>`
    )
    .join('')

  const link = details.inboxUrl
    ? `<p><a href="${escapeHtml(`${details.inboxUrl}?message=${details.messageId}`)}">Open Hyphen Orders</a> to review it and prepare the response.</p>`
    : '<p>Open Hyphen Orders in Valtrim Billing to review it and prepare the response.</p>'

  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">
<p>Hyphen sent a <strong>${escapeHtml(title)}</strong>.</p>
<table style="border-collapse:collapse">${table}</table>
${link}
</div>`

  return { subject, html }
}

/** The page link: the app's public address plus /hyphen-orders, or null when it is not configured. */
export function inboxUrlFrom(base: string | undefined): string | null {
  const value = base?.trim()
  if (!value) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' && url.hostname !== 'localhost') return null
    return `${url.origin}/hyphen-orders`
  } catch {
    return null
  }
}
