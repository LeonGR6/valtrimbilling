import { handlePreflight, json } from '../_shared/cors.ts'
import { cronSecretMatches } from '../_shared/cronSecret.ts'
import {
  refreshGoogleAccessToken,
  requiresGoogleReconnect,
  synchronizeGoogleCalendar,
  type GoogleCalendarSyncOutcome,
  type GoogleCalendarSyncSnapshot,
} from '../_shared/googleCalendarSync.ts'
import { syncRequestResult, type SyncRun } from '../_shared/googleCalendarSyncRequests.ts'
import { serviceClient, userClient } from '../_shared/supabase.ts'

// Copies the Production calendar to Google Calendar, one way.
//
//   x-cron-secret header       the database, after a calendar change (or to try
//                              a pending one again): every connected calendar.
//                              Answers at once and works in the background.
//   signed-in administrator    their own connection ("Sync now")
//
// verify_jwt is off so the database can call it: nothing runs before one of
// those two checks passes. Both share the lease of begin_google_calendar_sync,
// so two runs never write to the same connection at once.

declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void } | undefined

function requiredEnv(name: string) {
  const value = Deno.env.get(name)?.trim()
  if (!value) throw new Error(`Missing Edge Function secret: ${name}.`)
  return value
}

function isSnapshot(value: unknown): value is GoogleCalendarSyncSnapshot {
  if (!value || typeof value !== 'object') return false
  const snapshot = value as Record<string, unknown>
  return typeof snapshot.calendarId === 'string'
    && typeof snapshot.refreshToken === 'string'
    && Array.isArray(snapshot.schedules)
    && Array.isArray(snapshot.links)
}

// Edge Functions are cut off by the platform (504) after 150 s on some plans,
// and a cut-off run never releases its lease. New Google writes therefore stop
// at this budget, the progress is saved, and the caller asks again for the
// rest (`remaining`). The real work is resumable: events already in Google are
// matched by schedule id and cost no write.
const SYNC_TIME_BUDGET_MS = 90_000

// A change saved just before "Sync now" is usually being sent already. That
// takes a few seconds, so the button waits for it instead of failing.
const BUSY_WAIT_MS = 20_000
const BUSY_RETRY_MS = 2_000

function emptyFailure(message: string): GoogleCalendarSyncOutcome {
  return {
    created: 0,
    updated: 0,
    unchanged: 0,
    deleted: 0,
    failed: 1,
    remaining: 0,
    lastError: message.slice(0, 1000),
    results: [],
  }
}

async function finishSync(
  admin: ReturnType<typeof serviceClient>,
  userId: string,
  outcome: GoogleCalendarSyncOutcome,
  connectionError: boolean,
) {
  const { data, error } = await admin.rpc('finish_google_calendar_sync', {
    p_user_id: userId,
    p_results: outcome.results,
    p_created_count: outcome.created,
    p_updated_count: outcome.updated,
    p_unchanged_count: outcome.unchanged,
    p_deleted_count: outcome.deleted,
    p_failed_count: outcome.failed,
    p_last_error: outcome.lastError,
    p_connection_error: connectionError,
  })
  if (error) throw error
  return data as string
}

async function syncConnection(
  admin: ReturnType<typeof serviceClient>,
  userId: string,
  deadline: number,
): Promise<SyncRun> {
  let leaseAcquired = false

  try {
    const { data: rawSnapshot, error: snapshotError } = await admin.rpc(
      'begin_google_calendar_sync',
      { p_user_id: userId },
    )

    if (snapshotError?.code === '55P03') return { status: 'BUSY' }
    if (snapshotError?.code === 'P0002') return { status: 'NOT_CONNECTED' }
    if (snapshotError?.code === '42501') return { status: 'NOT_ALLOWED' }
    if (snapshotError) throw snapshotError
    leaseAcquired = true

    if (!isSnapshot(rawSnapshot)) {
      throw new Error('The Google Calendar synchronization snapshot is invalid.')
    }

    const accessToken = await refreshGoogleAccessToken(
      requiredEnv('GOOGLE_CALENDAR_CLIENT_ID'),
      requiredEnv('GOOGLE_CALENDAR_CLIENT_SECRET'),
      rawSnapshot.refreshToken,
    )
    const outcome = await synchronizeGoogleCalendar(
      rawSnapshot,
      accessToken,
      fetch,
      { deadline },
    )
    const syncedAt = await finishSync(admin, userId, outcome, false)
    leaseAcquired = false

    return { status: 'DONE', outcome, syncedAt }
  } catch (error) {
    const reconnect = requiresGoogleReconnect(error)
    const internalMessage = error instanceof Error
      ? error.message
      : 'Unknown Google Calendar synchronization error.'

    if (leaseAcquired) {
      try {
        await finishSync(
          admin,
          userId,
          emptyFailure(reconnect
            ? 'Google Calendar authorization is no longer valid. Reconnect Google Calendar.'
            : internalMessage),
          reconnect,
        )
      } catch (finishError) {
        console.error('Recording Google Calendar sync failure failed:', finishError)
      }
    }

    console.error('Google Calendar synchronization failed:', error)
    return { status: 'FAILED', reconnect }
  }
}

function outcomeCounts(outcome: GoogleCalendarSyncOutcome) {
  return {
    created: outcome.created,
    updated: outcome.updated,
    unchanged: outcome.unchanged,
    deleted: outcome.deleted,
    failed: outcome.failed,
    remaining: outcome.remaining,
  }
}

async function syncConnectionWhenFree(
  admin: ReturnType<typeof serviceClient>,
  userId: string,
  deadline: number,
) {
  const giveUpAt = Date.now() + BUSY_WAIT_MS
  let run = await syncConnection(admin, userId, deadline)
  while (run.status === 'BUSY' && Date.now() < giveUpAt) {
    await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS))
    run = await syncConnection(admin, userId, deadline)
  }
  return run
}

// Sends what the database has written down as pending. The requests are read
// before the calendar, so every change they stand for is in what is sent; one
// saved later has its own request, and settling calls this function again.
async function syncPendingRequests(deadline: number) {
  const admin = serviceClient()
  const { data: pending, error: pendingError } = await admin.rpc(
    'pending_google_calendar_sync_requests',
  )
  if (pendingError) throw pendingError

  const requestIds = (pending ?? []) as number[]
  if (requestIds.length === 0) return

  // The connection that has waited longest goes first, so one big calendar
  // never keeps the others from their turn. A connection in error is left
  // alone until an administrator reconnects it.
  const { data: connections, error } = await admin
    .from('google_calendar_connections')
    .select('user_id')
    .eq('status', 'CONNECTED')
    .order('last_sync_at', { ascending: true, nullsFirst: true })
  if (error) throw error

  const runs: SyncRun[] = []
  for (const { user_id: userId } of connections ?? []) {
    if (Date.now() >= deadline) break
    runs.push(await syncConnection(admin, userId, deadline))
  }

  const result = syncRequestResult(runs, runs.length === (connections ?? []).length)
  if (result) await settleRequests(admin, requestIds, result)
}

// If this fails the requests stay pending, and the database tries them again.
async function settleRequests(
  admin: ReturnType<typeof serviceClient>,
  requestIds: number[],
  result: 'DONE' | 'PROGRESS' | 'RETRY',
) {
  const { error } = await admin.rpc('settle_google_calendar_sync_requests', {
    p_request_ids: requestIds,
    p_result: result,
  })
  if (error) console.error('Settling Google Calendar sync requests failed:', error)
}

Deno.serve(async (req) => {
  const preflight = handlePreflight(req)
  if (preflight) return preflight

  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)

  const deadline = Date.now() + SYNC_TIME_BUDGET_MS

  try {
    if (await cronSecretMatches(
      Deno.env.get('GOOGLE_CALENDAR_SYNC_CRON_SECRET'),
      req.headers.get('x-cron-secret'),
    )) {
      const work = syncPendingRequests(deadline).catch((error) => {
        console.error('Sending pending Google Calendar changes failed:', error)
      })
      if (typeof EdgeRuntime === 'undefined') await work
      else EdgeRuntime.waitUntil(work)
      return json({ accepted: true }, 202)
    }

    const caller = userClient(req)
    const {
      data: { user },
      error: authError,
    } = await caller.auth.getUser()

    if (authError || !user) return json({ error: 'Sign in first.' }, 401)

    const { data: profile, error: profileError } = await caller
      .from('app_users')
      .select('role, is_active')
      .eq('id', user.id)
      .maybeSingle()

    if (profileError) throw profileError
    if (!profile?.is_active || profile.role !== 'ADMIN') {
      return json({ error: 'Only an administrator can synchronize Google Calendar.' }, 403)
    }

    const admin = serviceClient()
    const run = await syncConnectionWhenFree(admin, user.id, deadline)

    // A change saved while this ran found the lease taken: have it sent now. Not
    // between the rounds of a big sync, where it would take the next one's turn.
    if (run.status === 'DONE' && run.outcome.remaining === 0) {
      await settleRequests(admin, [], 'DONE')
    }

    switch (run.status) {
      case 'DONE':
        return json({
          ok: run.outcome.failed === 0,
          ...outcomeCounts(run.outcome),
          error: run.outcome.lastError,
          syncedAt: run.syncedAt,
        })
      case 'BUSY':
        return json({
          error: 'A Google Calendar synchronization is already running. Try again in a moment.',
        }, 409)
      case 'NOT_CONNECTED':
        return json({ error: 'Connect Google Calendar again before synchronizing.' }, 409)
      case 'NOT_ALLOWED':
        return json({ error: 'Only an administrator can synchronize Google Calendar.' }, 403)
      case 'FAILED':
        return json({
          error: run.reconnect
            ? 'Google Calendar authorization expired or the dedicated calendar is unavailable. Reconnect Google Calendar.'
            : 'Google Calendar could not be synchronized. Review the Edge Function logs and try again.',
        }, run.reconnect ? 409 : 500)
    }
  } catch (error) {
    console.error('Google Calendar synchronization failed:', error)
    return json({
      error: 'Google Calendar could not be synchronized. Review the Edge Function logs and try again.',
    }, 500)
  }
})
