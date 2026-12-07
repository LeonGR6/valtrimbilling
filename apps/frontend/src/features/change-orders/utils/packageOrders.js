// The Extras / COs Draw & Invoice works with, in its "Change Orders" tab: every approved or cancelled one,
// with the Package that invoices it. One made from a Package charges the Lots of a "Specific Plan Types"
// Extra / CO that a Package billed after it was approved.

/** Which tab an Extra / CO is in: TO_INVOICE (approved, no invoice yet), INVOICED or CANCELLED. */
export function invoiceStateOf(order) {
  if (order.status === 'CANCELLED') return 'CANCELLED'
  return order.invoicePackageId ? 'INVOICED' : 'TO_INVOICE'
}

export const BILLABLE_TABS = [
  { value: 'TO_INVOICE', label: 'To invoice' },
  { value: 'INVOICED', label: 'Invoiced' },
  { value: 'CANCELLED', label: 'Cancelled' },
  { value: 'ALL', label: 'All' },
]

/** The ones in the tab ('ALL' or a state) matching every word typed, in the order they came. */
export function filterBillableOrders(orders, { tab = 'ALL', search = '' } = {}) {
  const words = String(search).toLowerCase().split(/\s+/).filter(Boolean)

  return orders.filter((order) => {
    if (tab !== 'ALL' && invoiceStateOf(order) !== tab) return false
    if (words.length === 0) return true
    const haystack = [
      order.number, order.poCoNumber, order.sourceNumber, order.sourcePackageNumber, order.invoicePackageNumber,
      order.builderName, order.jobCode, order.community, order.fromPackage ? 'from package' : '',
    ].join(' ').toLowerCase()
    return words.every((word) => haystack.includes(word))
  })
}

/** The tabs with how many Extras / COs are in each. */
export function billableTabs(orders) {
  return BILLABLE_TABS.map((tab) => ({
    ...tab,
    count: tab.value === 'ALL' ? orders.length : orders.filter((order) => invoiceStateOf(order) === tab.value).length,
  }))
}

/** What is still to invoice: how many, and their total, in cents (credits are not invoiced). */
export function summarizeToInvoice(orders) {
  const pending = orders.filter((order) => invoiceStateOf(order) === 'TO_INVOICE' && order.totalAmount > 0)
  const cents = pending.reduce((sum, order) => sum + Math.round(order.totalAmount * 100), 0)
  return { count: pending.length, total: cents / 100 }
}

/**
 * Why an Extra / CO cannot be invoiced from here, or '' when it can. Only the roles that invoice Packages
 * see the button (`canInvoice`); the database checks the same.
 */
export function invoiceProblem(order) {
  if (order.status !== 'APPROVED') return 'Only an approved Extra / CO is invoiced.'
  if (order.invoicePackageId) return `Already invoiced on ${order.invoicePackageNumber}.`
  if (order.totalAmount <= 0) return 'Its total is a credit or zero: QuickBooks takes it as a Credit Memo, not an invoice.'
  return ''
}

/**
 * Where the Package of an Extra / CO stands, for the Package column: NOT_INVOICED (no Package yet), CREATED (its
 * Package is made, not in QuickBooks yet), INVOICED (its invoice is in QuickBooks, the Package PDF not generated yet)
 * or GENERATED (the PDF was generated: its Release is saved on the Package). `{ stage, label, detail }`; null for a
 * cancelled one that was never invoiced.
 */
export function changeOrderPackageStage(order, { formatDate = (value) => String(value ?? '') } = {}) {
  if (!order.invoicePackageId) {
    return order.status === 'CANCELLED' ? null : { stage: 'NOT_INVOICED', label: 'Not invoiced', detail: '' }
  }
  if (order.packageRelease) {
    const kind = /final/iu.test(order.packageRelease.label) ? 'Final' : 'Progress'
    const when = order.packageRelease.completedAt ? formatDate(String(order.packageRelease.completedAt).slice(0, 10)) : ''
    return { stage: 'GENERATED', label: 'PDF generated', detail: [kind, when].filter(Boolean).join(' · ') }
  }
  if (order.invoiceQuickbooksStatus === 'CREATED') {
    return { stage: 'INVOICED', label: 'Invoice created', detail: 'PDF not generated' }
  }
  return { stage: 'CREATED', label: 'Package created', detail: 'Not in QuickBooks yet' }
}

const RELEASE_TYPES = new Set([
  'ConditionalWaiverAndReleaseOnProgressPayment',
  'ConditionalWaiverAndReleaseOnFinalPayment',
])

/**
 * What the Package PDF of an Extra / CO would miss, told before its dialog opens: `[{ key, label, detail }]`.
 * `readiness` as `listChangeOrderPackageReadiness` gives it for that Extra / CO: `releaseTypes` (the confirmed
 * Release templates of its Job) and `hasPo` (a PO PDF matched to one of its lines). Nothing while it is unknown.
 * 'release' blocks the PDF (its Release cannot be made); 'po' only means the PDF goes out without a PO.
 */
export function changeOrderPackageWarnings(readiness) {
  if (!readiness) return []
  const warnings = []
  if (!(readiness.releaseTypes ?? []).some((type) => RELEASE_TYPES.has(type))) {
    warnings.push({
      key: 'release',
      label: 'No Release template',
      detail: 'Its Job has no confirmed Conditional Progress or Final Release template, so the Package PDF cannot be generated. Add it in Documents.',
    })
  }
  if (!readiness.hasPo) {
    warnings.push({
      key: 'po',
      label: 'No PO',
      detail: 'No PO PDF is matched to its lines: the Package PDF would go out with the Release and the invoice only.',
    })
  }
  return warnings
}
