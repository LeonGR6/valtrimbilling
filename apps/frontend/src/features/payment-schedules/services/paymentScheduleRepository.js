import { requireSupabase } from '../../../services/api.js'
import { toPaymentScheduleTemplate } from './paymentScheduleRecord.js'
import { functionErrorMessage, functionErrorPayload } from '../../../services/functionErrors.js'

const ANALYZE_FUNCTION = 'payment-schedule-analyze'

const TEMPLATE_COLUMNS = [
  'id',
  'job_document_id',
  'job_id',
  'layout',
  'detection_method',
  'page_count',
  'page_sizes',
  'detected_cells',
  'analysis',
  'mapping',
  'status',
  'error',
  'confirmed_by',
  'confirmed_at',
  'analyzed_at',
  'created_at',
  'updated_at',
].join(', ')

function toConfirmError(error) {
  if (error.code === '42501') {
    return new Error('You do not have permission to confirm Payment Schedules.', {
      cause: error,
    })
  }
  if (error.code === 'P0002') {
    return new Error('This Payment Schedule is no longer available.', { cause: error })
  }
  if (error.code === '55000') {
    return new Error(
      'This Payment Schedule cannot be confirmed in its current state. Reopen it.',
      { cause: error },
    )
  }
  // Validation messages from the database are written for the reviewer.
  return new Error(error.message || 'The Payment Schedule could not be confirmed.', {
    cause: error,
  })
}

export async function listPaymentScheduleTemplates(documentIds) {
  if (documentIds.length === 0) return {}

  const client = await requireSupabase()
  const { data, error } = await client
    .from('payment_schedule_templates')
    .select(TEMPLATE_COLUMNS)
    .in('job_document_id', documentIds)

  if (error) {
    throw new Error(error.message || 'Payment Schedules could not be loaded.', {
      cause: error,
    })
  }

  return Object.fromEntries(
    (data ?? []).map((row) => {
      const template = toPaymentScheduleTemplate(row)
      return [template.documentId, template]
    }),
  )
}

/**
 * Analyzes a Payment Schedule document. `useAi` is the person's request to read a layout no
 * parser knows with AI. A failure carries `reason` ('unrecognized_layout' when no parser knows
 * the layout) and `aiAvailable`, so the screen can offer to read it with AI.
 */
export async function analyzePaymentSchedule(documentId, { force = false, useAi = false } = {}) {
  const client = await requireSupabase()
  const { data, error } = await client.functions.invoke(ANALYZE_FUNCTION, {
    body: { job_document_id: documentId, force, ...(useAi ? { use_ai: true } : {}) },
  })

  if (error || data?.error) {
    const failure = new Error(
      await functionErrorMessage(error, data, 'The Payment Schedule analysis failed.'),
      { cause: error },
    )
    const payload = await functionErrorPayload(error, data)
    failure.reason = payload?.reason ?? null
    failure.aiAvailable = payload?.ai_available === true
    throw failure
  }
  return toPaymentScheduleTemplate(data.template)
}

/**
 * Remembers the layout of a confirmed schedule read with AI, for the Job's builder, so its
 * next schedules are read without AI. Returns { id, builder }.
 */
export async function rememberPaymentScheduleLayout(documentId) {
  const client = await requireSupabase()
  const { data, error } = await client.functions.invoke(ANALYZE_FUNCTION, {
    body: { job_document_id: documentId, learn_recipe: true },
  })
  if (error || data?.error) {
    throw new Error(
      await functionErrorMessage(error, data, 'This layout could not be remembered.'),
      { cause: error },
    )
  }
  return data.recipe
}

/** Forgets a remembered layout: the builder's next schedules of that layout need the AI again. */
export async function forgetPaymentScheduleLayout(recipeId) {
  const client = await requireSupabase()
  const { error } = await client.rpc('forget_payment_schedule_recipe', { p_recipe_id: recipeId })
  if (error) {
    if (error.code === 'P0002') return
    throw new Error(
      error.code === '42501'
        ? 'You do not have permission to forget remembered layouts.'
        : error.message || 'The remembered layout could not be forgotten.',
      { cause: error },
    )
  }
}

export async function confirmPaymentSchedule({ templateId, mapping }) {
  const client = await requireSupabase()
  const { error } = await client.rpc('confirm_payment_schedule_template', {
    p_template_id: templateId,
    p_mapping: mapping,
  })

  if (error) throw toConfirmError(error)
}

/** The Phases of a Job, for choosing which one a printed Phase stands for. */
export async function listJobPhases(jobId) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('phases')
    .select('id, code, building, is_active')
    .eq('job_id', Number(jobId))
    .order('code', { ascending: true })

  if (error) throw new Error(error.message || 'The Job Phases could not be loaded.', { cause: error })
  return (data ?? []).map((row) => ({
    id: row.id,
    code: row.code,
    building: row.building,
    isActive: row.is_active,
  }))
}

/**
 * The Lots of a Job with the code of their Phase, their Plan and its price: what tells a schedule's Lots apart.
 * `price` is null when it is not known.
 */
export async function listJobLots(jobId) {
  const client = await requireSupabase()
  const [lots, phases, plans] = await Promise.all([
    client
      .from('lots')
      .select('lot_number, phase_id, plan_id, plan_price_id, is_utility_building')
      .eq('job_id', Number(jobId)),
    client
      .from('phases')
      .select('id, code')
      .eq('job_id', Number(jobId))
      .eq('is_active', true),
    client.from('plans').select('id, code').eq('job_id', Number(jobId)),
  ])

  const failure = lots.error ?? phases.error
  if (failure) throw new Error(failure.message || 'The Job Lots could not be loaded.', { cause: failure })

  // The Plans and prices only support a suggestion: without them the Lots are still known.
  const planById = new Map((plans.data ?? []).map((row) => [row.id, row.code]))
  const { data: prices } = planById.size === 0 ? { data: [] } : await client
    .from('plan_prices')
    .select('id, plan_id, base_price, effective_to')
    .in('plan_id', [...planById.keys()])
  const priceById = new Map((prices ?? []).map((row) => [row.id, Number(row.base_price)]))
  // A Lot without a price of its own takes the current price of its Plan.
  const currentByPlan = new Map(
    (prices ?? []).filter((row) => row.effective_to === null).map((row) => [row.plan_id, Number(row.base_price)]),
  )

  const codeById = new Map((phases.data ?? []).map((row) => [row.id, row.code]))
  return (lots.data ?? [])
    // A utility building has no Lot number of its own.
    .filter((row) => !row.is_utility_building && row.lot_number && codeById.has(row.phase_id))
    .map((row) => ({
      lot: row.lot_number,
      phase: codeById.get(row.phase_id),
      plan: planById.get(row.plan_id) ?? null,
      price: priceById.get(row.plan_price_id) ?? currentByPlan.get(row.plan_id) ?? null,
    }))
}
