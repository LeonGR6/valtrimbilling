import { assertEquals } from '@std/assert'
import { compareSections, withGoogleComparison, withoutGoogleComparison } from './purchasingCalendar.ts'
import type { EventResult, PurchasingCheckResult } from './purchasingCheck.ts'

const doors = '✓ INT DOORS - PO# 9101 - VENDOR DATE: 12/8/2026 - REC. DATE: 12/8/2026 - NOTE: C'
const hardware = 'HW - PO# 9102 - VENDOR DATE: 12/22/2026 - REC. DATE: — - NOTE: —'

Deno.test('the same lines in another order or spacing are the same section', () => {
  const section = compareSections([doors, hardware], [hardware, doors.replace(' - ', '  -  ')])
  assertEquals(section.comparison, 'SAME')
  assertEquals(section.missingInGoogle, [])
  assertEquals(section.onlyInGoogle, [])
})

Deno.test('lines that differ are listed on each side', () => {
  const section = compareSections([doors, hardware], [doors, 'HW - PO# 9103 - VENDOR DATE: — - REC. DATE: — - NOTE: —'])
  assertEquals(section.comparison, 'DIFFERENT')
  assertEquals(section.missingInGoogle, [hardware])
  assertEquals(section.onlyInGoogle, ['HW - PO# 9103 - VENDOR DATE: — - REC. DATE: — - NOTE: —'])
})

Deno.test('one side empty, both empty, or the event missing in Google', () => {
  assertEquals(compareSections([doors], []).comparison, 'APP_ONLY')
  assertEquals(compareSections([], [doors]).comparison, 'GOOGLE_ONLY')
  assertEquals(compareSections([], []).comparison, 'NONE')
  assertEquals(compareSections([doors], null).comparison, 'NOT_IN_GOOGLE')
  assertEquals(compareSections([doors], null).googleLines, null)
})

Deno.test('a repeated line counts as many times as it appears', () => {
  const section = compareSections([doors, doors], [doors])
  assertEquals(section.comparison, 'DIFFERENT')
  assertEquals(section.missingInGoogle, [doors])
})

function event(scheduleId: string, inWindow: boolean, lines: string[]): EventResult {
  return {
    scheduleId,
    inWindow,
    lines: lines.map((text) => ({ display: 'INT DOORS', poNumber: '9101', status: 'COMPLETE', text })),
  } as unknown as EventResult
}

const result = {
  today: '2026-12-15',
  events: [event('1', true, [doors]), event('2', true, []), event('3', true, [hardware]), event('4', false, [doors])],
  counts: {},
} as unknown as PurchasingCheckResult

Deno.test('only the events of the window are compared, and counted', () => {
  const google = new Map([['1', [doors]], ['2', []], ['4', []]])
  const compared = withGoogleComparison(result, google, false)
  assertEquals(compared.google.status, 'READ')
  assertEquals(compared.google.writesEnabled, false)
  assertEquals(compared.google.counts.SAME, 1)
  assertEquals(compared.google.counts.NONE, 1)
  assertEquals(compared.google.counts.NOT_IN_GOOGLE, 1)
  const byId = new Map(compared.events.map((item) => [item.scheduleId, item as EventResult & { google?: unknown }]))
  assertEquals(byId.get('4')?.google, undefined)
  assertEquals((byId.get('3')?.google as { comparison: string }).comparison, 'NOT_IN_GOOGLE')
})

Deno.test('without Google the result keeps its lines and says why there is no comparison', () => {
  const plain = withoutGoogleComparison(result, 'UNAVAILABLE', false, 'Google could not be read.')
  assertEquals(plain.google.status, 'UNAVAILABLE')
  assertEquals(plain.google.error, 'Google could not be read.')
  assertEquals(plain.events.length, 4)
})
