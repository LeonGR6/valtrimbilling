// Dates for the Purchasing Control (PO Check). Every date here is a plain calendar day written as
// 'YYYY-MM-DD'; there is no time and no timezone after `californiaToday`, so an all-day Calendar event keeps
// its own date and arithmetic never crosses midnight between zones.

const DAY_MS = 86_400_000

/** Years outside this range are typing mistakes in the Purchasing Log (2052, 2205, 0206), not real dates. */
export const PLAUSIBLE_YEARS = { from: 2020, to: 2035 } as const

/** Today's business date in California, the date every report is calculated from. */
export function californiaToday(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

function toUtc(day: string) {
  const [year, month, date] = day.split('-').map(Number)
  return Date.UTC(year, month - 1, date)
}

function fromUtc(ms: number) {
  return new Date(ms).toISOString().slice(0, 10)
}

function isoDate(year: number, month: number, day: number): string | null {
  const ms = Date.UTC(year, month - 1, day)
  const date = new Date(ms)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return fromUtc(ms)
}

export function addDays(day: string, days: number): string {
  return fromUtc(toUtc(day) + days * DAY_MS)
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / DAY_MS)
}

/** 0 = Sunday ... 6 = Saturday. */
export function weekday(day: string): number {
  return new Date(toUtc(day)).getUTCDay()
}

export type SheetDate =
  | { kind: 'blank'; raw: '' }
  | { kind: 'date'; raw: string; date: string }
  | { kind: 'invalid'; raw: string; reason: string }

/**
 * A date cell of the Purchasing Log as Google shows it: "12/17/2026", "04/30/2025", "12/9/26", or a bare
 * spreadsheet serial number when the cell lost its date format. Anything else (X, WILL CALL, CANCELLED,
 * FEDEX, "827/2026", a year like 2205) is invalid and must never enter date arithmetic.
 */
export function parseSheetDate(value: unknown): SheetDate {
  const raw = String(value ?? '').trim()
  if (!raw) return { kind: 'blank', raw: '' }

  let date: string | null = null
  const us = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/u)
  if (us) {
    const year = us[3].length === 2 ? 2000 + Number(us[3]) : Number(us[3])
    date = isoDate(year, Number(us[1]), Number(us[2]))
  } else if (/^\d{5}(?:\.\d+)?$/u.test(raw)) {
    date = fromUtc(Date.UTC(1899, 11, 30) + Math.floor(Number(raw)) * DAY_MS)
  } else if (/^\d{4}-\d{2}-\d{2}$/u.test(raw)) {
    const [year, month, day] = raw.split('-').map(Number)
    date = isoDate(year, month, day)
  }

  if (!date) return { kind: 'invalid', raw, reason: 'Not a date' }
  const year = Number(date.slice(0, 4))
  if (year < PLAUSIBLE_YEARS.from || year > PLAUSIBLE_YEARS.to) {
    return { kind: 'invalid', raw, reason: `Year ${year} looks like a typing mistake` }
  }
  return { kind: 'date', raw, date }
}

/** "2026-12-08" -> "12/8/2026", the format of the Calendar purchasing lines and the reports. */
export function formatUsDate(day: string): string {
  const [year, month, date] = day.split('-').map(Number)
  return `${month}/${date}/${year}`
}

function nthWeekday(year: number, month: number, dayOfWeek: number, nth: number) {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay()
  return isoDate(year, month, 1 + ((dayOfWeek - first + 7) % 7) + (nth - 1) * 7)!
}

function lastWeekday(year: number, month: number, dayOfWeek: number) {
  const lastDay = new Date(Date.UTC(year, month, 0))
  const back = (lastDay.getUTCDay() - dayOfWeek + 7) % 7
  return fromUtc(lastDay.getTime() - back * DAY_MS)
}

function observed(day: string) {
  const dow = weekday(day)
  if (dow === 6) return addDays(day, -1)
  if (dow === 0) return addDays(day, 1)
  return day
}

const holidayCache = new Map<number, Set<string>>()

/** The eleven US federal holidays of a year, on the day they are observed (Saturday -> Friday, Sunday -> Monday). */
export function federalHolidays(year: number): Set<string> {
  const cached = holidayCache.get(year)
  if (cached) return cached
  const days = new Set([
    observed(isoDate(year, 1, 1)!),
    nthWeekday(year, 1, 1, 3), // Martin Luther King Jr. Day
    nthWeekday(year, 2, 1, 3), // Washington's Birthday
    lastWeekday(year, 5, 1), // Memorial Day
    observed(isoDate(year, 6, 19)!), // Juneteenth
    observed(isoDate(year, 7, 4)!),
    nthWeekday(year, 9, 1, 1), // Labor Day
    nthWeekday(year, 10, 1, 2), // Columbus Day
    observed(isoDate(year, 11, 11)!), // Veterans Day
    nthWeekday(year, 11, 4, 4), // Thanksgiving
    observed(isoDate(year, 12, 25)!),
  ])
  // New Year's Day of the next year can be observed on December 31.
  const nextNewYear = observed(isoDate(year + 1, 1, 1)!)
  if (nextNewYear.startsWith(String(year))) days.add(nextNewYear)
  holidayCache.set(year, days)
  return days
}

export function isFederalHoliday(day: string): boolean {
  return federalHolidays(Number(day.slice(0, 4))).has(day)
}

export function isBusinessDay(day: string): boolean {
  const dow = weekday(day)
  return dow !== 0 && dow !== 6 && !isFederalHoliday(day)
}

/**
 * Business days left from `from` to `to`: the business days after `from` up to and including `to`. Zero when
 * `to` is not later than `from`. Used for the four-business-day rule against the existing Vendor Date.
 */
export function businessDaysAfter(from: string, to: string): number {
  let count = 0
  for (let day = addDays(from, 1); day <= to; day = addDays(day, 1)) {
    if (isBusinessDay(day)) count += 1
  }
  return count
}
