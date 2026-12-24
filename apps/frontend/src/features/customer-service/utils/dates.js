// One time zone for all of Customer Service, fixed on purpose (M3, 7 Dec 2026).
import { customerServiceTimeZone } from './customerServiceScheduling.js'

export { customerServiceTimeZone }

const operationalClock = new Intl.DateTimeFormat('en-US', {
  timeZone: customerServiceTimeZone,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

export function getCustomerServiceClock(now = new Date()) {
  const parts = Object.fromEntries(operationalClock.formatToParts(now).map(({ type, value }) => [type, value]))
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutesSinceMidnight: Number(parts.hour) * 60 + Number(parts.minute),
  }
}

// Calendar-only arithmetic keeps a YYYY-MM-DD day without converting it to UTC.
// Use getCustomerServiceClock for the operational current day/time instead.
export function toIsoDate(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')

  return `${year}-${month}-${day}`
}

// The same trap in reverse: new Date(iso) reads the string as UTC, so the date
// has to be rebuilt from its parts to stay on the local day.
function parseDate(value) {
  const [year, month, day] = value.split('-').map(Number)

  return new Date(year, month - 1, day)
}

export function formatUsDateInput(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value ?? '') || toIsoDate(parseDate(value)) !== value) {
    return value ?? ''
  }

  const [year, month, day] = value.split('-')
  return `${month}/${day}/${year}`
}

export function parseUsDateInput(value) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/u.exec(value ?? '')
  if (!match) return ''

  const [, month, day, year] = match
  const isoDate = `${year}-${month}-${day}`
  const parsed = parseDate(isoDate)

  return toIsoDate(parsed) === isoDate ? isoDate : ''
}

// One way to write a date in all of Customer Service (23 Dec 2026), the same as in the customer's
// emails: there were five, such as "12/4/26" and "Dec 4, 2026" for the same day. The year goes only
// where the date can be from another year: history, emails and records. Fields that are typed in
// keep MM/DD/YYYY.
const weekdayDate = { weekday: 'short', month: 'short', day: 'numeric' }
const time = { hour: 'numeric', minute: '2-digit' }

// '2026-11-12' reads as 'Thu, Nov 12' in any browser time zone.
function formatDay(value, options) {
  return value ? new Date(`${value}T12:00:00Z`).toLocaleDateString('en-US', { ...options, timeZone: 'UTC' }) : ''
}
export const formatWeekdayDate = (value) => formatDay(value, weekdayDate)
// 'Thu, Nov 12, 2026'
export const formatLongDate = (value) => formatDay(value, { ...weekdayDate, year: 'numeric' })

// A moment in time, such as when an email went out, in California: 'Tue, Nov 24, 9:00 AM'.
const inCalifornia = (options) => {
  const format = new Intl.DateTimeFormat('en-US', { timeZone: customerServiceTimeZone, ...options })
  return (value) => {
    const moment = Date.parse(value ?? '')
    return Number.isFinite(moment) ? format.format(new Date(moment)) : ''
  }
}
export const formatCaliforniaDateTime = inCalifornia({ ...weekdayDate, ...time })
// 'Tue, Nov 24, 2026, 9:00 AM', and its day and its time on their own.
export const formatLongCaliforniaDateTime = inCalifornia({ ...weekdayDate, year: 'numeric', ...time })
export const formatLongCaliforniaDate = inCalifornia({ ...weekdayDate, year: 'numeric' })
export const formatCaliforniaTime = inCalifornia(time)

// '09:00' reads as '9:00 AM'. The date only exists to carry the clock.
export function formatTime(value) {
  if (!value) return ''

  const [hours, minutes] = value.split(':').map(Number)

  return new Date(2000, 0, 1, hours, minutes).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  })
}
