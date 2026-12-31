import { DRAW_INVOICE_ROLES, hasAnyRole } from '../../auth/authorization/roleAccess.js'
import { formatUsd } from '../../../utils/format.js'

// QuickBooks "sandbox" is called Test everywhere a person reads it.
const ENVIRONMENT_LABELS = {
  sandbox: 'Test',
  production: 'Production',
}

export function quickbooksEnvironmentLabel(environment) {
  return ENVIRONMENT_LABELS[environment] ?? environment ?? ''
}

export function toQuickbooksSettings(row) {
  if (!row) return null
  return {
    activeEnvironment: row.active_environment === 'production' ? 'production' : 'sandbox',
    changedAt: row.changed_at ?? null,
  }
}

/** The connection of one environment out of the (at most two) that exist. */
export function pickQuickbooksConnection(connections, environment) {
  return (connections ?? []).find((connection) => connection.environment === environment) ?? null
}

// ADMIN and the Draw & Invoice role choose where new invoices go; connecting an
// environment to Intuit stays with ADMIN. The database re-checks the role.
const MODE_ROLES = ['ADMIN', 'DRAW_INVOICE']

export function canSwitchQuickbooksMode(role) {
  return hasAnyRole(role, MODE_ROLES)
}

export function toQuickbooksConnection(row) {
  if (!row) return null
  return {
    realmId: row.realm_id,
    environment: row.environment,
    companyName: row.company_name ?? '',
    itemId: row.item_id ?? null,
    itemName: row.item_name ?? '',
    status: row.status,
    connectedAt: row.connected_at,
    lastError: row.last_error ?? '',
    refreshTokenExpiresAt: row.refresh_token_expires_at ?? null,
  }
}

/** The connection exists but invoices cannot be created until the Product is found. */
export function quickbooksProductMissing(connection) {
  return connection?.status === 'CONNECTED' && !connection.itemId
}

const lastInvoiceTimeFormatter = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
})
const lastInvoiceDayFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
})

/** "12:42 PM" for today, "Oct 9, 12:42 PM" for an earlier day, or null. */
export function quickbooksLastInvoiceLabel(value, now = new Date()) {
  if (!value) return null

  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null

  const time = lastInvoiceTimeFormatter.format(date)
  return date.toDateString() === now.toDateString()
    ? time
    : `${lastInvoiceDayFormatter.format(date)}, ${time}`
}

/**
 * What the QuickBooks status card shows: a short status word, one line of
 * detail and a tone the card maps to a colour. The company and environment are
 * in the tooltip; only a sandbox is flagged on the card itself.
 */
export function quickbooksStatusView({ loading, connection, canConnect, lastInvoiceAt = null, now }) {
  if (loading) {
    return { tone: 'neutral', status: 'Checking…', detail: 'Reading the connection' }
  }

  if (!connection || connection.status !== 'CONNECTED') {
    return {
      tone: 'neutral',
      status: 'Not connected',
      detail: canConnect ? 'Click to connect' : 'Administrator only',
    }
  }

  const sandbox = connection.environment === 'sandbox' ? ' · Test' : ''

  if (quickbooksProductMissing(connection)) {
    const company = connection.companyName || `Company ${connection.realmId}`
    return { tone: 'warning', status: 'Product missing', detail: `${company}${sandbox}` }
  }

  const summary = quickbooksConnectionSummary(connection.environment, connection, now)
  if (summary.attention) {
    return { tone: summary.tone, status: summary.status, detail: `${summary.expiry}${sandbox}` }
  }

  const last = quickbooksLastInvoiceLabel(lastInvoiceAt, now)
  return {
    tone: 'success',
    status: 'Connected',
    detail: `${last ? `Last invoice: ${last}` : 'No invoices yet'}${sandbox}`,
  }
}

const DAY_MS = 24 * 60 * 60 * 1000
// Intuit rotates the refresh token every time it is used and it lasts about 100
// days without use; a warning this early leaves time to reconnect.
const TOKEN_WARNING_DAYS = 14

/** Whole days until the refresh token expires (negative once expired), or null when unknown. */
export function quickbooksTokenDaysLeft(connection, now = new Date()) {
  if (!connection?.refreshTokenExpiresAt) return null
  const expires = new Date(connection.refreshTokenExpiresAt)
  if (Number.isNaN(expires.getTime())) return null
  return Math.floor((expires.getTime() - now.getTime()) / DAY_MS)
}

/**
 * One line per environment for the connections panel: whether it is connected,
 * to which company, and how long the authorization lasts. `attention` is true
 * when an administrator should act (reconnect, or the Product is missing).
 */
export function quickbooksConnectionSummary(environment, connection, now = new Date()) {
  const label = quickbooksEnvironmentLabel(environment)
  if (!connection || connection.status !== 'CONNECTED') {
    return {
      environment,
      label,
      tone: 'neutral',
      status: 'Not connected',
      company: '',
      product: '',
      expiry: '',
      attention: false,
    }
  }

  const company = connection.companyName || `Company ${connection.realmId}`
  const daysLeft = quickbooksTokenDaysLeft(connection, now)
  let expiry = ''
  let tone = 'success'
  let status = 'Connected'
  let attention = false

  if (daysLeft != null && daysLeft < 0) {
    expiry = 'Authorization expired'
    tone = 'error'
    status = 'Reconnect needed'
    attention = true
  } else if (daysLeft != null && daysLeft <= TOKEN_WARNING_DAYS) {
    expiry = `Authorization ends in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}`
    tone = 'warning'
    status = 'Reconnect soon'
    attention = true
  } else if (daysLeft != null) {
    expiry = `Authorization renews with use · ${daysLeft} days left`
  }

  if (quickbooksProductMissing(connection)) {
    tone = tone === 'error' ? 'error' : 'warning'
    status = tone === 'error' ? status : 'Product missing'
    attention = true
  }

  return {
    environment,
    label,
    tone,
    status,
    company,
    product: connection.itemName || '',
    expiry,
    attention,
  }
}

export function quickbooksButtonTitle({ canConnect, connection }) {
  if (!canConnect) return 'Only an administrator can connect QuickBooks.'
  if (!connection || connection.status !== 'CONNECTED') {
    return 'Connect the QuickBooks Online company used to create invoices.'
  }

  const company = connection.companyName || `Company ${connection.realmId}`
  const environment = ENVIRONMENT_LABELS[connection.environment] ?? connection.environment
  if (quickbooksProductMissing(connection)) {
    return `${company} (${environment}) is connected, but the Product was not found. Create it in QuickBooks and reconnect.`
  }
  return `${company} (${environment}) · Product: ${connection.itemName}. Select to reconnect.`
}

export function quickbooksOAuthReturnMessage(reason) {
  switch (reason) {
    case 'access_denied':
      return 'QuickBooks access was not granted.'
    case 'invalid_state':
      return 'The QuickBooks connection expired. Please try again.'
    case 'missing_code':
      return 'QuickBooks did not return an authorization code. Please try again.'
    case 'missing_realm':
      return 'QuickBooks did not say which company was selected. Please try again.'
    case 'product_not_found':
      return 'QuickBooks was connected, but the Product "Material Installation & Supply" was not found in that company.'
    default:
      return 'QuickBooks could not be connected. Review the Edge Function logs and try again.'
  }
}

/**
 * A Draw Package, a Price Adjustment, a Package of Options only and the Package of an Extra / Change
 * Order are invoiced through QuickBooks.
 * A Retention Release is not (yet): the Edge Functions refuse it, so the app does not offer to send
 * or void it. A record without a type is a Draw.
 */
export function isInvoicedThroughQuickbooks(record) {
  return ['DRAW', 'PRICE_ADJUSTMENT', 'OPTIONS', 'CHANGE_ORDER'].includes(record?.packageType ?? 'DRAW')
}

// The roles that work in Draw & Invoice may create QuickBooks invoices; the Edge
// Function re-checks the role, this only decides whether to offer the action.
const INVOICE_ROLES = DRAW_INVOICE_ROLES

export function canCreateQuickbooksInvoice(record, role) {
  return hasAnyRole(role, INVOICE_ROLES)
    && record != null
    && isInvoicedThroughQuickbooks(record)
    && record.status !== 'CANCELLED'
    && ['NOT_CREATED', 'SYNC_ERROR'].includes(record.quickbooksStatus)
}

/**
 * The date the QuickBooks invoice is dated with: the cut off date of a Draw Package
 * whose Builder bills on cut off dates, and `today` (the day the invoice is created)
 * for a Builder that bills any date, a Price Adjustment, or a setup that gives no cut
 * off date. `source` says which one it is.
 */
export function quickbooksInvoiceDate(record, today) {
  const hasCutoff = (record?.packageType ?? 'DRAW') === 'DRAW'
    && !record?.billingCutoffAnyDate
    && Boolean(record?.billingCutoffDate)

  return hasCutoff
    ? { date: record.billingCutoffDate, source: 'CUTOFF' }
    : { date: today, source: 'CREATION' }
}

/** The Edge Function answers { code, error, candidates? } for every refusal. */
export class QuickbooksInvoiceRequestError extends Error {
  constructor(message, code = null, candidates = []) {
    super(message)
    this.name = 'QuickbooksInvoiceRequestError'
    this.code = code
    this.candidates = candidates
  }
}

export function toQuickbooksInvoicePreview(data) {
  const invoice = data?.invoice
  if (!invoice) return null

  const readLines = (list) => list.map((line) => ({
    description: line.Description ?? '',
    amount: Number(line.Amount),
  }))
  const lines = readLines(invoice.Line ?? [])
  const totalCents = lines.reduce((sum, line) => sum + Math.round(line.amount * 100), 0)

  return {
    customerName: data.customer?.displayName ?? '',
    customerIsNew: data.customer?.source === 'quickbooks',
    txnDate: invoice.TxnDate,
    dueDate: invoice.DueDate ?? null,
    docNumber: invoice.DocNumber ?? '',
    lines,
    // The same lines naming the uploaded Purchase Orders of their Options; null when there is none to name.
    poLines: Array.isArray(data.poLines) ? readLines(data.poLines) : null,
    optionsWithoutPo: Array.isArray(data.optionsWithoutPo) ? data.optionsWithoutPo : [],
    total: totalCents / 100,
    // The Package net before any difference, and the most a difference may be for it (the server's
    // numbers; an older answer without them falls back to the total of the lines).
    packageNet: typeof data.packageNet === 'number' ? data.packageNet : totalCents / 100,
    differenceLimit: typeof data.differenceLimit === 'number' ? data.differenceLimit : null,
    customFields: (invoice.CustomField ?? []).map((field) => ({
      name: field.Name,
      value: field.StringValue,
    })),
    warnings: Array.isArray(data.warnings) ? data.warnings : [],
    // Where this invoice would go (Test or Production) and what is known about the typed number.
    environment: data.environment ?? null,
    numberCheck: {
      number: data.numberCheck?.number ?? null,
      inDatabase: Boolean(data.numberCheck?.inDatabase),
      inQuickbooks: Boolean(data.numberCheck?.inQuickbooks),
      last: data.numberCheck?.last ?? null,
      current: data.numberCheck?.current ?? null,
    },
  }
}

/**
 * The invoice number that follows the last one used ("14879" gives "14880"), to offer it in the
 * field so the numbers keep their order. Only all-digit numbers have a next one; its length
 * is kept ("0099" gives "0100"). Null when there is none.
 */
export function nextInvoiceNumber(last) {
  const value = String(last ?? '').trim()
  if (!/^[0-9]+$/u.test(value)) return null

  return String(BigInt(value) + 1n).padStart(value.length, '0')
}

function highestInvoiceNumber(...numbers) {
  return numbers
    .map((value) => String(value ?? '').trim())
    .filter((value) => /^[0-9]+$/u.test(value))
    .reduce((highest, value) => (highest == null || BigInt(value) > BigInt(highest) ? value : highest), null)
}

/**
 * What to do with the invoice number field after a preview, since the person does not type it:
 * `{ number }` fills it, `{ manual: true }` leaves it to be typed, null leaves it as it is.
 *
 * It is the number after the last one used, or the one an earlier attempt of the Package kept.
 * One that turns out taken (another Package, or an invoice made in QuickBooks meanwhile) moves on
 * to the next. With nothing to count from (the first invoice of an environment, which has no last
 * number) there is nothing to offer, so it has to be typed.
 */
export function assignedInvoiceNumber(numberCheck) {
  const { current, last, number, inDatabase, inQuickbooks } = numberCheck
  if (current) return { number: current }

  const taken = number != null && Boolean(inDatabase || inQuickbooks)
  if (number != null && !taken) return null

  const next = nextInvoiceNumber(taken ? highestInvoiceNumber(last, number) : last)
  return next ? { number: next } : { manual: true }
}

/**
 * What to tell the person about the invoice number they typed: free, taken by
 * another Package, or already in QuickBooks. `checking` is while the preview is
 * being read again for the number just typed.
 */
export function quickbooksInvoiceNumberStatus({ typed, checking, numberCheck }) {
  const value = String(typed ?? '').trim()
  if (!value) return { tone: 'neutral', blocking: true, message: 'Type the invoice number.' }
  if (!/^[0-9A-Za-z][0-9A-Za-z.-]{0,20}$/u.test(value)) {
    return {
      tone: 'error',
      blocking: true,
      message: 'Use up to 21 letters, numbers, dots or dashes.',
    }
  }
  if (checking || numberCheck?.number !== value) {
    return { tone: 'neutral', blocking: true, message: 'Checking the number…' }
  }
  if (numberCheck.inDatabase) {
    return { tone: 'error', blocking: true, message: 'Another Package already uses this number.' }
  }
  if (numberCheck.inQuickbooks) {
    return { tone: 'error', blocking: true, message: 'QuickBooks already has an invoice with this number.' }
  }
  return { tone: 'success', blocking: false, message: 'This number is available.' }
}

export function toQuickbooksInvoiceResult(data) {
  return {
    invoiceId: data?.invoiceId ?? '',
    docNumber: data?.docNumber ?? '',
    totalAmount: typeof data?.totalAmount === 'number' ? data.totalAmount : null,
    customerName: data?.customer?.displayName ?? '',
    environment: data?.environment ?? null,
    invoiceNumber: data?.invoiceNumber ?? '',
    difference: data?.difference
      ? { description: data.difference.description, amount: Number(data.difference.amount) }
      : null,
    warnings: Array.isArray(data?.warnings) ? data.warnings : [],
    // How long each step took on the server.
    timings: Array.isArray(data?.timings) ? data.timings : [],
  }
}

export function toQuickbooksInvoiceSync(row) {
  if (!row) return null
  return {
    status: row.status,
    error: row.error ?? '',
    environment: row.environment ?? null,
    invoiceId: row.qbo_invoice_id ?? null,
    docNumber: row.qbo_doc_number ?? null,
    totalAmount: row.total_amount == null ? null : Number(row.total_amount),
    // When it was sent. Not `updated_at`: every payment check moves it.
    createdAt: row.created_at,
    // What QuickBooks shows about the payment (null until it has been read).
    paymentState: row.qbo_state ?? null,
    paymentBalance: row.qbo_balance == null ? null : Number(row.qbo_balance),
    paymentTotal: row.qbo_total == null ? null : Number(row.qbo_total),
    dueDate: row.qbo_due_date ?? null,
    overdue: Boolean(row.qbo_overdue),
    linkedTransactions: row.qbo_linked_transactions ?? [],
    paymentCheckedAt: row.qbo_state_checked_at ?? null,
  }
}

const dueDateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})

function formatDueDate(isoDate) {
  const [year, month, day] = String(isoDate ?? '').split('-').map(Number)
  return year && month && day ? dueDateFormatter.format(new Date(Date.UTC(year, month - 1, day))) : ''
}

const money = (value) => formatUsd(Number(value))

/**
 * How QuickBooks shows the payment of a Package's invoice, in its own words:
 * Open, Overdue, Partially paid, Paid, Closed, Voided. Returns null when the
 * payment has not been read yet.
 */
export function quickbooksPaymentView(sync) {
  const state = sync?.paymentState
  if (!state) return null

  const due = formatDueDate(sync.dueDate)
  switch (state) {
    case 'PAID':
      return { tone: 'success', status: 'Paid', detail: 'Paid in QuickBooks' }
    case 'PARTIALLY_PAID':
      return {
        tone: sync.overdue ? 'error' : 'warning',
        status: sync.overdue ? 'Partially paid · Overdue' : 'Partially paid',
        // "$5.00 of $10.00 still due" when the total is known, so a partial payment reads as one.
        detail: `${sync.paymentTotal != null && sync.paymentTotal > (sync.paymentBalance ?? 0)
          ? `${money(sync.paymentBalance ?? 0)} of ${money(sync.paymentTotal)}`
          : money(sync.paymentBalance ?? 0)} still due${due ? ` · due ${due}` : ''}`,
      }
    case 'OVERDUE':
      return {
        tone: 'error',
        status: 'Overdue',
        detail: `${money(sync.paymentBalance ?? 0)} due${due ? ` since ${due}` : ''}`,
      }
    case 'OPEN':
      return {
        tone: 'success',
        status: 'Open',
        detail: `${money(sync.paymentBalance ?? 0)} due${due ? ` · due ${due}` : ''}`,
      }
    case 'CLOSED':
      return {
        tone: 'neutral',
        status: 'Closed',
        detail: 'Settled in QuickBooks without a payment',
      }
    case 'VOIDED':
      return { tone: 'neutral', status: 'Voided', detail: 'Voided in QuickBooks' }
    case 'DELETED':
      return { tone: 'warning', status: 'Deleted', detail: 'No longer in QuickBooks' }
    default:
      return null
  }
}

const INVOICE_URL_HOSTS = {
  sandbox: 'https://app.sandbox.qbo.intuit.com',
  production: 'https://app.qbo.intuit.com',
}

/** Link that opens an invoice in the QuickBooks Online web app, or null if unknown. */
export function quickbooksInvoiceUrl(environment, invoiceId) {
  const host = INVOICE_URL_HOSTS[environment]
  return host && invoiceId
    ? `${host}/app/invoice?txnId=${encodeURIComponent(invoiceId)}`
    : null
}

/**
 * The QuickBooks card of a Package: what happened to its invoice and whether
 * the card can be used to send it. Returns null when there is nothing to show.
 */
export function quickbooksPackageStatusView({ record, sync, canSend }) {
  if (!record || !isInvoicedThroughQuickbooks(record)) return null

  switch (record.quickbooksStatus) {
    case 'CREATED': {
      const number = record.quickbooksReference || sync?.docNumber || ''
      // Once QuickBooks has been asked, its own word for the invoice is shown.
      const payment = quickbooksPaymentView(sync)
      const href = quickbooksInvoiceUrl(sync?.environment, sync?.invoiceId)
      // An invoice sent to the Test QuickBooks is not a real one, and says so.
      if ((record.quickbooksEnvironment ?? sync?.environment) === 'sandbox') {
        return {
          tone: 'warning',
          status: 'Test invoice',
          detail: `${number ? `Invoice ${number} · ` : ''}Test${payment ? ` · ${payment.status}` : ''}`,
          action: 'open',
          href,
        }
      }
      return {
        tone: payment?.tone ?? 'success',
        status: payment?.status ?? 'Invoice created',
        detail: payment
          ? `${number ? `Invoice ${number} · ` : ''}${payment.detail}`
          : number ? `Invoice ${number}` : 'Created in QuickBooks',
        action: 'open',
        href: quickbooksInvoiceUrl(sync?.environment, sync?.invoiceId),
      }
    }
    case 'SYNC_ERROR':
      return {
        tone: 'warning',
        status: 'Sync error',
        detail: canSend ? 'Click to retry' : 'The last attempt failed',
        action: canSend ? 'send' : 'none',
        href: null,
      }
    case 'VOIDED':
      return {
        tone: 'neutral',
        status: 'Invoice voided',
        detail: record.quickbooksReference ? `Invoice ${record.quickbooksReference}` : 'Voided in QuickBooks',
        action: 'none',
        href: null,
      }
    case 'NOT_CREATED':
      // Only people who can act on it need to see an invoice that was never sent.
      return record.status === 'CANCELLED' || !canSend
        ? null
        : {
          tone: 'neutral',
          status: 'Not sent',
          detail: 'Click to send',
          action: 'send',
          href: null,
        }
    default:
      return null
  }
}

/**
 * The QuickBooks cell of the Packages table. Unlike the detail card it shows
 * the state to every role, because the table only reports and never acts.
 * Returns null for packages that are never invoiced (Retention Releases).
 */
export function quickbooksTableStatusView(record) {
  if (!record || !isInvoicedThroughQuickbooks(record)) return null

  switch (record.quickbooksStatus) {
    case 'CREATED': {
      // The same words as the card of the Package, once QuickBooks was asked about the payment.
      const payment = quickbooksPaymentView({
        paymentState: record.paymentState,
        overdue: record.paymentOverdue,
        paymentBalance: record.paymentBalance ?? null,
        paymentTotal: record.paymentTotal ?? null,
        dueDate: record.paymentDueDate ?? null,
      })
      const invoice = record.quickbooksReference ? `Invoice ${record.quickbooksReference} · ` : ''
      if (record.quickbooksEnvironment === 'sandbox') {
        return {
          tone: 'warning',
          status: 'Test invoice',
          detail: `${invoice}Test${payment ? ` · ${payment.status}` : ''}`,
        }
      }
      return payment
        ? { tone: payment.tone, status: payment.status, detail: `${invoice}${payment.detail}` }
        : {
          tone: 'success',
          status: 'Invoice created',
          detail: record.quickbooksReference ? `Invoice ${record.quickbooksReference}` : '',
        }
    }
    case 'SYNC_ERROR':
      return { tone: 'warning', status: 'Sync error', detail: 'Last attempt failed' }
    case 'VOIDED':
      return {
        tone: 'neutral',
        status: 'Invoice voided',
        detail: record.quickbooksReference ? `Invoice ${record.quickbooksReference}` : '',
      }
    default:
      return { tone: 'neutral', status: 'Not sent', detail: '' }
  }
}

export function canManageQuickbooksCustomers(role) {
  return hasAnyRole(role, INVOICE_ROLES)
}

export function toQuickbooksCustomerLink(row) {
  return {
    builderId: row.builder_id,
    environment: row.environment,
    customerId: row.customer_id,
    displayName: row.display_name ?? '',
  }
}

/**
 * One row per Builder with the QuickBooks Customer it is linked to in the
 * connected environment (links of the other environment are ignored).
 */
export function quickbooksCustomerRows(builders, links, environment) {
  const byBuilder = new Map(
    links
      .filter((link) => link.environment === environment)
      .map((link) => [String(link.builderId), link]),
  )

  return [...builders]
    .sort((left, right) => left.name.localeCompare(right.name, 'en', { sensitivity: 'base' }))
    .map((builder) => {
      const link = byBuilder.get(String(builder.id))
      return {
        builderId: builder.id,
        builderName: builder.name,
        linked: Boolean(link),
        customerId: link?.customerId ?? null,
        customerName: link?.displayName ?? '',
      }
    })
}

/**
 * Whether to offer voiding the QuickBooks invoice of a Package. The Edge
 * Function and the database re-check everything (payments in QuickBooks, a
 * Package already submitted); this only hides the action when it cannot apply.
 */
export function canVoidQuickbooksInvoice(record, role) {
  return hasAnyRole(role, INVOICE_ROLES)
    && record != null
    && isInvoicedThroughQuickbooks(record)
    && record.quickbooksStatus === 'CREATED'
    // An open invoice puts the Package in Awaiting payment; it can be voided
    // there as long as it was not sent to the Builder and nothing was paid.
    && ['DRAFT', 'AWAITING_PAYMENT'].includes(record.status)
    && (record.submissionStatus ?? 'NOT_SUBMITTED') === 'NOT_SUBMITTED'
    && !record.submittedAt
}

/**
 * The mode a Package belongs to, for the label under its status: Test or Production,
 * from the QuickBooks company it was last sent to. Null for a Package that was never
 * sent (it has no mode yet) and for one that is never invoiced (a Retention Release).
 */
export function quickbooksPackageEnvironmentView(record) {
  const environment = record?.quickbooksEnvironment
  if (!isInvoicedThroughQuickbooks(record) || !ENVIRONMENT_LABELS[environment]) return null

  return {
    label: ENVIRONMENT_LABELS[environment],
    tone: environment === 'sandbox' ? 'warning' : 'neutral',
  }
}

/** The Package was invoiced (or attempted) in the QuickBooks Test company: nothing about it is real. */
export function isQuickbooksTestPackage(record) {
  return record?.quickbooksEnvironment === 'sandbox'
}

/**
 * Whether to offer moving a Test Package back to a clean Draft so it can be sent
 * to Production. The database re-checks everything (unpaid, never submitted, not
 * a Production invoice); this only hides the action when it cannot apply.
 */
export function canResetQuickbooksTestInvoice(record, role) {
  return hasAnyRole(role, INVOICE_ROLES)
    && record != null
    && isInvoicedThroughQuickbooks(record)
    && isQuickbooksTestPackage(record)
    && ['CREATED', 'VOIDED', 'SYNC_ERROR'].includes(record.quickbooksStatus)
    && ['DRAFT', 'AWAITING_PAYMENT'].includes(record.status)
    && (record.submissionStatus ?? 'NOT_SUBMITTED') === 'NOT_SUBMITTED'
    && !record.submittedAt
}

/**
 * Whether to offer a new invoice for a Package whose invoice was voided, in Production or in Test:
 * the Package lets go of the voided invoice (it stays in QuickBooks) and can be sent again, to
 * whichever QuickBooks company the platform is working with. A Test Package can also be moved back
 * to Production. The database re-checks everything (unpaid, never submitted, not cancelled); this
 * only hides the action when it cannot apply.
 */
export function canStartNewQuickbooksInvoice(record, role) {
  return hasAnyRole(role, INVOICE_ROLES)
    && record != null
    && isInvoicedThroughQuickbooks(record)
    && record.quickbooksStatus === 'VOIDED'
    && ['DRAFT', 'AWAITING_PAYMENT'].includes(record.status)
    && (record.submissionStatus ?? 'NOT_SUBMITTED') === 'NOT_SUBMITTED'
    && !record.submittedAt
}

/** The saved QuickBooks PDF of a Package (its INVOICE document), or null. */
export function toQuickbooksInvoicePdf(document, file) {
  if (!document || !file) return null
  return {
    documentId: document.id,
    savedAt: document.completed_at ?? null,
    file: {
      bucket: file.bucket_id,
      storagePath: file.object_path,
      name: file.original_filename,
      sizeBytes: Number(file.size_bytes),
    },
  }
}
