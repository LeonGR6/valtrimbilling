// Purchasing Control (PO Check), stage 1: preview.
//
// POST, no body. Reads the Purchasing Log spreadsheet (read-only), matches it with the DM and HW events from
// today on, and saves the result in valtrim.purchasing_runs: matched POs, the Calendar purchasing lines each
// event would show, the exceptions the reports would list, and the matches waiting for review.
// Answer: { runId, status, counts } or { error }.
//
// Stage 1 writes nothing to Google Calendar, sends no email and never changes the spreadsheet. If the
// spreadsheet cannot be read or does not look as expected, the run is saved as FAILED and nothing is calculated.
//
// Trust boundary: everything runs with the caller's own JWT; the database decides who may run it (Admins).

import { handlePreflight, json } from '../_shared/cors.ts'
import { userClient } from '../_shared/supabase.ts'
import { googleEventSummary, type GoogleCalendarSchedule } from '../_shared/googleCalendarSync.ts'
import { backOrdersByPo, parseBackOrderRows, parsePurchasingRows, PurchasingLogError } from '../_shared/purchasingLog.ts'
import { runPurchasingCheck, type PurchasingAlias, type PurchasingEvent } from '../_shared/purchasingCheck.ts'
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

Deno.serve(async (req) => {
  const preflight = handlePreflight(req)
  if (preflight) return preflight
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)

  const caller = userClient(req)
  const { data: { user }, error: authError } = await caller.auth.getUser()
  if (authError || !user) return json({ error: 'Sign in again.' }, 401)

  const { data: snapshot, error: beginError } = await caller.rpc('begin_purchasing_run', { p_trigger: 'MANUAL' })
  if (beginError) {
    if (beginError.code === '42501') return json({ error: 'You do not have permission to run the PO Check.' }, 403)
    if (beginError.code === '55P03') return json({ error: 'A PO Check is already running. Try again in a minute.' }, 409)
    console.error('purchasing-check begin failed:', beginError.code ?? 'unknown')
    return json({ error: 'The PO Check could not start. Try again.' }, 500)
  }
  const { runId, today, events, aliases } = snapshot as Snapshot

  const finish = (fields: Record<string, unknown>) =>
    caller.rpc('finish_purchasing_run', { p_run_id: runId, ...fields })

  let sheet
  try {
    sheet = await readPurchasingSheet(purchasingSheetConfig((name) => Deno.env.get(name)))
  } catch (error) {
    const known = error instanceof PurchasingSourceError || error instanceof PurchasingLogError
    const message = known ? error.message : 'The Purchasing Log could not be read.'
    if (!known) console.error('purchasing-check read failed:', error instanceof Error ? error.name : 'unknown')
    await finish({ p_status: 'FAILED', p_error: message })
    return json({ runId, status: 'FAILED', error: message }, 502)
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
    const result = runPurchasingCheck({ today, events: purchasingEvents, records, aliases })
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
      return json({ runId, status: 'FAILED', error: 'The result could not be saved. Try again.' }, 500)
    }
    return json({ runId, status: 'SUCCESS', counts: result.counts })
  } catch (error) {
    console.error('purchasing-check failed:', error instanceof Error ? error.name : 'unknown')
    await finish({ p_status: 'FAILED', p_error: 'The PO Check failed while calculating. Nothing was changed.' })
    return json({ runId, status: 'FAILED', error: 'The PO Check failed while calculating. Nothing was changed.' }, 500)
  }
})
