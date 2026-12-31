import { assertEquals, assertStringIncludes, assertThrows } from '@std/assert'
import {
  oldestCheck,
  type OpenInvoiceRow,
  overdueInvoices,
  ReminderChangedError,
  renderReminderEmail,
  renderReminderExternalNotice,
  reviewedInvoices,
  suggestedRecipients,
} from './paymentReminder.ts'

const TODAY = '2026-12-28'

function row(packageId: number, dueDate: string | null, balanceCents: number, more: Partial<OpenInvoiceRow> = {}) {
  return {
    packageId,
    invoiceNumber: String(15000 + packageId),
    jobCode: '1234',
    community: 'Oak Park',
    invoiceDate: '2026-11-01',
    dueDate,
    originalCents: balanceCents,
    balanceCents,
    state: 'OVERDUE',
    checkedAt: '2026-12-28T19:00:00Z',
    ...more,
  } as OpenInvoiceRow
}

Deno.test('only what is past its Due Date is overdue, the oldest first', () => {
  const overdue = overdueInvoices([
    row(1, '2026-12-27', 100),
    row(2, '2026-12-28', 100), // due today
    row(3, null, 100),
    row(4, '2026-11-28', 100),
    row(5, '2026-11-28', 0),
    row(6, '2026-11-28', 100, { state: 'PAID' }),
  ], TODAY)
  assertEquals(overdue.map(({ packageId, daysPastDue }) => [packageId, daysPastDue]), [[4, 30], [1, 1]])
})

Deno.test('the reminder has the chosen invoices, only while their balances are the ones reviewed', () => {
  const current = overdueInvoices([row(1, '2026-12-01', 5000), row(2, '2026-12-02', 7000)], TODAY)
  assertEquals(reviewedInvoices(current, [{ packageId: '2', balanceCents: 7000 }]).map((i) => i.packageId), [2])
  // Paid in part since, or paid (no longer in the list): nothing goes out.
  assertThrows(() => reviewedInvoices(current, [{ packageId: 1, balanceCents: 6000 }]), ReminderChangedError)
  assertThrows(
    () => reviewedInvoices(current, [{ packageId: 1, balanceCents: 5000 }, { packageId: 9, balanceCents: 1 }]),
    ReminderChangedError,
  )
  assertThrows(() => reviewedInvoices(current, []), Error, 'Choose at least one')
  assertThrows(() => reviewedInvoices(current, undefined), Error, 'Choose at least one')
})

Deno.test('it starts addressed to the AP contacts, else the setup, else the Builder', () => {
  const all = {
    apContacts: ['AP@example.com', null],
    setupDestinations: ['billing@example.com, cc@example.com'],
    builderEmail: 'office@example.com',
  }
  assertEquals(suggestedRecipients(all), { emails: ['ap@example.com'], source: 'AP_CONTACT' })
  assertEquals(suggestedRecipients({ ...all, apContacts: [] }), {
    emails: ['billing@example.com', 'cc@example.com'],
    source: 'BUILDER_SETUP',
  })
  // A portal's address is not an email.
  assertEquals(
    suggestedRecipients({ ...all, apContacts: [], setupDestinations: ['https://portal.example.com'] }).source,
    'BUILDER',
  )
  assertEquals(suggestedRecipients({ apContacts: [], setupDestinations: [], builderEmail: null }), {
    emails: [],
    source: null,
  })
})

Deno.test('the email lists each invoice with its days and balance, and the total', () => {
  const invoices = overdueInvoices([
    row(1, '2026-11-28', 125050, { originalCents: 200000 }),
    row(2, '2026-12-27', 100000, { community: 'A <b>' }),
  ], TODAY)
  const email = renderReminderEmail(invoices, { senderName: 'Sample Person' })
  assertStringIncludes(email.message, 'Thank you,\nSample Person\nValtrim')
  assertStringIncludes(email.html, 'Job #1234 - Oak Park')
  assertStringIncludes(email.html, '11/28/2026')
  assertStringIncludes(email.html, '>30<')
  assertStringIncludes(email.html, '$1,250.50')
  assertStringIncludes(email.html, 'of $2,000.00')
  assertStringIncludes(email.html, 'Total past due (2 invoices)')
  assertStringIncludes(email.html, '$2,250.50')
  assertStringIncludes(email.html, 'A &lt;b&gt;')
})

Deno.test('the person\'s own subject and message are used, and escaped', () => {
  const invoices = overdueInvoices([row(1, '2026-12-01', 100)], TODAY)
  const email = renderReminderEmail(invoices, { senderName: 'X', subject: 'Hi', message: 'One <i>\ntwo' })
  assertEquals(email.subject, 'Hi')
  assertStringIncludes(email.html, 'One &lt;i&gt;<br>two')
  assertThrows(() => renderReminderEmail(invoices, { senderName: 'X', subject: 'a\nb' }))
})

Deno.test('a balance never read from QuickBooks leaves the reading time unknown', () => {
  assertEquals(oldestCheck([{ checkedAt: '2026-12-28T19:00:00+00:00' }, { checkedAt: '2026-12-28T18:00:00+00:00' }]),
    '2026-12-28T18:00:00+00:00')
  assertEquals(oldestCheck([{ checkedAt: '2026-12-28T19:00:00Z' }, { checkedAt: null }]), null)
  assertEquals(oldestCheck([]), null)
})

Deno.test('the Admins are told which address was outside the contacts', () => {
  const notice = renderReminderExternalNotice({
    builderName: 'Builder A',
    external: ['new@example.org'],
    recipients: ['ap@example.com', 'new@example.org'],
    sentBy: 'Sample Person',
    mailbox: 'office@example.com',
    subject: 'Hi',
    total: 5000,
  })
  assertStringIncludes(notice.html, 'new@example.org')
  assertStringIncludes(notice.html, '$50.00')
})
