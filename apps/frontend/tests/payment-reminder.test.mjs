import assert from 'node:assert/strict'
import test from 'node:test'
import {
  chosenInvoices,
  describeRecipientsSource,
  isOldReading,
  overdueBuilders,
  reviewedInvoices,
} from '../src/features/draw-invoice/services/paymentReminderRecord.js'

const invoice = (builderId, balanceCents, daysPastDue) => ({
  builderId,
  builderName: `Builder ${builderId}`,
  balanceCents,
  daysPastDue,
  bucket: daysPastDue > 0 ? 'DAYS_1_30' : 'CURRENT',
})

test('only Builders with invoices past due can be reminded, the largest debt first', () => {
  const builders = overdueBuilders([
    invoice('A', 500, 3),
    invoice('A', 700, 0), // due today
    invoice('B', 900, 10),
    invoice('B', 100, 1),
    invoice('C', 9000, -5),
    invoice('D', 9000, null), // no Due Date
  ])
  assert.deepEqual(builders, [
    { id: 'B', name: 'Builder B', invoiceCount: 2, totalCents: 1000 },
    { id: 'A', name: 'Builder A', invoiceCount: 1, totalCents: 500 },
  ])
})

test('an invoice left out is not in the total nor in what is sent', () => {
  const invoices = [
    { packageId: 1, balanceCents: 500, invoiceNumber: '15001' },
    { packageId: 2, balanceCents: 700, invoiceNumber: '15002' },
  ]
  const { chosen, totalCents } = chosenInvoices(invoices, new Set([1]))
  assert.equal(totalCents, 700)
  assert.deepEqual(reviewedInvoices(chosen), [{ packageId: 2, balanceCents: 700 }])
})

test('balances read over 2 hours ago, or never, ask for a new reading', () => {
  const now = new Date('2026-12-28T20:00:00Z')
  assert.equal(isOldReading('2026-12-28T19:00:00Z', now), false)
  assert.equal(isOldReading('2026-12-28T17:59:00Z', now), true)
  assert.equal(isOldReading(null, now), true)
})

test('it says where the addresses come from, or that there are none', () => {
  assert.match(describeRecipientsSource('AP_CONTACT'), /AP contacts/)
  assert.match(describeRecipientsSource('BUILDER_SETUP'), /Setup address/)
  assert.match(describeRecipientsSource(null), /no email address on file/)
})
