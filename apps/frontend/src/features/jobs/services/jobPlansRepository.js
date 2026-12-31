import { databaseMessage } from '../../../services/databaseMessage.js'
import { requireSupabase } from '../../../services/api.js'
import { listAllRowsByIds } from '../../../services/pagedQuery.js'
import {
  groupJobPlans,
  toJobPlan,
  toJobPlanMutation,
  toOptionPriceRpc,
  toPlanOption,
  toPlanOptionMutation,
  toBulkChangeResult,
  toJobPricesRpc,
  toPlanPriceRpc,
} from './jobPlanRecord.js'
import { mergeBulkResults, splitBulkChanges } from '../utils/bulkChangeBatches.js'

const PLAN_COLUMNS = [
  'id',
  'job_id',
  'code',
  'name',
  'description',
  'is_active',
].join(', ')

const OPTION_COLUMNS = [
  'id',
  'plan_id',
  'code',
  'name',
  'description',
  'is_active',
].join(', ')

const PLAN_PRICE_COLUMNS = [
  'id',
  'plan_id',
  'base_price',
  'hardware_price',
  'effective_from',
  'effective_to',
].join(', ')

// The open price of an Option, read together with the Option (see listJobPlans).
const OPTION_OPEN_PRICE_EMBED = 'option_prices(price, is_not_applicable)'

// Plans per request when the Options of many Plans are read: the Options of 20 Plans are about one page
// (1000 rows), so a batch is about one request.
const OPTION_PLAN_BATCH_SIZE = 20

function throwRepositoryError(error) {
  if (!error) return

  if (error.code === '23505') {
    throw new Error(databaseMessage(error, 'A Plan with that code already exists in this Job.'), {
      cause: error,
    })
  }

  if (error.code === '42501') {
    throw new Error('You do not have permission to change Plans, Options or pricing.', {
      cause: error,
    })
  }

  if (error.code === '23503') {
    throw new Error(databaseMessage(error, 'The selected Job, Plan or Option is no longer active.'), {
      cause: error,
    })
  }

  if (error.code === '23514') {
    // The functions word their own 23514 messages for the person ("Change at most 3000 Plans and
    // Options at a time", "Option X needs a description"...). Only the database's own check-constraint
    // message, which says nothing useful, becomes the generic price one.
    if (error.message && !error.message.includes('violates check constraint')) {
      throw new Error(error.message, { cause: error })
    }

    throw new Error('Review the price and enter a valid amount.', { cause: error })
  }

  throw new Error(error.message || 'The Plans and Options request failed.', {
    cause: error,
  })
}

export async function listJobPlans(jobIds) {
  const normalizedJobIds = [...new Set(jobIds.map(Number).filter(Number.isFinite))]
  if (normalizedJobIds.length === 0) return new Map()

  const client = await requireSupabase()
  // Every list is read in full: a request returns at most 1000 rows, and the Options of all the Jobs
  // are more than that. Each is ordered by something unique so the pages do not overlap.
  const planRows = await listAllRowsByIds(normalizedJobIds, (batch) => client
    .from('plans')
    .select(PLAN_COLUMNS)
    .in('job_id', batch)
    .eq('is_active', true)
    .order('display_order', { ascending: true })
    .order('id', { ascending: true }), throwRepositoryError)

  if (!planRows.length) return new Map()

  const planIds = planRows.map(({ id }) => id)
  const [optionRows, planPriceRows] = await Promise.all([
    // Each Option comes with its open price, so the prices are not asked for again, 200 Options at a
    // time (that was one request for every 200 of the Job catalog's tens of thousands of Options).
    listAllRowsByIds(planIds, (batch) => client
      .from('plan_options')
      .select(`${OPTION_COLUMNS}, ${OPTION_OPEN_PRICE_EMBED}`)
      .in('plan_id', batch)
      .eq('is_active', true)
      .is('option_prices.effective_to', null)
      .order('id', { ascending: true }), throwRepositoryError, undefined, undefined, OPTION_PLAN_BATCH_SIZE),
    listAllRowsByIds(planIds, (batch) => client
      .from('plan_prices')
      .select(PLAN_PRICE_COLUMNS)
      .in('plan_id', batch)
      .is('effective_to', null)
      .order('effective_from', { ascending: false })
      .order('id', { ascending: true }), throwRepositoryError),
  ])

  return groupJobPlans(planRows, planPriceRows, optionRows)
}

export async function createJobPlan(jobId, plan) {
  const client = await requireSupabase()
  const mutation = toJobPlanMutation(jobId, plan)
  const { data: existing, error: existingError } = await client
    .from('plans')
    .select(PLAN_COLUMNS)
    .eq('job_id', mutation.job_id)
    .eq('code', mutation.code)
    .maybeSingle()

  throwRepositoryError(existingError)

  if (existing?.is_active) {
    throw new Error('A Plan with that code already exists in this Job.')
  }

  const query = existing
    ? client
        .from('plans')
        .update({
          code: mutation.code,
          name: mutation.name,
          description: mutation.description,
          is_active: true,
        })
        .eq('id', existing.id)
    : client.from('plans').insert(mutation)
  const { data, error } = await query.select(PLAN_COLUMNS).single()

  throwRepositoryError(error)
  if (!existing) return toJobPlan(data)

  const reloadedPlans = await listJobPlans([jobId])
  return {
    ...(reloadedPlans.get(Number(jobId))?.find((planRecord) => planRecord.id === existing.id) ?? toJobPlan(data)),
    // It was deleted and is back, with the price it had.
    restored: true,
  }
}

export async function updateJobPlan(planId, plan) {
  const client = await requireSupabase()
  const mutation = toJobPlanMutation(plan.jobId, plan)
  const { data, error } = await client
    .from('plans')
    .update({
      code: mutation.code,
      name: mutation.name,
      description: mutation.description,
    })
    .eq('id', planId)
    .select(PLAN_COLUMNS)
    .single()

  throwRepositoryError(error)
  return toJobPlan(data)
}

export async function reorderJobPlans(jobId, planIds) {
  const client = await requireSupabase()
  const { error } = await client.rpc('reorder_job_plans', {
    p_job_id: Number(jobId),
    p_plan_ids: planIds.map(Number),
  })

  throwRepositoryError(error)
}

export async function deactivateJobPlan(planId) {
  const client = await requireSupabase()
  const { error } = await client.rpc('deactivate_job_plan', {
    p_plan_id: Number(planId),
  })

  throwRepositoryError(error)
}

export async function createPlanOption(planId, option) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('plan_options')
    .insert(toPlanOptionMutation(planId, option))
    .select(OPTION_COLUMNS)
    .single()

  throwRepositoryError(error)
  return toPlanOption(data)
}

/**
 * Adds to a Plan, with its price, an Option a builder sent (migration 20270108137630). Scheduling does this too, and it
 * never changes an Option that is there. Answers its id.
 */
export async function addReviewedPlanOption(planId, { code, description, price }) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('add_reviewed_plan_option', {
    p_plan_id: Number(planId), p_code: code, p_name: description, p_price: price,
  })
  throwRepositoryError(error)
  return data
}

/** Creates several Options of a Plan at once (used when copying from another Plan). */
export async function createPlanOptions(planId, options) {
  if (options.length === 0) return []

  const client = await requireSupabase()
  const { data, error } = await client
    .from('plan_options')
    .insert(options.map((option) => toPlanOptionMutation(planId, option)))
    .select(OPTION_COLUMNS)
    .order('id', { ascending: true })

  throwRepositoryError(error)
  return (data ?? []).map((row) => toPlanOption(row))
}

/**
 * Adds, edits and deletes Plans and Options of a Job in one transaction (see
 * apply_plan_option_changes): missing Plans are created and deleted ones come back, Options a Plan
 * already has are skipped, and a Plan or Option that a Lot uses cannot be deleted. `changes` is
 * `{ new_plans, option_adds, plan_updates, option_updates, deleted_plans, deleted_options }`.
 */
export async function applyPlanOptionChanges(jobId, changes) {
  const client = await requireSupabase()
  // A big save goes in several requests (see splitBulkChanges), each one all-or-nothing. When one fails
  // the earlier ones are already saved: the error says how many, so the page can reload what is there.
  const batches = splitBulkChanges(changes)
  const results = []

  for (const [index, batch] of batches.entries()) {
    const { data, error } = await client.rpc('apply_plan_option_changes', {
      p_job_id: Number(jobId),
      p_changes: batch,
    })

    if (error) {
      try {
        throwRepositoryError(error)
      } catch (failure) {
        if (index > 0) {
          failure.message = `${failure.message} Part of the changes was already saved (${index} of ${batches.length} requests): refresh the grid to see what is there.`
          failure.savedBatches = index
        }
        throw failure
      }
    }
    results.push(toBulkChangeResult(data))
  }

  return mergeBulkResults(results)
}

export async function updatePlanOption(optionId, option) {
  const client = await requireSupabase()
  const mutation = toPlanOptionMutation(option.planId, option)
  const { data, error } = await client
    .from('plan_options')
    .update({
      code: mutation.code,
      name: mutation.name,
      description: mutation.description,
    })
    .eq('id', optionId)
    .select(OPTION_COLUMNS)
    .single()

  throwRepositoryError(error)
  return toPlanOption(data)
}

export async function deactivatePlanOption(optionId) {
  const client = await requireSupabase()
  const { error } = await client.rpc('deactivate_plan_option', {
    p_option_id: Number(optionId),
  })

  throwRepositoryError(error)
}

export async function saveJobPlanPrice(planId, basePrice, hardwarePrice) {
  const client = await requireSupabase()
  const { error } = await client.rpc(
    'set_plan_price',
    toPlanPriceRpc(planId, basePrice, hardwarePrice),
  )

  throwRepositoryError(error)
  return {
    price: Number(basePrice),
    hardwarePrice: hardwarePrice == null ? null : Number(hardwarePrice),
  }
}

/**
 * Saves many Plan and Option prices of a Job in one request and one transaction (see set_job_prices):
 * either every price is saved or none is. `changes` are the changed prices of the price sheet. The
 * server names the Plan or Option that cannot be saved, so its message is shown as it is.
 */
export async function saveJobPrices(jobId, changes) {
  const client = await requireSupabase()
  const { error } = await client.rpc('set_job_prices', toJobPricesRpc(jobId, changes))

  if (error && (error.code === '23514' || error.code === '23503') && error.message) {
    throw new Error(error.message, { cause: error })
  }
  throwRepositoryError(error)
}

/** Sets an Option price, or NA (`notApplicable`): then it is $0 and adds and subtracts nothing. */
export async function savePlanOptionPrice(optionId, price, notApplicable = false) {
  const client = await requireSupabase()
  const { error } = await client.rpc(
    'set_option_price',
    toOptionPriceRpc(optionId, price, notApplicable),
  )

  throwRepositoryError(error)
  return {
    price: notApplicable ? 0 : Number(price),
    priceNotApplicable: Boolean(notApplicable),
  }
}
