import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatAmount,
  formatDay,
  formatMoment,
  formatMomentDay,
  formatMoney,
  formatSignedMoney,
  formatUsd,
  parseDayKey,
} from '../src/utils/format.js'

// The shared formatters replaced copies spread over the app. Each test below puts the
// old copy next to the new call and checks they write the same text, so moving a screen
// to utils/format.js changes nothing it shows. Run it in several time zones:
//   TZ=America/Los_Angeles npm test; TZ=UTC npm test; TZ=Asia/Tokyo npm test

const NUMBERS = [0, -0, 1, 0.5, 0.005, 0.015, 12.3, 1234.5, 1234.567, -20, -1234.56, 1e9, 999999.995]
const NOT_NUMBERS = [null, undefined, '', '12', NaN, Infinity, -Infinity, {}, []]

const oldCurrency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 })
const oldPlain = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const oldSigned = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 2, signDisplay: 'exceptZero',
})

test('formatUsd writes what every currency copy wrote', () => {
  for (const value of [...NUMBERS, NaN]) {
    assert.equal(formatUsd(value), oldCurrency.format(value), String(value))
    // Copies with no minimumFractionDigits (USD has 2 anyway) and toLocaleString ones.
    assert.equal(formatUsd(value), value.toLocaleString('en-US', { style: 'currency', currency: 'USD' }), String(value))
    assert.equal(
      formatUsd(value),
      new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value),
      String(value),
    )
  }
  assert.equal(formatUsd(1234.5), '$1,234.50')
  assert.equal(formatUsd(-20), '-$20.00')
})

test('formatMoney keeps each screen\'s word for an empty value', () => {
  // drawInvoiceFormatters.formatCurrency and paymentScheduleRecord.formatMoney: "—".
  const drawInvoiceOld = (value) => (typeof value === 'number' && Number.isFinite(value) ? oldCurrency.format(value) : '—')
  const paymentScheduleOld = (value) => (Number.isFinite(value) ? oldCurrency.format(value) : '—')
  // Plan pricing: "Not priced".
  const pricingOld = (value) => (typeof value === 'number' && Number.isFinite(value) ? oldCurrency.format(value) : 'Not priced')

  for (const value of [...NUMBERS, ...NOT_NUMBERS]) {
    assert.equal(formatMoney(value), drawInvoiceOld(value), String(value))
    assert.equal(formatMoney(value), paymentScheduleOld(value), String(value))
    assert.equal(formatMoney(value, { empty: 'Not priced' }), pricingOld(value), String(value))
  }
  assert.equal(formatMoney(null), '—')
  assert.equal(formatMoney(undefined, { empty: 'not priced' }), 'not priced')
})

test('formatSignedMoney writes a sign except on zero', () => {
  for (const value of NUMBERS) assert.equal(formatSignedMoney(value), oldSigned.format(value), String(value))
  assert.equal(formatSignedMoney(100), '+$100.00')
  assert.equal(formatSignedMoney(-100), '-$100.00')
  assert.equal(formatSignedMoney(0), '$0.00')
})

test('formatAmount writes two decimals and no dollar sign', () => {
  for (const value of [...NUMBERS, NaN]) {
    assert.equal(formatAmount(value), oldPlain.format(value), String(value))
    assert.equal(
      formatAmount(value),
      value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      String(value),
    )
  }
  // The PO and invoice-line copies wrote "$" before it themselves: "$-5.00" stays as it was.
  assert.equal(`$${formatAmount(Number(-5))}`, '$-5.00')
  assert.equal(`$${formatAmount(Number('3379.2'))}`, '$3,379.20')
})

const DAY_KEYS = ['2026-12-14', '2026-01-01', '2026-12-31', '2024-02-29', '2026-03-08', '2026-11-01', '2027-06-30']
const MEDIUM = { month: 'short', day: 'numeric', year: 'numeric' }

test('formatDay reads a calendar day without moving it, as every day copy did', () => {
  for (const key of DAY_KEYS) {
    const localMidnight = new Date(`${key}T00:00:00`)
    const [year, month, day] = key.split('-').map(Number)
    const utcMidnight = new Date(Date.UTC(year, month - 1, day))

    // drawInvoiceFormatters.formatLongDate, OptionOrderChip, customer-service formatLongDate.
    assert.equal(formatDay(key), localMidnight.toLocaleDateString('en-US', MEDIUM), key)
    // The UTC copies of the Calendar write the same day.
    assert.equal(formatDay(key), utcMidnight.toLocaleDateString('en-US', { ...MEDIUM, timeZone: 'UTC' }), key)
    // drawInvoiceFormatters.formatDate (numeric) and customer-service formatShortDate.
    assert.equal(formatDay(key, { style: 'numeric' }), localMidnight.toLocaleDateString('en-US', {
      month: 'numeric', day: 'numeric', year: 'numeric',
    }), key)
    assert.equal(formatDay(key, { style: 'numeric' }), new Date(year, month - 1, day).toLocaleDateString('en-US'), key)
    // A timestamp keeps its first ten characters, as formatLongDate and OptionOrderChip did.
    assert.equal(formatDay(`${key}T23:30:00+00:00`), formatDay(key), key)
  }
  assert.equal(formatDay('2026-12-14'), 'Dec 14, 2026')
  assert.equal(formatDay('2026-12-14', { style: 'numeric' }), '12/14/2026')
  assert.equal(formatDay('2026-12-14', { style: 'monthDay' }), 'Dec 14')
})

test('formatDay gives the caller\'s empty word for no day', () => {
  for (const value of [null, undefined, '', 'not a date', '2026-13-01', '2026-02-30']) {
    assert.equal(formatDay(value), '', String(value))
    assert.equal(formatDay(value, { empty: '—' }), '—', String(value))
    assert.equal(formatDay(value, { empty: null }), null, String(value))
  }
  assert.equal(parseDayKey('2026-02-30'), null)
  assert.throws(() => formatDay('2026-12-14', { style: 'nope' }))
})

const MOMENTS = [
  '2026-12-14T08:00:00Z',
  '2026-12-14T23:59:59Z',
  '2026-12-15T02:30:00+00:00',
  '2026-03-08T10:00:00Z',
  '2026-11-01T09:00:00Z',
  '2026-12-14T15:05:00.123456+00:00',
]

test('formatMomentDay writes the day of a timestamp in the reader\'s time zone', () => {
  for (const value of MOMENTS) {
    const date = new Date(value)
    // UnscheduledChangeOrders, the Generate dialogs, JobBillingSetupCard.
    assert.equal(formatMomentDay(value), date.toLocaleDateString('en-US', MEDIUM), value)
    // DocumentRow and packageSubmissionRecord.formatSentDay.
    assert.equal(formatMomentDay(value, { style: 'monthDay' }), date.toLocaleDateString('en-US', {
      month: 'short', day: 'numeric',
    }), value)
    // QuickbooksPackageNotice.
    assert.equal(formatMomentDay(value, { style: 'numeric' }), date.toLocaleDateString('en-US'), value)
    // A Date in hand reads the same.
    assert.equal(formatMomentDay(date), formatMomentDay(value), value)
  }
  assert.equal(formatMomentDay(null), '')
  assert.equal(formatMomentDay('', { empty: '—' }), '—')
  assert.equal(formatMomentDay('garbage'), '')
})

test('formatMoment writes date and time as drawInvoiceFormatters.formatDateTime did', () => {
  const old = (value) => {
    const date = value ? new Date(value) : null
    if (!date || Number.isNaN(date.getTime())) return '—'
    return date.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
  }
  for (const value of [...MOMENTS, null, undefined, '', 'garbage']) {
    assert.equal(formatMoment(value), old(value), String(value))
  }
})
