// KB Orders AI: explains a Lot, proposes rules for an instruction, and proposes how to read a changed list
// (_shared/kbPortalAi.ts, migration 20270108136800).
//
// POST body, one of:
//   { action: 'explain', division, communityId, lotKey, question? }  -> { explanation, certainty, check }
//   { action: 'rule', instruction }                                  -> { proposals: [{ rule, count, examples }], reply }
//   { action: 'layout' }                                             -> { fields, summary, check }
//
// It only answers: it saves nothing but the count of tokens. What it proposes is saved by the page, with the Admin's
// own session, after the Admin confirms it, and the database checks it again.
//
// Trust boundary: everything runs with the caller's JWT, and the database (Admins only) is asked before the AI is.
// The service role, the KB Home sign-in and the portal are never used here. Neither the questions nor the data are
// logged; failures are logged by class only.
//
// Gemini: GEMINI_API_KEY; model KB_PORTAL_GEMINI_MODEL (gemini-flash-latest), KB_PORTAL_REASONING_EFFORT (medium).

import { handlePreflight, json } from '../_shared/cors.ts'
import { saveAiUsage, usageCollector } from '../_shared/aiUsage.ts'
import { BillingAssistantError, geminiCaller } from '../_shared/billingAssistant.ts'
import {
  type AiOptions,
  explainLot,
  type LayoutCheck,
  type LotFacts,
  MAX_TEXT_CHARS,
  proposeLayout,
  proposeRules,
  type RulePreview,
} from '../_shared/kbPortalAi.ts'
import { userClient } from '../_shared/supabase.ts'

const ANSWER_BUDGET_MS = 100_000

Deno.serve(async (req) => {
  const startedAt = Date.now()
  const preflight = handlePreflight(req)
  if (preflight) return preflight
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)

  const apiKey = Deno.env.get('GEMINI_API_KEY')?.trim() ?? ''
  if (!apiKey) return json({ error: 'The AI is not set up (the Gemini key is missing).' }, 503)

  const body = await req.json().catch(() => null)
  const caller = userClient(req)
  const { data: { user }, error: authError } = await caller.auth.getUser()
  if (authError || !user) return json({ error: 'Sign in again.' }, 401)

  const read = async (name: string, args: Record<string, unknown> = {}) => {
    const { data, error } = await caller.rpc(name, args)
    if (!error) return data
    if (error.code === '42501') throw new BillingAssistantError('Only an active administrator can use KB Orders.', 403)
    console.error(`kb-portal-ai ${name} failed:`, error.code ?? 'unknown')
    throw new BillingAssistantError('KB Orders could not be read. Try again.', 500)
  }

  const usage = usageCollector()
  const options: AiOptions = {
    callModel: geminiCaller(apiKey, fetch, usage.sink),
    model: Deno.env.get('KB_PORTAL_GEMINI_MODEL')?.trim() || undefined,
    reasoningEffort: Deno.env.get('KB_PORTAL_REASONING_EFFORT')?.trim() || undefined,
    deadline: startedAt + ANSWER_BUDGET_MS,
  }

  try {
    if (body?.action === 'explain') {
      const question = String(body.question ?? '').trim()
      if (question.length > MAX_TEXT_CHARS) return json({ error: 'The question is too long.' }, 400)
      const facts = await read('kb_portal_lot_facts', {
        p_division: String(body.division ?? ''), p_community_id: String(body.communityId ?? ''), p_lot_key: String(body.lotKey ?? ''),
      }) as LotFacts
      if (!facts.lot && !facts.orders.length) return json({ error: 'That Lot is no longer in KB Orders.' }, 404)
      return json(await explainLot(facts, question, options))
    }

    if (body?.action === 'rule') {
      const instruction = String(body.instruction ?? '').trim()
      if (!instruction || instruction.length > MAX_TEXT_CHARS) return json({ error: 'Write the instruction, in 1,000 characters at most.' }, 400)
      const context = await read('kb_portal_rule_context')
      return json(await proposeRules(instruction, context, async (rule) => {
        const { data, error } = await caller.rpc('preview_kb_portal_rule', { p_rule: rule })
        if (!error) return { preview: data as RulePreview }
        // 22023: the rule is not valid, with the reason in words.
        if (error.code === '22023') return { error: error.message }
        console.error('kb-portal-ai preview failed:', error.code ?? 'unknown')
        throw new BillingAssistantError('The rule could not be tried. Try again.', 500)
      }, options))
    }

    if (body?.action === 'layout') {
      const page = await read('kb_portal_changed_page') as { id: number; columns: string[]; rows: string[][] } | null
      if (!page) return json({ error: 'KB Home has no changed list waiting.' }, 404)
      const proposal = await proposeLayout(
        page,
        async (fields) => await read('check_kb_portal_layout', { p_sample_id: page.id, p_fields: fields }) as LayoutCheck,
        options,
      )
      return json({ sampleId: page.id, ...proposal })
    }
    return json({ error: 'Unknown action.' }, 400)
  } catch (error) {
    if (error instanceof BillingAssistantError) {
      console.error('kb-portal-ai failed:', error.status)
      return json({ error: error.message }, error.status)
    }
    console.error('kb-portal-ai failed:', (error as Error)?.name ?? 'Error')
    return json({ error: 'The AI could not answer. Try again.' }, 500)
  } finally {
    await saveAiUsage(caller, 'kb_orders', usage.events)
  }
})
