import { assert, assertEquals, assertStringIncludes } from '@std/assert'
import {
  type BegunNotice, buildKbNotice, noticeAfterRead, type NoticeContent, type NoticeOrder, noticeSubject, orderChanges, sendKbNotice,
} from './kbPortalNotice.ts'
import { MicrosoftMailError } from './microsoftMail.ts'

const ORDER: NoticeOrder = {
  orderNumber: '990000001', division: '3022', communityId: '999001', community: 'Sample Oaks - 999', jobCode: '9001', lotKey: '24',
  description: 'Sample Draw 1', type: 'Work Order', amount: 1055, dateSent: '2026-12-16', attention: 'CHANGED',
  reviewedAt: '2026-12-10T00:00:00Z', notes: ['Ask Ana'],
  changes: [
    { kind: 'CHANGED', at: '2026-12-17T00:00:00Z', fields: { amount: { from: 1042, to: 1055 }, dateSent: { from: null, to: '2026-12-16' } } },
    { kind: 'CHANGED', at: '2026-12-01T00:00:00Z', fields: { lot: { from: '023', to: '024' } } },
  ],
}
const content = (more: Partial<NoticeContent> = {}): NoticeContent => ({
  counts: { problems: 0, orders: 0, lots: 0 }, problems: [], orders: [], lots: [], ...more,
})
const STOPPED = { division: 'Inland Empire', code: 'LOGIN_FAILED', error: 'KB Home did not accept the password.', stopped: true }

Deno.test('the subject says what there is to do', () => {
  assertEquals(noticeSubject(content({ counts: { problems: 0, orders: 1, lots: 2 } })), 'KB Home: 1 order to review, 2 Lots different from Valtrim')
  assertEquals(noticeSubject(content()), 'KB Home: nothing to review')
  assertEquals(
    noticeSubject(content({ counts: { problems: 2, orders: 3, lots: 0 }, problems: [STOPPED, { community: 'Sample', code: 'NOT_SAVED', error: 'x', stopped: false }] })),
    'KB Home: Inland Empire is not being read, 3 orders to review, 1 community not read',
  )
  assertEquals(
    noticeSubject(content({ counts: { problems: 1, orders: 0, lots: 0 }, problems: [{ ...STOPPED, code: 'PORTAL_UNAVAILABLE', stopped: false }] })),
    'KB Home: Inland Empire not read for a while',
  )
  assertEquals(
    noticeSubject(content({ counts: { problems: 2, orders: 0, lots: 0 }, problems: [STOPPED, { ...STOPPED, division: 'Los Angeles-Ventura' }] })),
    'KB Home: Inland Empire and Los Angeles-Ventura are not being read',
  )
})

Deno.test('an order tells only what changed since it was reviewed', () => {
  assertEquals(orderChanges(ORDER), ['Amount $1,042.00 → $1,055.00', 'Date sent none → 12/16/2026'])
  assertEquals(orderChanges({ ...ORDER, reviewedAt: null }).at(-1), 'Lot 023 → 024')
  assertEquals(orderChanges({ ...ORDER, changes: [{ kind: 'GONE', at: '2026-12-17T00:00:00Z', fields: {} }] }), ['No longer in the KB Home list'])
})

Deno.test('the email has the orders, the Lots and links to each one', () => {
  const { html } = buildKbNotice(content({
    counts: { problems: 0, orders: 31, lots: 2 },
    orders: [ORDER],
    lots: [
      { division: '3022', communityId: '999001', community: 'Sample Oaks - 999', jobCode: '9001', lotKey: '28', status: 'DIFFERENT', difference: -13 },
      { division: '3022', communityId: '999001', community: 'Sample Oaks - 999', jobCode: '9001', lotKey: '29', status: 'NO_PRICE', difference: null },
    ],
  }), { appUrl: 'https://app.example.com/anything' })
  for (const text of ['Changed', 'Note: Ask Ana', '$1,055.00', '-$13.00', 'KB Home pays less', 'no price to compare', 'And 30 more in KB Orders.']) {
    assertStringIncludes(html, text)
  }
  assertStringIncludes(html, 'href="https://app.example.com/kb-orders?view=lots&amp;lot=3022_999001_24"')
})

Deno.test('Lots of a community with the same difference share a row, each with its link', () => {
  const lot = (lotKey: string, difference: number, communityId = '999001', kb = 110): NoticeContent['lots'][number] => ({
    division: '3022', communityId, community: `Sample ${communityId}`, jobCode: '9001', lotKey, status: 'DIFFERENT', difference,
    moneyDifferences: [{ code: 'Base house', kb, valtrim: 100, state: 'DIFFERENT' }],
  })
  const lots = [lot('1', 50), lot('2', 50), lot('3', 75), lot('4', 50, '999002'), lot('5', 50, '999001', 120)]
  const { html } = buildKbNotice(content({ counts: { problems: 0, orders: 0, lots: 5 }, lots }), { appUrl: 'https://app.example.com' })
  assertEquals(html.match(/Sample 99900\d/gu), ['Sample 999001', 'Sample 999002'])
  assertEquals([...html.matchAll(/<td style="[^"]*">((?:<a [^>]*>\w+<\/a>(?:, )?)+)<\/td>/gu)].map((m) => m[1].replace(/<[^>]+>/gu, '')), ['1, 2', '3', '5', '4'])
  assertEquals(html.match(/lot=3022_99900\d_\d/gu)!.length, 5)
  assertEquals(html.match(/ each</gu)!.length, 1)
})

Deno.test('a Lot whose total matches says which Options do not', () => {
  const lot = { division: '3022', communityId: '999001', community: 'Sample Oaks - 999', jobCode: '9001', lotKey: '30', difference: 0 }
  const { subject, html } = buildKbNotice(content({
    counts: { problems: 0, orders: 0, lots: 1 },
    lots: [{
      ...lot, status: 'OPTIONS', moneyDifferences: [
        { code: 'X1', kb: 30, valtrim: 50, state: 'DIFFERENT' }, { code: 'X<2', kb: 20, valtrim: null, state: 'ONLY_KB' },
        { code: 'X3', kb: null, valtrim: 5, state: 'ONLY_VALTRIM' }, { code: 'Base house', kb: 110, valtrim: 100, state: 'DIFFERENT' },
      ],
    }],
  }))
  assertEquals(subject, 'KB Home: 1 Lot different from Valtrim')
  for (const text of [
    'The total matches, its Options do not', 'Option X1: KB Home $30.00, Valtrim $50.00', 'Option X&lt;2: KB Home $20.00, not in the Lot',
    'Option X3: Valtrim $5.00, not in the KB Home order', 'Base house: KB Home $110.00, Valtrim $100.00',
  ]) assertStringIncludes(html, text)
})

Deno.test('text from KB Home is never HTML, and without an address there are no links', () => {
  const { html } = buildKbNotice(content({ counts: { problems: 0, orders: 1, lots: 0 }, orders: [{ ...ORDER, description: '<img src=x>', community: 'A & "B"' }] }))
  assert(!html.includes('<img') && !html.includes('href='))
  assertStringIncludes(html, '&lt;img src=x&gt;')
  assertStringIncludes(html, 'A &amp; &quot;B&quot;')
})

Deno.test('a division that stopped says what to do', () => {
  const { html } = buildKbNotice(content({ counts: { problems: 1, orders: 0, lots: 0 }, problems: [STOPPED] }))
  assertStringIncludes(html, 'Automatic reads of this division are stopped. Check the password')
})

const begun: BegunNotice = { noticeId: 7, recipients: ['ana@example.com'], content: content({ counts: { problems: 0, orders: 1, lots: 0 }, orders: [ORDER] }) }

function recorder(answer: unknown = null) {
  const calls: Array<[string, Record<string, unknown>]> = []
  return { calls, client: { rpc: (name: string, args: Record<string, unknown>) => (calls.push([name, args]), Promise.resolve({ data: answer, error: null })) } }
}

Deno.test('how the email ended is recorded, and it is tried only once', async () => {
  for (const [failure, status] of [
    [null, 'SENT'],
    [new MicrosoftMailError('Microsoft is busy.'), 'FAILED'],
    [new MicrosoftMailError('Not confirmed.', true), 'UNCERTAIN'],
    [new Error('Missing Edge Function secret.'), 'FAILED'],
  ] as const) {
    const { calls, client } = recorder()
    let sends = 0
    const outcome = await sendKbNotice(begun, {
      client,
      send: ({ to, reference }) => {
        sends += 1
        assertEquals([to, reference], [['ana@example.com'], 'kb-notice-7'])
        return failure ? Promise.reject(failure) : Promise.resolve('microsoft:x')
      },
    })
    assertEquals([outcome.status, sends, calls.length, calls[0][1].p_status], [status, 1, 1, status])
  }
})

Deno.test('nothing new, nothing sent', async () => {
  const { calls, client } = recorder(null)
  const outcome = await noticeAfterRead(3, { client, send: () => Promise.reject(new Error('must not send')) })
  assertEquals([outcome, calls], [null, [['begin_kb_portal_notice', { p_run_id: 3 }]]])
})
