// The one vocabulary of a Package's workflow status: its words and its color, so
// a status reads the same on Home, the Packages list, the Package page, Pricing
// and the Change Orders tab. Pure module: tests and services import it freely.

// A Package is a Draft until it is submitted, then it waits for payment.
export const DRAW_PACKAGE_STATUSES = [
  'DRAFT',
  'AWAITING_PAYMENT',
  'PAID_CLOSED',
]

export const DRAW_PACKAGE_STATUS_LABELS = {
  DRAFT: 'Draft',
  AWAITING_PAYMENT: 'Awaiting payment',
  PAID_CLOSED: 'Paid / Closed',
  CANCELLED: 'Cancelled',
}

// MUI palette keys (chip color, `${key}.main` for text and bars).
export const DRAW_PACKAGE_STATUS_PALETTES = {
  DRAFT: 'warning',
  AWAITING_PAYMENT: 'info',
  PAID_CLOSED: 'success',
}

// READY_TO_SUBMIT is the legacy name of a Draft still found in old rows.
export function normalizeDrawPackageStatus(status) {
  return status === 'READY_TO_SUBMIT' ? 'DRAFT' : status
}

/** The words of a status; an unknown one is shown as it is, or as `fallback` when given. */
export function drawPackageStatusLabel(status, fallback) {
  const label = DRAW_PACKAGE_STATUS_LABELS[normalizeDrawPackageStatus(status)]
  if (label) return label
  return fallback ?? status
}

/** The palette key of a status, or null when it has no color of its own. */
export function drawPackageStatusPalette(status) {
  return DRAW_PACKAGE_STATUS_PALETTES[normalizeDrawPackageStatus(status)] ?? null
}
