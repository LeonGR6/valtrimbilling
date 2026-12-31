// The email that reminds a Builder of its overdue invoices, sent from the A/R screen. Pure: what is overdue, who
// the email starts addressed to, what it says, and whether what the person reviewed is still what is owed.
//
// The balances and the Due Dates are QuickBooks' own, as last read. The Package's number (DP-...) is internal: the
// Builder only sees the invoice number.

import { daysBetween, formatUsDate } from './purchasingDates.ts'
import { addressesIn } from './packageSubmissionRecipients.ts'
import { escapeHtml, submissionMessage, submissionSubject } from './packageSubmissionEmail.ts'

export interface OpenInvoiceRow {
  packageId: number
  invoiceNumber: string | null
  jobCode: string
  community: string
  invoiceDate: string | null
  dueDate: string | null
  originalCents: number | null
  balanceCents: number
  /** The payment state last read from QuickBooks (OPEN, OVERDUE, PARTIALLY_PAID, PAID...). */
  state: string | null
  checkedAt: string | null
}

export interface OverdueInvoice extends OpenInvoiceRow {
  dueDate: string
  daysPastDue: number
}

// Settled or gone: not owed, whatever balance was last copied (the same rule as the A/R screen).
const SETTLED = new Set(['PAID', 'CLOSED', 'VOIDED', 'DELETED'])

/** The invoices past their Due Date on `today`, the oldest first. One due today is not overdue. */
export function overdueInvoices(rows: OpenInvoiceRow[], today: string): OverdueInvoice[] {
  return rows
    .flatMap((row) => {
      if (!row.dueDate || row.balanceCents <= 0 || SETTLED.has(row.state ?? '')) return []
      const daysPastDue = daysBetween(row.dueDate, today)
      return daysPastDue > 0 ? [{ ...row, dueDate: row.dueDate, daysPastDue }] : []
    })
    .sort((a, b) =>
      b.daysPastDue - a.daysPastDue
      || String(a.invoiceNumber ?? '').localeCompare(String(b.invoiceNumber ?? ''), 'en-US', { numeric: true })
    )
}

export function totalCents(invoices: { balanceCents: number }[]) {
  return invoices.reduce((total, { balanceCents }) => total + balanceCents, 0)
}

/** The oldest time a balance of the list was read from QuickBooks, or null when one was never read. */
export function oldestCheck(invoices: { checkedAt: string | null }[]): string | null {
  if (invoices.length === 0 || invoices.some(({ checkedAt }) => !checkedAt)) return null
  return invoices.map(({ checkedAt }) => checkedAt as string)
    .reduce((oldest, checkedAt) => (Date.parse(checkedAt) < Date.parse(oldest) ? checkedAt : oldest))
}

export class ReminderChangedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReminderChangedError'
  }
}

/**
 * The invoices the person chose, taken from what is owed now. Each one is named with the balance they saw: when one
 * was paid, or paid in part, since then, nothing is sent and they review it again.
 */
export function reviewedInvoices(current: OverdueInvoice[], reviewed: unknown): OverdueInvoice[] {
  if (!Array.isArray(reviewed) || reviewed.length === 0) {
    throw new Error('Choose at least one overdue invoice.')
  }
  const seen = new Map<string, number>()
  for (const item of reviewed) seen.set(String(item?.packageId ?? ''), Number(item?.balanceCents))

  const chosen = current.filter(({ packageId, balanceCents }) => seen.get(String(packageId)) === balanceCents)
  if (chosen.length !== seen.size) {
    throw new ReminderChangedError(
      'Nothing was sent: an invoice was paid or changed since you opened this reminder. Review it again.',
    )
  }
  return chosen
}

export interface ReminderRecipients {
  emails: string[]
  /** Where they come from, for the person who reviews the email. */
  source: 'AP_CONTACT' | 'BUILDER_SETUP' | 'BUILDER' | null
}

/** Who the email starts addressed to: the Builder's AP contacts, else its setup's address, else its own. */
export function suggestedRecipients(
  { apContacts, setupDestinations, builderEmail }: {
    apContacts: (string | null)[]
    setupDestinations: (string | null)[]
    builderEmail: string | null
  },
): ReminderRecipients {
  const options: [ReminderRecipients['source'], (string | null)[]][] = [
    ['AP_CONTACT', apContacts],
    ['BUILDER_SETUP', setupDestinations],
    ['BUILDER', [builderEmail]],
  ]
  for (const [source, texts] of options) {
    const emails = [...addressesIn(texts.map((text) => text ?? ''))].slice(0, 10)
    if (emails.length > 0) return { emails, source }
  }
  return { emails: [], source: null }
}

export function formatCents(cents: number) {
  return (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

export function defaultReminderSubject(companyName = 'Valtrim') {
  return `Payment reminder - past due invoices from ${companyName}`
}

/** It names no amount nor count: the person may leave invoices out, and the table under it always has the right ones. */
export function defaultReminderMessage(senderName: string) {
  return [
    'Hello,',
    'Our records show that the invoices listed below are past due. Could you please let us know when we can expect payment?',
    'If your payment is already on its way, please disregard this message.',
    ['Thank you,', senderName.trim(), 'Valtrim'].filter(Boolean).join('\n'),
  ].join('\n\n')
}

const HEAD = 'padding:8px 10px;background:#f1f5f9;color:#475569;font-size:12px;border-bottom:1px solid #cbd5e1;'
const CELL = 'padding:8px 10px;border-bottom:1px solid #e2e8f0;color:#1e293b;font-size:13px;'
const RIGHT = 'text-align:right;white-space:nowrap;'

function invoiceRow(invoice: OverdueInvoice) {
  const place = [invoice.jobCode && `Job #${invoice.jobCode}`, invoice.community].filter(Boolean).join(' - ')
  const partial = invoice.originalCents != null && invoice.originalCents > invoice.balanceCents
    ? `<br><span style="color:#64748b;font-size:12px;">of ${formatCents(invoice.originalCents)}</span>`
    : ''
  return '<tr>'
    + `<td style="${CELL}font-weight:bold;">${escapeHtml(invoice.invoiceNumber ?? '-')}</td>`
    + `<td style="${CELL}">${escapeHtml(place)}</td>`
    + `<td style="${CELL}white-space:nowrap;">${invoice.invoiceDate ? formatUsDate(invoice.invoiceDate) : '-'}</td>`
    + `<td style="${CELL}white-space:nowrap;">${formatUsDate(invoice.dueDate)}</td>`
    + `<td style="${CELL}${RIGHT}">${invoice.daysPastDue}</td>`
    + `<td style="${CELL}${RIGHT}">${formatCents(invoice.balanceCents)}${partial}</td>`
    + '</tr>'
}

export function renderReminderEmail(
  invoices: OverdueInvoice[],
  { senderName, subject, message }: { senderName: string; subject?: unknown; message?: unknown },
) {
  const text = submissionMessage(message, defaultReminderMessage(senderName))
  const paragraphs = text.split(/\n{2,}/u).map((paragraph) =>
    `<p style="margin:0 0 14px;color:#1e293b;font-size:14px;line-height:1.55;">${
      escapeHtml(paragraph).replaceAll('\n', '<br>')
    }</p>`
  ).join('')
  const heads = ['Invoice', 'Job', 'Invoice date', 'Due date'].map((label) =>
    `<th align="left" style="${HEAD}">${label}</th>`
  ).join('')
    + ['Days past due', 'Balance due'].map((label) => `<th align="right" style="${HEAD}">${label}</th>`).join('')

  return {
    subject: submissionSubject(subject, defaultReminderSubject()),
    message: text,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:760px;">${paragraphs}`
      + `<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;margin-top:6px;">`
      + `<thead><tr>${heads}</tr></thead><tbody>${invoices.map(invoiceRow).join('')}`
      + `<tr><td colspan="5" style="${CELL}${RIGHT}font-weight:bold;">Total past due (${
        plural(invoices.length, 'invoice')
      })</td>`
      + `<td style="${CELL}${RIGHT}font-weight:bold;">${formatCents(totalCents(invoices))}</td></tr>`
      + '</tbody></table></div>',
  }
}

/** The email the Admins get when a reminder went to an address that is not the Builder's nor the company's. */
export function renderReminderExternalNotice(
  { builderName, external, recipients, sentBy, mailbox, subject, total }: {
    builderName: string
    external: string[]
    recipients: string[]
    sentBy: string
    mailbox: string
    subject: string
    total: number
  },
) {
  const rows: [string, string][] = [
    ["Not in the Builder's setup or contacts", external.join(', ')],
    ['All the recipients', recipients.join(', ')],
    ['Sent by', sentBy],
    ['Builder', builderName],
    ['Subject', subject],
    ['Total past due', formatCents(total)],
  ]
  const cells = rows.map(([label, value]) =>
    `<tr><td style="padding:6px 14px 6px 0;color:#64748b;vertical-align:top;">${escapeHtml(label)}</td>`
    + `<td style="padding:6px 0;color:#1e293b;word-break:break-word;">${escapeHtml(value)}</td></tr>`
  ).join('')
  return {
    subject: `A payment reminder for ${builderName} was emailed to an address outside its contacts`
      .replace(/[\r\n]+/gu, ' '),
    html: '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;max-width:680px;">'
      + `<p style="margin:0 0 14px;color:#1e293b;">A payment reminder left from ${escapeHtml(mailbox)} to an address `
      + "that is not in the Builder's setup or contacts. The person who sent it confirmed the address. If you do not "
      + 'recognize it, check with them right away.</p>'
      + `<table style="border-collapse:collapse;font-size:14px;">${cells}</table></div>`,
  }
}
