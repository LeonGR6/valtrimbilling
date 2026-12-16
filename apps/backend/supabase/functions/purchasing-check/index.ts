// Purchasing Control (PO Check).
//
// POST. Reads the Purchasing Log spreadsheet (read-only), matches it with the DM and HW events from today on,
// and saves the result in valtrim.purchasing_runs: matched POs, the Calendar purchasing lines each event would
// show, the exceptions the reports would list, and the matches waiting for review. Saving a successful run
// also saves the lines of each event of the window (valtrim.purchasing_event_lines).
//
//   signed-in Admin, no body        a run now ("Run PO check"). Answer: { runId, status, counts } or { error }.
//   x-cron-secret header            the schedule (20270107120900), body { scheduled: 'RUN' | 'MAINTENANCE' }.
//                                   Answers at once and works in the background. RUN: a scheduled run, then
//                                   the purchasing reports while report emails are on. MAINTENANCE: the
//                                   Calendar Note Maintenance Exceptions report of today's scheduled run.
//
// It never writes to Google Calendar itself: it only READS the ValtrimBilling events there, to compare the
// app's lines with what each event shows today. The Google sync writes the lines, and only once
// purchasing_settings.calendar_writes_enabled is on (the cut-over). It never changes the spreadsheet. If the
// spreadsheet cannot be read or does not look as expected, the run is saved as FAILED and nothing is
// calculated (the schedule tries again). If Google cannot be read, the run is saved without the comparison.
//
// Trust boundary: verify_jwt is off so the database can call it; nothing runs before one of the two checks
// above passes. A run now uses the caller's own JWT (the database decides: Admins). The schedule uses the
// service role, only after the cron secret matched.

import { handlePreflight, json } from '../_shared/cors.ts'
import { cronSecretMatches } from '../_shared/cronSecret.ts'
import { companyMailbox, sendFromCompanyMailbox } from '../_shared/companyMailbox.ts'
import { serviceClient, userClient } from '../_shared/supabase.ts'
import {
  googleEventSummary,
  googlePurchasingLines,
  listManagedGoogleEvents,
  refreshGoogleAccessToken,
  type GoogleCalendarSchedule,
} from '../_shared/googleCalendarSync.ts'
import { withGoogleComparison, withoutGoogleComparison } from '../_shared/purchasingCalendar.ts'
import { backOrdersByPo, parseBackOrderRows, parsePurchasingRows, PurchasingLogError } from '../_shared/purchasingLog.ts'
import {
  runPurchasingCheck,
  type EventResult,
  type PurchasingAlias,
  type PurchasingCheckResult,
  type PurchasingEvent,
} from '../_shared/purchasingCheck.ts'
import { maintenanceRows, type SyncProblem } from '../_shared/purchasingMaintenance.ts'
import { REPORT_KEYS, type ReportKey } from '../_shared/purchasingReportEmail.ts'
import { sendReportEmail } from '../_shared/purchasingReportSend.ts'
import { purchasingSheetConfig, PurchasingSourceError, readPurchasingSheet } from '../_shared/purchasingSheets.ts'

interface SnapshotEvent {
  scheduleId: string
  jobId: string
  phaseId: string
  stageType: 'DM' | 'HW'
  variant: GoogleCalendarSchedule['variant']
  scheduledDate: string
  confirmed: boolean
  builderName: string
  jobCode: string
  community: string
  phaseCode: string
  building: string
  lotNumbers: string[]
}

interface Snapshot {
  runId: string
  today: string
  events: SnapshotEvent[]
  aliases: PurchasingAlias[]
}

function eventTitle(event: SnapshotEvent) {
  return googleEventSummary({
    stageType: event.stageType,
    variant: event.variant,
    confirmed: event.confirmed,
    community: event.community,
    phaseCode: event.phaseCode,
    building: event.building,
    lotNumbers: event.lotNumbers,
  } as GoogleCalendarSchedule)
}

interface GoogleSource {
  calendarId: string
  refreshToken: string
  writesEnabled: boolean
}

type GoogleRead =
  | { status: 'READ'; linesBySchedule: Map<string, string[]>; writesEnabled: boolean }
  | { status: 'NOT_CONNECTED' | 'UNAVAILABLE'; writesEnabled: boolean; error?: string }

// The purchasing lines each ValtrimBilling event shows in Google today. Read only.
async function readGoogleSections(): Promise<GoogleRead> {
  const { data, error } = await serviceClient().rpc('purchasing_google_source')
  if (error) {
    console.error('purchasing-check Google source failed:', error.code ?? 'unknown')
    return { status: 'UNAVAILABLE', writesEnabled: false, error: 'The Google calendar could not be found.' }
  }
  const source = data as GoogleSource | null
  if (!source?.calendarId || !source.refreshToken) {
    return { status: 'NOT_CONNECTED', writesEnabled: Boolean(source?.writesEnabled) }
  }
  const clientId = Deno.env.get('GOOGLE_CALENDAR_CLIENT_ID')?.trim()
  const clientSecret = Deno.env.get('GOOGLE_CALENDAR_CLIENT_SECRET')?.trim()
  if (!clientId || !clientSecret) {
    return { status: 'UNAVAILABLE', writesEnabled: source.writesEnabled, error: 'Google Calendar is not set up for this function.' }
  }
  try {
    const accessToken = await refreshGoogleAccessToken(clientId, clientSecret, source.refreshToken)
    const events = await listManagedGoogleEvents(accessToken, source.calendarId)
    const linesBySchedule = new Map<string, string[]>()
    for (const event of events) {
      linesBySchedule.set(event.scheduleId, googlePurchasingLines(event.resource.description) ?? [])
    }
    return { status: 'READ', linesBySchedule, writesEnabled: source.writesEnabled }
  } catch (error) {
    console.error('purchasing-check Google read failed:', error instanceof Error ? error.name : 'unknown')
    return { status: 'UNAVAILABLE', writesEnabled: source.writesEnabled, error: 'Google Calendar could not be read. Try again later.' }
  }
}

type Client = ReturnType<typeof serviceClient>

interface RunAnswer {
  runId?: string
  status: 'SUCCESS' | 'FAILED'
  counts?: Record<string, number>
  error?: string
  httpStatus: number
}

// One PO Check run with the given client: the caller's (a run now) or the service role (the schedule).
async function runCheck(client: Client, trigger: 'MANUAL' | 'SCHEDULED'): Promise<RunAnswer> {
  const { data: snapshot, error: beginError } = await client.rpc('begin_purchasing_run', { p_trigger: trigger })
  if (beginError) {
    if (beginError.code === '42501') return { status: 'FAILED', error: 'You do not have permission to run the PO Check.', httpStatus: 403 }
    if (beginError.code === '55P03') return { status: 'FAILED', error: 'A PO Check is already running. Try again in a minute.', httpStatus: 409 }
    console.error('purchasing-check begin failed:', beginError.code ?? 'unknown')
    return { status: 'FAILED', error: 'The PO Check could not start. Try again.', httpStatus: 500 }
  }
  const { runId, today, events, aliases } = snapshot as Snapshot

  const finish = (fields: Record<string, unknown>) =>
    client.rpc('finish_purchasing_run', { p_run_id: runId, ...fields })

  let sheet
  try {
    sheet = await readPurchasingSheet(purchasingSheetConfig((name) => Deno.env.get(name)))
  } catch (error) {
    const known = error instanceof PurchasingSourceError || error instanceof PurchasingLogError
    const message = known ? error.message : 'The Purchasing Log could not be read.'
    if (!known) console.error('purchasing-check read failed:', error instanceof Error ? error.name : 'unknown')
    await finish({ p_status: 'FAILED', p_error: message })
    return { runId, status: 'FAILED', error: message, httpStatus: 502 }
  }

  try {
    const backOrders = parseBackOrderRows(sheet.backOrderRows.map((row) => row.slice(0, 11)))
    const records = parsePurchasingRows(sheet.mainRows.map((row) => row.slice(0, 16)), backOrdersByPo(backOrders))
    const purchasingEvents: PurchasingEvent[] = events.map((event) => ({
      scheduleId: event.scheduleId,
      jobId: event.jobId,
      phaseId: event.phaseId,
      stageType: event.stageType,
      variant: event.variant,
      scheduledDate: event.scheduledDate,
      title: eventTitle(event),
      builderName: event.builderName,
      jobCode: event.jobCode,
      community: event.community,
      phaseCode: event.phaseCode,
      building: event.building,
      lotNumbers: event.lotNumbers,
    }))
    const checked = runPurchasingCheck({ today, events: purchasingEvents, records, aliases })
    const google = await readGoogleSections()
    const result = google.status === 'READ'
      ? withGoogleComparison(checked, google.linesBySchedule, google.writesEnabled)
      : withoutGoogleComparison(checked, google.status, google.writesEnabled, google.error)
    const { error: finishError } = await finish({
      p_status: 'SUCCESS',
      p_source: sheet.source,
      p_spreadsheet_title: sheet.title,
      p_purchasing_rows: records.length,
      p_back_order_rows: backOrders.length,
      p_counts: result.counts,
      p_result: result,
    })
    if (finishError) {
      console.error('purchasing-check save failed:', finishError.code ?? 'unknown')
      return { runId, status: 'FAILED', error: 'The result could not be saved. Try again.', httpStatus: 500 }
    }
    return { runId, status: 'SUCCESS', counts: result.counts, httpStatus: 200 }
  } catch (error) {
    console.error('purchasing-check failed:', error instanceof Error ? error.name : 'unknown')
    const message = 'The PO Check failed while calculating. Nothing was changed.'
    await finish({ p_status: 'FAILED', p_error: message })
    return { runId, status: 'FAILED', error: message, httpStatus: 500 }
  }
}

interface Settings {
  calendar_writes_enabled: boolean
  report_emails_enabled: boolean
  report_recipients: string[]
}

async function readSettings(client: Client) {
  const { data, error } = await client
    .from('purchasing_settings')
    .select('calendar_writes_enabled, report_emails_enabled, report_recipients')
    .maybeSingle()
  if (error || !data) throw new Error('The PO Check settings could not be read.')
  return data as Settings
}

// Sends one report of a scheduled run; the database keeps it to once a day.
async function sendScheduledReport(
  client: Client,
  run: { id: string; run_date: string; result: PurchasingCheckResult },
  key: ReportKey,
  recipients: string[],
) {
  const mailbox = companyMailbox('PURCHASING_REPORT_MAILBOX')
  const outcome = await sendReportEmail(
    { runId: run.id, day: run.run_date, result: run.result, key, kind: 'REPORT', reportRecipients: recipients },
    { client, send: (email) => sendFromCompanyMailbox({ mailbox, ...email }) },
  )
  if (outcome.status === 'FAILED' || outcome.status === 'UNCERTAIN') {
    console.error(`purchasing-check report ${key} ${outcome.status}`)
  }
}

async function readRun(client: Client, runId: string) {
  const { data, error } = await client
    .from('purchasing_runs')
    .select('id, run_date, result')
    .eq('id', runId)
    .maybeSingle()
  if (error || !data?.result) throw new Error('The PO Check run could not be read.')
  return data as { id: string; run_date: string; result: PurchasingCheckResult }
}

// The schedule's RUN: a run, then the six reports while report emails are on.
async function scheduledRun() {
  const admin = serviceClient()
  const answer = await runCheck(admin, 'SCHEDULED')
  if (answer.status !== 'SUCCESS' || !answer.runId) {
    console.error('purchasing-check scheduled run failed:', answer.error ?? 'unknown')
    return
  }
  const settings = await readSettings(admin)
  if (!settings.report_emails_enabled) return
  const run = await readRun(admin, answer.runId)
  for (const key of REPORT_KEYS) {
    if (key === 'calendarMaintenance') continue
    try {
      await sendScheduledReport(admin, run, key, settings.report_recipients)
    } catch (error) {
      console.error(`purchasing-check report ${key} failed:`, error instanceof Error ? error.name : 'unknown')
    }
  }
}

// The schedule's MAINTENANCE: today's scheduled run, the events the app writes, and the Google updates that
// failed since that run finished.
async function scheduledMaintenance() {
  const admin = serviceClient()
  const settings = await readSettings(admin)
  if (!settings.calendar_writes_enabled || !settings.report_emails_enabled) return

  const { data: latest, error } = await admin
    .from('purchasing_runs')
    .select('id, finished_at')
    .eq('trigger', 'SCHEDULED')
    .eq('status', 'SUCCESS')
    .order('finished_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error || !latest) return
  const run = await readRun(admin, latest.id)
  const windowEvents = (run.result.events ?? []).filter((event: EventResult) => event.inWindow)
  const ids = windowEvents.map((event) => Number(event.scheduleId))

  const [{ data: lines }, { data: links }] = await Promise.all([
    admin.from('purchasing_event_lines').select('schedule_id').eq('needs_review', false).in('schedule_id', ids),
    admin
      .from('google_calendar_event_links')
      .select('schedule_id, last_error, last_attempted_at')
      .eq('status', 'ERROR')
      .in('schedule_id', ids),
  ])
  const written = new Set((lines ?? []).map((row) => String(row.schedule_id)))
  const problems = new Map<string, SyncProblem>(
    (links ?? []).map((row) => [String(row.schedule_id), { error: row.last_error, attemptedAt: row.last_attempted_at }]),
  )
  const rows = maintenanceRows(windowEvents, written, problems)
  const withMaintenance = {
    ...run,
    result: { ...run.result, exceptions: { ...run.result.exceptions, calendarMaintenance: rows } },
  } as typeof run
  await sendScheduledReport(admin, withMaintenance, 'calendarMaintenance', settings.report_recipients)
}

declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void } | undefined

Deno.serve(async (req) => {
  const preflight = handlePreflight(req)
  if (preflight) return preflight
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)

  if (await cronSecretMatches(Deno.env.get('PURCHASING_CHECK_CRON_SECRET'), req.headers.get('x-cron-secret'))) {
    const body = await req.json().catch(() => null) as { scheduled?: unknown } | null
    const task = body?.scheduled === 'MAINTENANCE' ? scheduledMaintenance : body?.scheduled === 'RUN' ? scheduledRun : null
    if (!task) return json({ error: 'Say what the schedule asks for.' }, 400)
    const work = task().catch((error) => {
      console.error('purchasing-check schedule failed:', error instanceof Error ? error.message : 'unknown')
    })
    if (typeof EdgeRuntime === 'undefined') await work
    else EdgeRuntime.waitUntil(work)
    return json({ accepted: true }, 202)
  }

  const caller = userClient(req)
  const { data: { user }, error: authError } = await caller.auth.getUser()
  if (authError || !user) return json({ error: 'Sign in again.' }, 401)

  const answer = await runCheck(caller as unknown as Client, 'MANUAL')
  const { httpStatus, ...payload } = answer
  return json(payload, httpStatus)
})
