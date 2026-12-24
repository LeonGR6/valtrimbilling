import type { GoogleCalendarSyncOutcome } from './googleCalendarSync.ts'

export type SyncRun =
  | { status: 'DONE'; outcome: GoogleCalendarSyncOutcome; syncedAt: string }
  | { status: 'BUSY' | 'NOT_CONNECTED' | 'NOT_ALLOWED' }
  | { status: 'FAILED'; reconnect: boolean }

export type SyncRequestResult = 'DONE' | 'PROGRESS' | 'RETRY'

/**
 * What to do with the requests that were pending before these runs started.
 *
 * `null` leaves them as they are: another sync holds the lease, and it looks
 * for pending requests when it ends. `allReached` is false when time ran out
 * before every connected calendar had its turn.
 */
export function syncRequestResult(
  runs: SyncRun[],
  allReached: boolean,
): SyncRequestResult | null {
  if (runs.some(({ status }) => status === 'BUSY')) return null

  // The calendar of somebody who is no longer an administrator cannot be
  // synced; it must not keep the others waiting.
  const counted = runs.filter(({ status }) => status !== 'NOT_ALLOWED')
  if (counted.length === 0) return 'RETRY'
  if (counted.some(({ status }) => status !== 'DONE')) return 'RETRY'

  const outcomes = counted.flatMap((run) => run.status === 'DONE' ? [run.outcome] : [])
  const pending = !allReached || outcomes.some(({ remaining }) => remaining > 0)
  const progressed = outcomes.some(({ created, updated, deleted }) =>
    created + updated + deleted > 0
  )

  if (pending) return progressed ? 'PROGRESS' : 'RETRY'
  return outcomes.some(({ failed }) => failed > 0) ? 'RETRY' : 'DONE'
}
