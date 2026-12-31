import { assert, assertEquals, assertStringIncludes } from '@std/assert'
import { appOrigin, buildPendingEmail, type PendingOrder, sendPendingEmail } from './changeOrderInvoiceEmail.ts'
import { MicrosoftMailError } from './microsoftMail.ts'

const order = (id: number, more: Partial<PendingOrder> = {}): PendingOrder => ({
  id,
  number: `CO-000${id}`,
  poCoNumber: `PO-${id}`,
  builder: 'Sample Homes',
  jobCode: '1401',
  community: 'Oak Park',
  amount: 100.1,
  approvedOn: '2026-12-04',
  daysApproved: 24,
  workDate: '2026-12-10',
  state: 'DONE',
  ...more,
})
const content = (orders: PendingOrder[]) => ({
  count: orders.length,
  total: orders.reduce((total, { amount }) => total + amount, 0),
  orders,
})

Deno.test('what can be invoiced now goes apart from what waits, each with its total', () => {
  const { subject, html } = buildPendingEmail(content([
    order(1),
    order(2, { amount: 200.2, daysApproved: 30 }),
    order(3, { state: 'SCHEDULED', workDate: '2027-01-11', amount: 50 }),
    order(4, { state: 'NO_DATE', workDate: null, amount: 1000 }),
  ]))
  assertEquals(subject, '4 Extras / COs to invoice: $1,350.30 (2 ready now)')
  assertStringIncludes(html, 'Ready to invoice: 2 - $300.30')
  assertStringIncludes(html, 'Waiting for the work: 1 - $50.00')
  assertStringIncludes(html, 'No date on the Calendar: 1 - $1,000.00')
  assertStringIncludes(html, '1/11/2027')
  // The one approved the longest ago first.
  assert(html.indexOf('CO-0002') < html.indexOf('CO-0001'))
})

Deno.test('one whose Package has no invoice yet says so', () => {
  const { html } = buildPendingEmail(content([order(1, { packageNumber: 'CP-1' }), order(2, { packageNumber: null })]))
  assertStringIncludes(html, 'Package CP-1 is a Draft: create its invoice')
  assertEquals(html.split('is a Draft').length, 2)
})

Deno.test('one alone, and none', () => {
  assertEquals(buildPendingEmail(content([order(1)])).subject, '1 Extra / CO to invoice: $100.10')
  assertEquals(buildPendingEmail(content([])).subject, 'No Extras / COs to invoice')
})

Deno.test('texts are escaped, and links only go to a safe address', () => {
  const orders = content([order(1, { builder: 'A <b> & Co' })])
  const linked = buildPendingEmail(orders, { appUrl: 'https://app.example.com/anything' }).html
  assertStringIncludes(linked, 'A &lt;b&gt; &amp; Co')
  assertStringIncludes(linked, 'href="https://app.example.com/change-orders/1"')
  assertEquals(buildPendingEmail(orders, { appUrl: 'javascript:alert(1)' }).html.includes('href'), false)
  assertEquals(appOrigin(null), null)
})

Deno.test('it records how the email ended, and an unconfirmed one is not a failed one', async () => {
  const run = async (send: () => Promise<string>) => {
    let recorded: Record<string, unknown> = {}
    const client = {
      rpc: (_name: string, args: Record<string, unknown>) => {
        recorded = args
        return Promise.resolve({ data: null, error: null })
      },
    }
    await sendPendingEmail({ emailId: 7, recipients: ['a@example.com'], content: content([order(1)]) }, { client, send })
    return recorded
  }
  assertEquals((await run(() => Promise.resolve('microsoft:x'))).p_status, 'SENT')
  assertEquals((await run(() => Promise.reject(new MicrosoftMailError('no')))).p_status, 'FAILED')
  assertEquals((await run(() => Promise.reject(new MicrosoftMailError('maybe', true)))).p_status, 'UNCERTAIN')
})
