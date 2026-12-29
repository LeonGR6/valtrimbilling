import { assertEquals, assertRejects, assertThrows } from '@std/assert'
import { AR_CHECK_PROMPT, amountCents, ArCheckReadError, parseChecks, readChecksWithAi } from './arCheckRead.ts'

const check = (over: Record<string, unknown> = {}) => ({
  payer: 'Sample Homes', payee: 'Valtrim Inc', check_number: '10452', date: '2026-12-15', amount: '$1,500.00', amount_in_words: '1500.00', memo: null,
  lines: [
    { text: 'INV 15001 Lot 4', invoice: '15001', order: null, change_order: null, job: null, community: null, phase: null, lots: ['4'], draw: null, option: null, amount: '1,600.00' },
    { text: 'Deduction', invoice: null, lots: [], draw: null, amount: '(100.00)' },
  ], ...over,
})
const answer = (...checks: unknown[]) => JSON.stringify({ checks })

Deno.test('amounts as the checks print them', () => {
  assertEquals(['$1,234.50', '**12.00', '(12.00)', '12.00-', '-3.5', '.99', 7.1].map(amountCents), [123450, 1200, -1200, -1200, -350, 99, 710])
  assertEquals(['', 'abc', '(5.00', '1,23.00', null, NaN].map(amountCents), [null, null, null, null, null, null])
})

Deno.test('a good check has no warnings', () => {
  const [read] = parseChecks(answer(check()))
  assertEquals(read.warnings, [])
  assertEquals([read.amount, read.date, read.checkNumber, read.lines.map((line) => line.amount)], [1500, '2026-12-15', '10452', [1600, -100]])
})

Deno.test('what does not fit is told', () => {
  const [read] = parseChecks(answer(check({ amount: '1,700.00', payee: 'Other Company', date: '2026-02-30', check_number: null })))
  assertEquals(read.warnings, [
    'The amount in figures ($1,700.00) and in words ($1,500.00) are different.',
    'It is paid to "Other Company", not to Valtrim.',
    'The date of the check could not be read.',
    'The check number could not be read.',
    'The lines add up to $1,500.00 and the check is for $1,700.00.',
  ])
  const [unread] = parseChecks(answer(check({ lines: [{ text: 'Lot 9', amount: '1?0' }] })))
  assertEquals(unread.warnings, ['The amount of "Lot 9" could not be read.'])
})

Deno.test('the bank line of a check is never kept', () => {
  const [read] = parseChecks(answer(check({ memo: '⑆122000661⑆ 000123456789⑈', payer: '122000661 000123456789' })))
  assertEquals([read.memo, read.payer], [null, null])
  // An order number of nine digits is not one.
  const [order] = parseChecks(answer(check({ lines: [{ text: '175307748 Lot 22', order: '175307748', amount: '1500' }] })))
  assertEquals([order.lines[0].order, order.lines[0].text], ['175307748', '175307748 Lot 22'])
})

Deno.test('the page of the check is kept only when it can be one', () => {
  assertEquals([3, null, 0, 'two', 1.5, undefined].map((page) => parseChecks(answer(check({ page })))[0].page), [3, null, null, null, null, null])
})

Deno.test('several checks, and no check', () => {
  assertEquals(parseChecks('```json\n' + answer(check(), check({ check_number: '10453' })) + '\n```').length, 2)
  assertThrows(() => parseChecks(answer()), ArCheckReadError, 'No check was found')
  assertThrows(() => parseChecks('hello'), ArCheckReadError, 'as expected')
})

Deno.test('the files go to the model and the tokens are counted', async () => {
  const events: unknown[] = []
  let sent: { contents: { parts: { inline_data?: { mime_type: string } }[] }[]; system_instruction: { parts: { text: string }[] } } | null = null
  const statuses = [503, 200]
  const { checks, model } = await readChecksWithAi([{ name: 'a.jpg', mimeType: 'image/jpeg', bytes: new Uint8Array([1, 2]) }], {
    apiKey: 'test', retryWaitMs: 0, onUsage: (event) => events.push([event.provider, event.succeeded, event.totalTokens]),
    fetcher: (_url, init) => {
      sent = JSON.parse(String(init?.body))
      return Promise.resolve(Response.json(
        { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'thinking', thought: true }, { text: answer(check()) }] } }], usageMetadata: { totalTokenCount: 9 } },
        { status: statuses.shift() },
      ))
    },
  })
  assertEquals([checks.length, model, events], [1, 'gemini-pro-latest', [['gemini', true, 9]]])
  assertEquals(sent!.contents[0].parts[1].inline_data?.mime_type, 'image/jpeg')
  assertEquals(sent!.system_instruction.parts[0].text, AR_CHECK_PROMPT)
  await assertRejects(() => readChecksWithAi([], { apiKey: 'test', retryWaitMs: 0, fetcher: () => Promise.resolve(new Response('', { status: 400 })) }), ArCheckReadError, 'not available')
})
