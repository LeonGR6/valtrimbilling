import { assertEquals } from '@std/assert'
import {
  addDays,
  businessDaysAfter,
  californiaToday,
  daysBetween,
  federalHolidays,
  formatUsDate,
  isBusinessDay,
  parseSheetDate,
} from './purchasingDates.ts'

Deno.test('californiaToday uses the Los Angeles business date, not UTC', () => {
  // 2026-12-16 05:30 UTC is still 2026-12-15 in California.
  assertEquals(californiaToday(new Date('2026-12-16T05:30:00Z')), '2026-12-15')
  assertEquals(californiaToday(new Date('2026-12-16T09:00:00Z')), '2026-12-16')
})

Deno.test('parseSheetDate reads the formats Google shows', () => {
  assertEquals(parseSheetDate('12/17/2026'), { kind: 'date', raw: '12/17/2026', date: '2026-12-17' })
  assertEquals(parseSheetDate('04/30/2025'), { kind: 'date', raw: '04/30/2025', date: '2025-04-30' })
  assertEquals(parseSheetDate('12/9/26'), { kind: 'date', raw: '12/9/26', date: '2026-12-09' })
  assertEquals(parseSheetDate('46373'), { kind: 'date', raw: '46373', date: '2026-12-17' })
  assertEquals(parseSheetDate('  '), { kind: 'blank', raw: '' })
})

Deno.test('parseSheetDate rejects words and typing mistakes', () => {
  for (const value of ['X', 'WILL CALL', 'CANCELLED', 'FEDEX', '827/2026', '2/30/2026']) {
    assertEquals(parseSheetDate(value).kind, 'invalid', value)
  }
  const typo = parseSheetDate('1/5/0206')
  assertEquals(typo.kind, 'invalid')
  assertEquals(parseSheetDate('6/20/2052').kind, 'invalid')
})

Deno.test('date arithmetic stays on calendar days', () => {
  assertEquals(addDays('2026-12-15', 21), '2027-01-05')
  assertEquals(daysBetween('2027-02-11', '2027-03-18'), 35)
  assertEquals(formatUsDate('2026-12-08'), '12/8/2026')
})

Deno.test('federal holidays are observed on weekdays', () => {
  const holidays2026 = federalHolidays(2026)
  assertEquals(holidays2026.has('2026-07-03'), true) // July 4 2026 is a Saturday
  assertEquals(holidays2026.has('2026-11-26'), true) // Thanksgiving
  assertEquals(holidays2026.has('2026-12-25'), true)
  assertEquals(federalHolidays(2027).has('2027-12-24'), true) // Christmas 2027 is a Saturday
  assertEquals(federalHolidays(2027).has('2027-12-31'), true) // New Year's Day 2028 is a Saturday
  assertEquals(isBusinessDay('2026-12-25'), false)
  assertEquals(isBusinessDay('2026-12-26'), false) // Saturday
  assertEquals(isBusinessDay('2026-12-28'), true)
})

Deno.test('businessDaysAfter counts the business days left, skipping weekends and holidays', () => {
  // Tue 12/22 -> Wed 12/23, Thu 12/24, (Fri 12/25 holiday), Mon 12/28
  assertEquals(businessDaysAfter('2026-12-22', '2026-12-28'), 3)
  assertEquals(businessDaysAfter('2026-12-22', '2026-12-29'), 4)
  assertEquals(businessDaysAfter('2026-12-22', '2026-12-20'), 0)
})
