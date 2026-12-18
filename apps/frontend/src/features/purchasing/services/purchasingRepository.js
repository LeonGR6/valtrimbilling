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

// Stage 3: the purchasing reports by email (migration 20270107120800, function purchasing-report-email).

/** The PO Check switches and the report recipients. */
export async function getPurchasingSettings() {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('purchasing_settings')
    .select('scheduled_runs_enabled, scheduled_run_time, calendar_writes_enabled, report_emails_enabled, report_recipients')
    .maybeSingle()
  if (error) throw new Error(error.message || 'The PO Check settings could not be loaded.')
  return data
}

/** Saves the report recipients; resolves to the list as saved. */
export async function setReportRecipients(recipients) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('set_purchasing_report_recipients', { p_recipients: recipients })
  if (error) throw new Error(error.message || 'The recipients could not be saved.')
  return data ?? []
}

/** The latest report emails and test copies, newest first. */
export async function listReportEmails(limit = 40) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('purchasing_report_emails')
    .select('id, run_id, report_key, report_date, kind, recipients, subject, row_count, status, attempts, error, created_at, finished_at, requested_by_user:app_users!purchasing_report_emails_requested_by_fkey(name)')
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw new Error(error.message || 'The report emails could not be loaded.')
  return data ?? []
}

async function reportEmailAction(body, fallback) {
  const client = await requireSupabase()
  const { data, error } = await client.functions.invoke('purchasing-report-email', { body })
  if (error || data?.error) throw new Error(await functionErrorMessage(error, data, fallback))
  return data
}

/** The report as it would be emailed: { subject, html, rowCount, recipients, emailsEnabled }. */
export function previewReportEmail(runId, report) {
  return reportEmailAction({ action: 'preview', runId, report }, 'The email preview could not be made.')
}

/** A test copy to the signed-in Admin alone. */
export function sendReportTest(runId, report) {
  return reportEmailAction({ action: 'test', runId, report }, 'The test copy could not be sent.')
}

/** The report to the recipients (only while report emails are on); `again` sends it twice the same day. */
export function sendReport(runId, report, { again = false } = {}) {
  return reportEmailAction({ action: 'send', runId, report, again }, 'The report could not be sent.')
}

// Stage 4: the PO Check automation (migration 20270107120900).

/** Turns one switch on or off: scheduled_runs_enabled, calendar_writes_enabled or report_emails_enabled. */
export async function setPurchasingSwitch(name, enabled) {
  const client = await requireSupabase()
  const { error } = await client.rpc('set_purchasing_switch', { p_switch: name, p_enabled: enabled })
  if (error) throw new Error(error.message || 'The switch could not be changed.')
}

/** The time of the scheduled run, "08:00" (California time). */
export async function setPurchasingRunTime(time) {
  const client = await requireSupabase()
  const { error } = await client.rpc('set_purchasing_run_time', { p_time: time })
  if (error) throw new Error(error.message || 'The time could not be saved.')
}

/** Who changed a switch or the time, newest first. */
export async function listPurchasingSettingChanges(limit = 30) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('purchasing_setting_changes')
    .select('id, setting, old_value, new_value, changed_at, changed_by_user:app_users!purchasing_setting_changes_changed_by_fkey(name)')
    .order('changed_at', { ascending: false })
    .limit(limit)
  if (error) throw new Error(error.message || 'The changes could not be loaded.')
  return data ?? []
}
