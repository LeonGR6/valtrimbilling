// The Valtrim Billing Assistant: answers a question about the business by letting Gemini read the database.
//
// POST body: { messages: [{ role: 'user' | 'assistant', content, queries? }] }, the conversation so far; the last
// message is the new question. Answer: { answer (Markdown), queries: [{ purpose, sql, rowCount, truncated, error }],
// model }.
//
// Gemini (GEMINI_API_KEY; model BILLING_ASSISTANT_GEMINI_MODEL, default gemini-flash-latest; thinking
// BILLING_ASSISTANT_REASONING_EFFORT, default medium) is told the tables the caller can read and writes SELECT queries;
// each one runs through valtrim.assistant_query.
//
// Trust boundary: everything runs with the caller's own JWT. The database decides who may use the assistant
// (private.can_use_billing_assistant: Admins for now) and what each query can read (the caller's grants and row level
// security), and it runs every query in a read-only transaction. The service role is never used. Neither the question
// nor the rows are logged; failures are logged by class only.

import { handlePreflight, json } from '../_shared/cors.ts'
import {
  askAssistant,
  BillingAssistantError,
  buildSystemPrompt,
  DEFAULT_MODEL,
  DEFAULT_REASONING_EFFORT,
  geminiCaller,
  MAX_ROWS,
  parseConversation,
  type QueryResult,
} from '../_shared/billingAssistant.ts'
import { userClient } from '../_shared/supabase.ts'
import { saveAiUsage, usageCollector } from '../_shared/aiUsage.ts'

// The whole answer, every model call and query included, stays inside the Edge Function wall clock.
const ANSWER_BUDGET_MS = 120_000

Deno.serve(async (req) => {
  const startedAt = Date.now()
  const preflight = handlePreflight(req)
  if (preflight) return preflight
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)

  const apiKey = Deno.env.get('GEMINI_API_KEY')?.trim() ?? ''
  if (!apiKey) return json({ error: 'The assistant is not set up (the Gemini key is missing).' }, 503)

  let conversation
  try {
    conversation = parseConversation(await req.json().catch(() => null))
  } catch (error) {
    const known = error instanceof BillingAssistantError
    return json({ error: known ? error.message : 'Send a question.' }, known ? error.status : 400)
  }

  // Who is asking, with their own permissions.
  const caller = userClient(req)
  const { data: { user }, error: authError } = await caller.auth.getUser()
  if (authError || !user) return json({ error: 'Sign in again.' }, 401)

  const { data: profile } = await caller.from('app_users').select('name').eq('id', user.id).maybeSingle()
  const { data: schema, error: schemaError } = await caller.rpc('assistant_schema')
  if (schemaError) {
    if (schemaError.code === '42501') return json({ error: 'You do not have permission to use the assistant.' }, 403)
    console.error('billing-assistant schema failed:', schemaError.code ?? 'unknown')
    return json({ error: 'The assistant could not read the database. Try again.' }, 500)
  }

  const runSql = async (sql: string): Promise<QueryResult> => {
    const { data, error } = await caller.rpc('assistant_query', { p_sql: sql, p_max_rows: MAX_ROWS })
    if (error) return { error: error.message, code: error.code }
    return (data ?? { error: 'The query gave no answer.' }) as QueryResult
  }

  const usage = usageCollector()
  try {
    const result = await askAssistant({
      conversation,
      system: buildSystemPrompt({ schema: String(schema ?? ''), today: new Date(), userName: profile?.name }),
      model: Deno.env.get('BILLING_ASSISTANT_GEMINI_MODEL')?.trim() || DEFAULT_MODEL,
      reasoningEffort: Deno.env.get('BILLING_ASSISTANT_REASONING_EFFORT')?.trim() || DEFAULT_REASONING_EFFORT,
      callModel: geminiCaller(apiKey, fetch, usage.sink),
      runSql,
      deadline: startedAt + ANSWER_BUDGET_MS,
    })
    return json(result)
  } catch (error) {
    if (error instanceof BillingAssistantError) {
      console.error('billing-assistant failed:', error.status)
      return json({ error: error.message }, error.status)
    }
    console.error('billing-assistant failed:', (error as Error)?.name ?? 'Error')
    return json({ error: 'The assistant could not answer. Try again.' }, 500)
  } finally {
    await saveAiUsage(caller, 'billing_assistant', usage.events)
  }
})
