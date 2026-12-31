import { assertEquals } from '@std/assert'
import { maintenanceRows } from './purchasingMaintenance.ts'
import type { EventResult } from './purchasingCheck.ts'

function event(scheduleId: string, inWindow = true): EventResult {
  return {
    scheduleId,
    inWindow,
    date: '2026-12-18',
    title: 'SAMPLE PARK · P4 B2 · (1–3) · DM',
    community: 'SAMPLE PARK',
    phaseCode: '4',
    building: '2',
    lots: ['1', '2', '3'],
  } as unknown as EventResult
}

Deno.test('only events the app writes, in the window, with a failed Google update are reported', () => {
  const rows = maintenanceRows(
    [event('1'), event('2'), event('3'), event('4', false)],
    new Set(['1', '3', '4']),
    new Map([
      ['1', { error: 'Updating a Google event failed: 503', attemptedAt: '2026-12-17T16:05:00Z' }],
      ['2', { error: 'not written by the app', attemptedAt: null }],
      ['4', { error: 'beyond the window', attemptedAt: null }],
    ]),
  )
  assertEquals(rows.map((row) => row.scheduleId), ['1'])
  assertEquals(rows[0].phaseBuilding, 'P4 B2')
  assertEquals(rows[0].lots, '1, 2, 3')
  assertEquals(rows[0].problem, 'Updating a Google event failed: 503')
  assertEquals(rows[0].lastAttempt, '12/17/2026, 8:05 AM (California)')
})

Deno.test('a failure without a message still says what happened', () => {
  const rows = maintenanceRows([event('1')], new Set(['1']), new Map([['1', { error: null, attemptedAt: null }]]))
  assertEquals(rows[0].problem, 'Google Calendar did not accept the update.')
  assertEquals(rows[0].lastAttempt, '')
})
