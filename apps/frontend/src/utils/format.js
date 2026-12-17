// How the app writes money and dates, in one place. Every function here reproduces,
// character for character, what the screens, emails and PDFs already showed before
// they shared it (tests/format.test.mjs fixes each output).
//
// Not here on purpose: the formatters that decide WHICH day it is in a fixed time zone
// (California for A/R aging and DM reminders, Central for Hyphen). Those are business
// rules, not presentation, and stay next to the logic that uses them.

const LOCALE = 'en-US'

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

const usdFormatter = new Intl.NumberFormat(LOCALE, {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
})

const signedUsdFormatter = new Intl.NumberFormat(LOCALE, {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  signDisplay: 'exceptZero',
})

const amountFormatter = new Intl.NumberFormat(LOCALE, {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

/** "$1,234.56", "-$20.00". No check of the value: the caller decides what an empty one reads as. */
export function formatUsd(value) {
  return usdFormatter.format(value)
}

/** "$1,234.56" for a finite number; anything else reads as `empty` ("—" by default). */
export function formatMoney(value, { empty = '—' } = {}) {
  return typeof value === 'number' && Number.isFinite(value) ? usdFormatter.format(value) : empty
}

/** "+$100.00" when the Builder owes more, "-$100.00" for a credit, "$0.00" for none. */
export function formatSignedMoney(value) {
  return signedUsdFormatter.format(value)
}

/** "1,234.56": two decimals, no dollar sign (PDF cells, "$" written by the caller). */
export function formatAmount(value) {
  return amountFormatter.format(value)
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

// A day reads as its words: "Dec 14, 2026", "Dec 14" or "12/14/2026".
const DAY_STYLES = {
  medium: { month: 'short', day: 'numeric', year: 'numeric' },
  monthDay: { month: 'short', day: 'numeric' },
  numeric: { month: 'numeric', day: 'numeric', year: 'numeric' },
}

const dayFormatters = Object.fromEntries(
  Object.entries(DAY_STYLES).map(([style, options]) => [style, new Intl.DateTimeFormat(LOCALE, options)]),
)

const momentFormatter = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'short' })

function dayFormatter(style) {
  const formatter = dayFormatters[style]
  if (!formatter) throw new Error(`Unknown day style: ${style}`)
  return formatter
}

/**
 * The calendar day of "2026-12-14" (or of a timestamp's first ten characters) as a local
 * midnight, so it never moves to the day before in a time zone behind UTC. Null when it is not one.
 */
export function parseDayKey(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? ''))
  if (!match) return null
  const [year, month, day] = match.slice(1).map(Number)
  const date = new Date(year, month - 1, day)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null
}

/** A calendar day ("2026-12-14") in words, e.g. "Dec 14, 2026"; `empty` when there is none. */
export function formatDay(value, { style = 'medium', empty = '' } = {}) {
  const date = parseDayKey(value)
  return date ? dayFormatter(style).format(date) : empty
}

function toMoment(value) {
  if (value === null || value === undefined || value === '') return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** The day of a moment (a timestamp) in the reader's own time zone, e.g. "Dec 14, 2026". */
export function formatMomentDay(value, { style = 'medium', empty = '' } = {}) {
  const date = toMoment(value)
  return date ? dayFormatter(style).format(date) : empty
}

/** A moment with its time in the reader's own time zone: "Dec 14, 2026, 3:05 PM". */
export function formatMoment(value, { empty = '—' } = {}) {
  const date = toMoment(value)
  return date ? momentFormatter.format(date) : empty
}
