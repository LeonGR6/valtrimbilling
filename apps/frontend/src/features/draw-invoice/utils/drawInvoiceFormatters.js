import { formatMoney, formatDay, formatMoment } from '../../../utils/format.js'

export function formatCurrency(value) {
  return formatMoney(value)
}

/** An Option price: "NA" when it does not apply (it adds and subtracts nothing), else dollars. */
export function formatOptionPrice(price, notApplicable = false) {
  return notApplicable ? 'NA' : formatCurrency(price)
}

export function formatPercentage(value) {
  const percentage = Number(value) || 0
  return Number.isInteger(percentage)
    ? String(percentage)
    : percentage.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
}

export function formatDate(value) {
  return formatDay(value, { style: 'numeric', empty: '—' })
}

export function formatLongDate(value) {
  return formatDay(value, { empty: '—' })
}

// A moment (a timestamp), as the person reading it lives it: date and time in their own time zone.
export function formatDateTime(value) {
  return formatMoment(value)
}

export function formatBillingPeriod(record) {
  if (record.billingCutoffAnyDate) return 'Any date'
  if (!record.billingCutoffDate) return 'Not set'
  return formatLongDate(record.billingCutoffDate)
}

export function readinessLabel(worksheet) {
  if (!worksheet.hasSchedule) return 'Schedule missing'
  if (!worksheet.scheduleIsValid) return 'Schedule needs review'
  if (worksheet.utilityCapabilityMissing) return 'Utility Building is inactive'
  if (worksheet.rows.length === 0) return 'No Lots or Utility rows'
  if (worksheet.missingPlanCount > 0) return 'Plan missing'
  if (worksheet.unpricedLotCount > 0) return 'Pricing incomplete'
  if (worksheet.missingHardwarePriceCount > 0)
    return 'Hardware pricing incomplete'
  return 'Ready'
}
