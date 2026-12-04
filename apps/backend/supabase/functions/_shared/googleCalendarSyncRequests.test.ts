import { assertEquals } from '@std/assert'
import type { GoogleCalendarSyncOutcome } from './googleCalendarSync.ts'
import { syncRequestResult, type SyncRun } from './googleCalendarSyncRequests.ts'

function done(counts: Partial<GoogleCalendarSyncOutcome> = {}): SyncRun {
  return {
    status: 'DONE',
    syncedAt: '2026-11-30T21:00:00Z',
    outcome: {
      created: 0,
      updated: 0,
      unchanged: 0,
      deleted: 0,
      failed: 0,
      remaining: 0,
      lastError: null,
      results: [],
      ...counts,
    },
  }
}

Deno.test('requests end only when every calendar has everything', () => {
  assertEquals(syncRequestResult([done({ updated: 1 })], true), 'DONE')
  assertEquals(syncRequestResult([done({ unchanged: 469 })], true), 'DONE')
  assertEquals(syncRequestResult([done(), done({ failed: 1 })], true), 'RETRY')
  assertEquals(syncRequestResult([done(), { status: 'FAILED', reconnect: false }], true), 'RETRY')
  assertEquals(syncRequestResult([{ status: 'NOT_CONNECTED' }], true), 'RETRY')
})

Deno.test('a sync that ran out of time goes on only while it makes progress', () => {
  assertEquals(syncRequestResult([done({ updated: 276, failed: 1, remaining: 131 })], true), 'PROGRESS')
  assertEquals(syncRequestResult([done({ deleted: 2, remaining: 3 })], true), 'PROGRESS')
  assertEquals(syncRequestResult([done({ failed: 5, remaining: 131 })], true), 'RETRY')
  assertEquals(syncRequestResult([done({ updated: 270 })], false), 'PROGRESS')
})

Deno.test('requests are left alone while another sync holds the lease', () => {
  assertEquals(syncRequestResult([{ status: 'BUSY' }], true), null)
  assertEquals(syncRequestResult([done({ updated: 1 }), { status: 'BUSY' }], true), null)
})

Deno.test('a calendar whose owner is no longer an administrator does not hold up the others', () => {
  assertEquals(syncRequestResult([{ status: 'NOT_ALLOWED' }, done({ created: 1 })], true), 'DONE')
  assertEquals(syncRequestResult([{ status: 'NOT_ALLOWED' }], true), 'RETRY')
  assertEquals(syncRequestResult([], true), 'RETRY')
})
