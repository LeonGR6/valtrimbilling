// The payment reminder a person sends to a Builder from A/R. Pure helpers; the calls are in
// paymentReminderRepository.js.

import { totalReceivables } from '../utils/receivablesAging.js'

/**
 * The Builders with invoices past due, the one that owes the most first. `invoices` are buildReceivableInvoices'
 * as of today: a later "Aged as of" day would count invoices that are not due yet.
 */
export function overdueBuilders(invoices) {
  const builders = new Map()
  for (const invoice of invoices) {
    if (!(invoice.daysPastDue > 0)) continue
    const builder = builders.get(invoice.builderId)
      ?? { id: invoice.builderId, name: invoice.builderName, invoices: [] }
    builder.invoices.push(invoice)
    builders.set(invoice.builderId, builder)
  }
  return [...builders.values()]
    .map(({ id, name, invoices: overdue }) => ({
      id,
      name,
      invoiceCount: overdue.length,
      totalCents: totalReceivables(overdue).totalCents,
    }))
    .sort((a, b) => b.totalCents - a.totalCents || a.name.localeCompare(b.name))
}

const SOURCE_TEXT = {
  AP_CONTACT: 'Filled in with the Builder’s AP contacts.',
  BUILDER_SETUP: 'Filled in with the Builder Setup address, because the Builder has no AP contact with an email.',
  BUILDER: 'Filled in with the Builder’s own address, because it has no AP contact nor Setup address.',
}

/** Where the addresses the email starts with come from. */
export function describeRecipientsSource(source) {
  return SOURCE_TEXT[source] ?? 'This Builder has no email address on file. Type the recipients.'
}

/** The invoices left in, and what they add up to. */
export function chosenInvoices(invoices, leftOut) {
  const chosen = invoices.filter(({ packageId }) => !leftOut.has(packageId))
  return { chosen, totalCents: chosen.reduce((total, { balanceCents }) => total + balanceCents, 0) }
}

/** The invoices as the person saw them: the server refuses one whose balance is no longer that. */
export function reviewedInvoices(chosen) {
  return chosen.map(({ packageId, balanceCents }) => ({ packageId, balanceCents }))
}

const OLD_READING_MS = 2 * 60 * 60 * 1000

/** Whether the balances are old enough (or unknown) to check QuickBooks before asking for money. */
export function isOldReading(checkedAt, now = new Date()) {
  const read = Date.parse(checkedAt ?? '')
  return Number.isNaN(read) || now.getTime() - read > OLD_READING_MS
}
