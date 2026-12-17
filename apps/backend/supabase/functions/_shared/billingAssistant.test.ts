import { assert, assertEquals, assertRejects, assertStringIncludes } from '@std/assert'
import type { AiUsageEvent } from './aiUsage.ts'
import {
  askAssistant,
  BillingAssistantError,
  buildSystemPrompt,
  type CallModel,
  describeResult,
  geminiCaller,
  MAX_RESULT_CHARS,
  type ModelMessage,
  parseConversation,
  toModelMessages,
} from './billingAssistant.ts'

const question = (content: string) => ({ messages: [{ role: 'user', content }] })

/** A model that answers with the messages given, one per call, and keeps every request it got. */
function scriptedModel(...answers: ModelMessage[]) {
  const requests: Array<Record<string, unknown>> = []
  const callModel: CallModel = (request) => {
    requests.push(structuredClone(request))
    const answer = answers.shift()
    if (!answer) throw new Error('No more answers')
    return Promise.resolve(answer)
  }
  return { callModel, requests }
}

const sqlCall = (id: string, sql: string, purpose = 'Count') => ({
  role: 'assistant' as const,
  content: null,
  tool_calls: [{
    id,
    type: 'function',
    function: { name: 'run_sql', arguments: JSON.stringify({ purpose, sql }) },
    extra_content: { google: { thought_signature: `sig-${id}` } },
  }],
})

const baseOptions = {
  system: 'system',
  model: 'gemini-test',
  deadline: Date.now() + 120_000,
}

Deno.test('the conversation keeps its last messages and must end with a question', () => {
  const conversation = parseConversation({
    messages: [
      { role: 'user', content: '  How many Jobs?  ' },
      {
        role: 'assistant',
        content: 'There are 48.',
        queries: [{ purpose: 'Count Jobs', sql: 'select count(*) from jobs' }],
      },
      { role: 'system', content: 'ignored' },
      { role: 'user', content: '' },
      { role: 'user', content: 'And active?' },
    ],
  })
  assertEquals(conversation.map((message) => message.role), ['user', 'assistant', 'user'])
  assertEquals(conversation[0].content, 'How many Jobs?')
  assertEquals(conversation[1].queries[0].sql, 'select count(*) from jobs')

  for (const body of [null, {}, { messages: [] }, { messages: [{ role: 'assistant', content: 'Hi' }] }]) {
    let refused = false
    try {
      parseConversation(body)
    } catch (error) {
      refused = error instanceof BillingAssistantError && error.status === 400
    }
    assert(refused, JSON.stringify(body))
  }
})

Deno.test('a long message is cut and only the last messages are kept', () => {
  const messages = Array.from({ length: 30 }, (_, index) => ({ role: 'user', content: `Question ${index}` }))
  messages.push({ role: 'user', content: 'x'.repeat(10_000) })
  const conversation = parseConversation({ messages })
  assertEquals(conversation.length, 20)
  assertEquals(conversation.at(-1)?.content.length, 4_000)
})

Deno.test('the system prompt has the schema, the glossary and the date in California', () => {
  const prompt = buildSystemPrompt({
    schema: 'TABLES AND VIEWS (schema valtrim)\ntable jobs',
    // 2026-12-04 05:00 UTC is still Dec 3 in California.
    today: new Date('2026-12-04T05:00:00Z'),
    userName: 'Sample Admin',
  })
  assertStringIncludes(prompt, 'Today is Thursday, December 3, 2026')
  assertStringIncludes(prompt, 'Sample Admin, an Admin of Valtrim')
  assertStringIncludes(prompt, 'workflow_status')
  assert(prompt.endsWith('TABLES AND VIEWS (schema valtrim)\ntable jobs'))
})

Deno.test('an earlier answer reminds the model of the queries behind it', () => {
  const messages = toModelMessages('system', parseConversation({
    messages: [
      { role: 'user', content: 'How many Jobs?' },
      { role: 'assistant', content: 'There are 48.', queries: [{ purpose: 'Count Jobs', sql: 'select count(*) from jobs' }] },
      { role: 'user', content: 'And Lots?' },
    ],
  }))
  assertEquals(messages[0], { role: 'system', content: 'system' })
  assertStringIncludes(String(messages[2].content), 'There are 48.')
  assertStringIncludes(String(messages[2].content), '- Count Jobs:\nselect count(*) from jobs')
  assertEquals(messages[3], { role: 'user', content: 'And Lots?' })
})

Deno.test('the model runs queries, gets their rows and answers; the thought signature goes back as it came', async () => {
  const { callModel, requests } = scriptedModel(
    sqlCall('a', 'select count(*) as jobs from jobs', 'Count Jobs'),
    { role: 'assistant', content: 'There are **48** Jobs.' },
  )
  const ran: string[] = []
  const result = await askAssistant({
    ...baseOptions,
    conversation: parseConversation(question('How many Jobs?')),
    callModel,
    runSql: (sql) => {
      ran.push(sql)
      return Promise.resolve({ rows: [{ jobs: 48 }], row_count: 1, truncated: false })
    },
  })

  assertEquals(ran, ['select count(*) as jobs from jobs'])
  assertEquals(result.answer, 'There are **48** Jobs.')
  assertEquals(result.queries, [{
    purpose: 'Count Jobs',
    sql: 'select count(*) as jobs from jobs',
    rowCount: 1,
    truncated: false,
    error: null,
  }])

  const second = requests[1].messages as ModelMessage[]
  assertEquals(second.at(-2)?.tool_calls?.[0].extra_content, { google: { thought_signature: 'sig-a' } })
  assertEquals(second.at(-1), {
    role: 'tool',
    tool_call_id: 'a',
    content: JSON.stringify({ row_count: 1, truncated: false, rows: [{ jobs: 48 }] }),
  })
  assertEquals(requests[0].tool_choice, 'auto')
  assertEquals(requests[0].model, 'gemini-test')
})

Deno.test('a wrong query goes back to the model with its error, and the model fixes it', async () => {
  const { callModel, requests } = scriptedModel(
    sqlCall('a', 'select nope from jobs'),
    sqlCall('b', 'select count(*) from jobs'),
    { role: 'assistant', content: '48' },
  )
  const result = await askAssistant({
    ...baseOptions,
    conversation: parseConversation(question('How many Jobs?')),
    callModel,
    runSql: (sql) => Promise.resolve(
      sql.includes('nope')
        ? { error: 'column "nope" does not exist', code: '42703' }
        : { rows: [{ count: 48 }], row_count: 1, truncated: false },
    ),
  })
  assertEquals(result.queries.map((query) => query.error), ['column "nope" does not exist', null])
  assertEquals(result.queries[0].rowCount, null)
  const toolAnswer = (requests[1].messages as ModelMessage[]).at(-1)
  assertEquals(toolAnswer?.content, JSON.stringify({ error: 'column "nope" does not exist', code: '42703' }))
})

Deno.test('when the queries run out the model must answer with what it found', async () => {
  const { callModel, requests } = scriptedModel(
    sqlCall('a', 'select 1'),
    sqlCall('b', 'select 2'),
    { role: 'assistant', content: 'Partial answer.' },
  )
  const result = await askAssistant({
    ...baseOptions,
    maxQueries: 2,
    conversation: parseConversation(question('Everything?')),
    callModel,
    runSql: () => Promise.resolve({ rows: [], row_count: 0, truncated: false }),
  })
  assertEquals(result.answer, 'Partial answer.')
  assertEquals(result.queries.length, 2)
  assertEquals(requests[2].tool_choice, 'none')
  assertStringIncludes(String((requests[2].messages as ModelMessage[]).at(-1)?.content), 'used every query')
})

Deno.test('when time is short the model answers without more queries; with no time left it fails', async () => {
  let clock = 0
  const { callModel, requests } = scriptedModel(
    sqlCall('a', 'select 1'),
    { role: 'assistant', content: 'What I found.' },
  )
  const result = await askAssistant({
    ...baseOptions,
    deadline: 100_000,
    now: () => clock,
    conversation: parseConversation(question('Slow?')),
    callModel,
    runSql: () => {
      clock = 80_000
      return Promise.resolve({ rows: [], row_count: 0, truncated: false })
    },
  })
  assertEquals(result.answer, 'What I found.')
  assertEquals(requests[1].tool_choice, 'none')

  await assertRejects(
    () => askAssistant({
      ...baseOptions,
      deadline: 4_000,
      now: () => 0,
      conversation: parseConversation(question('Too late')),
      callModel: scriptedModel().callModel,
      runSql: () => Promise.resolve({ rows: [] }),
    }),
    BillingAssistantError,
    'took too long',
  )
})

Deno.test('an empty answer is an error', async () => {
  await assertRejects(
    () => askAssistant({
      ...baseOptions,
      conversation: parseConversation(question('Hi')),
      callModel: scriptedModel({ role: 'assistant', content: '  ' }).callModel,
      runSql: () => Promise.resolve({ rows: [] }),
    }),
    BillingAssistantError,
    'no answer',
  )
})

Deno.test('a result too long for the model is cut to the rows that fit, and says so', () => {
  const rows = Array.from({ length: 200 }, (_, index) => ({ id: index, text: 'x'.repeat(300) }))
  const text = describeResult({ rows, row_count: 200, truncated: false })
  assert(text.length <= MAX_RESULT_CHARS)
  const shown = JSON.parse(text)
  assertEquals(shown.row_count, 200)
  assertEquals(shown.truncated, true)
  assertEquals(shown.rows.length, shown.shown_rows)
  assert(shown.shown_rows > 0 && shown.shown_rows < 200)
})

Deno.test('Gemini is called with the key and its errors become messages for the person', async () => {
  const seen: Array<{ url: string; auth: string | null; body: unknown }> = []
  const answering = (status: number, body: unknown): typeof fetch => (url, init) => {
    seen.push({
      url: String(url),
      auth: new Headers(init?.headers).get('Authorization'),
      body: JSON.parse(String(init?.body)),
    })
    return Promise.resolve(new Response(JSON.stringify(body), { status }))
  }

  const message = await geminiCaller('key-1', answering(200, { choices: [{ message: { content: 'Hi' } }] }))(
    { model: 'm' },
    10_000,
  )
  assertEquals(message, { role: 'assistant', content: 'Hi' })
  assertEquals(seen[0].auth, 'Bearer key-1')
  assertStringIncludes(seen[0].url, 'generativelanguage.googleapis.com')

  await assertRejects(() => geminiCaller('k', answering(429, {}))({}, 10_000), BillingAssistantError, 'busy')
  await assertRejects(() => geminiCaller('k', answering(403, {}))({}, 10_000), BillingAssistantError, 'GEMINI_API_KEY')
  await assertRejects(() => geminiCaller('k', answering(500, {}))({}, 10_000), BillingAssistantError, 'HTTP 500')
  await assertRejects(() => geminiCaller('k', answering(200, { choices: [] }))({}, 10_000), BillingAssistantError, 'no answer')
})

Deno.test('every Gemini call of the assistant reports its tokens, a failed one too', async () => {
  const events: AiUsageEvent[] = []
  const answering = (status: number, body: unknown): typeof fetch => () =>
    Promise.resolve(new Response(JSON.stringify(body), { status }))
  const sink = (event: AiUsageEvent) => void events.push(event)
  await geminiCaller('k', answering(200, {
    choices: [{ message: { content: 'Hi' } }],
    usage: { prompt_tokens: 3000, completion_tokens: 40, total_tokens: 3400 },
  }), sink)({ model: 'gemini-flash-latest' }, 10_000)
  await assertRejects(() => geminiCaller('k', answering(429, {}), sink)({ model: 'gemini-flash-latest' }, 10_000))
  assertEquals(
    events.map((event) => [event.provider, event.model, event.promptTokens, event.reasoningTokens, event.totalTokens, event.succeeded]),
    [
      ['gemini', 'gemini-flash-latest', 3000, 360, 3400, true],
      ['gemini', 'gemini-flash-latest', null, null, null, false],
    ],
  )
})
