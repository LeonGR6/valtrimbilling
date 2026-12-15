import { requireSupabase } from '../../../services/api.js'
import { functionErrorMessage } from '../../../services/functionErrors.js'

// The PO Check is run by the purchasing-check Edge Function and saved in valtrim.purchasing_runs; corrections
// live in valtrim.purchasing_aliases (migration 20270107120600). Admins only: the database decides.

const RUN_LIST_COLUMNS = 'id, run_date, status, trigger, source, started_at, finished_at, spreadsheet_title, ' +
  'purchasing_rows, back_order_rows, counts, error, started_by_user:app_users!purchasing_runs_started_by_fkey(name)'

/** The latest runs without their result, newest first. */
export async function listPurchasingRuns(limit = 30) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('purchasing_runs')
    .select(RUN_LIST_COLUMNS)
    .order('started_at', { ascending: false })
    .limit(limit)
  if (error) throw new Error(error.message || 'The PO Check runs could not be loaded.')
  return data ?? []
}

/** The full result of one run. */
export async function getPurchasingRunResult(runId) {
  const client = await requireSupabase()
  const { data, error } = await client.from('purchasing_runs').select('id, result').eq('id', runId).maybeSingle()
  if (error) throw new Error(error.message || 'The PO Check result could not be loaded.')
  return data?.result ?? null
}

/** Runs the PO Check now (preview only: nothing is written to Google or sent). */
export async function runPurchasingCheck() {
  const client = await requireSupabase()
  const { data, error } = await client.functions.invoke('purchasing-check', { body: {} })
  if (error || data?.error) {
    throw new Error(await functionErrorMessage(error, data, 'The PO Check could not run. Try again.'))
  }
  return data
}

export async function listPurchasingAliases() {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('purchasing_aliases')
    .select('id, alias_type, job_id, phase_id, sheet_value, note, created_at, job:jobs(code, community), phase:phases(code, building)')
    .eq('is_active', true)
    .order('created_at', { ascending: false })
  if (error) throw new Error(error.message || 'The corrections could not be loaded.')
  return data ?? []
}

export async function approvePurchasingAlias({ aliasType, jobId, phaseId, sheetValue, note }) {
  const client = await requireSupabase()
  const { error } = await client.rpc('approve_purchasing_alias', {
    p_alias_type: aliasType,
    p_job_id: Number(jobId),
    p_phase_id: phaseId ? Number(phaseId) : null,
    p_sheet_value: sheetValue,
    p_note: note ?? null,
  })
  if (error) throw new Error(error.message || 'The correction could not be saved.')
}

export async function removePurchasingAlias(aliasId) {
  const client = await requireSupabase()
  const { error } = await client.rpc('deactivate_purchasing_alias', { p_alias_id: aliasId })
  if (error) throw new Error(error.message || 'The correction could not be removed.')
}
