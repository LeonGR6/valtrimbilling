import { RELEASE_TYPES, getReleaseVariable } from './releaseTemplateRecord.js'
import { drawPackageStatusLabel } from '../../draw-invoice/utils/packageStatus.js'

// Generating a Release for a Package: which values go where, and the names of
// the files and paths involved. Pure; the network lives in the repository.

export const PACKAGE_DOCUMENT_BUCKET = 'package-documents'

// The two Release types a Package uses for now. The Unconditional ones and the
// Retention Release are not generated yet.
export const CONDITIONAL_PROGRESS_TYPE = 'ConditionalWaiverAndReleaseOnProgressPayment'
export const CONDITIONAL_FINAL_TYPE = 'ConditionalWaiverAndReleaseOnFinalPayment'

// The Release of an Extra / CO Package is chosen by the person when it is generated.
export const CHANGE_ORDER_RELEASE = { PROGRESS: 'PROGRESS', FINAL: 'FINAL' }

/**
 * The Release an Extra / CO Package starts with: the one already generated for it (a Final stays Final), else Progress.
 * `releases` as `listPackageReleases` gives them, `label` being the Release type's label.
 */
export function startingChangeOrderRelease(releases = [], labelOf = (type) => type) {
  const finalLabel = labelOf(CONDITIONAL_FINAL_TYPE)
  return releases.some((release) => release.label === finalLabel)
    ? CHANGE_ORDER_RELEASE.FINAL
    : CHANGE_ORDER_RELEASE.PROGRESS
}

/** The line under the signature of the Conditional Final Release of an Extra / CO Package. */
export function buildChangeOrderFinalNote({ changeOrderNumber = '', poCoNumber = '' } = {}) {
  const number = String(changeOrderNumber ?? '').trim()
  const po = String(poCoNumber ?? '').trim()
  const what = number ? `Extra / Change Order ${number}` : 'this Extra / Change Order'
  return `Final release for ${what}${po ? ` (PO / CO # ${po})` : ''}`
}

// Variables a Package fills by itself: its own cut-off date and net amount, and
// the dates and amounts of the earlier Packages of its Job that are not paid.
export const PACKAGE_RELEASE_VARIABLES = [
  'through_date',
  'check_amount',
  'signature_date',
  'waiver_release_dates',
  'unpaid_progress_amount',
  // Conditional Final form: the unpaid earlier invoices added up.
  'disputed_claims_amount',
]

function toNumberOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

/**
 * Adds up amounts that may be numbers or typed text ("1,250.50", "$300"). Items
 * that are not numbers are ignored. Returns '' when none could be added, so the
 * blank on the form stays empty instead of printing 0.
 */
export function sumAmounts(amounts) {
  let total = 0
  let found = false
  for (const amount of amounts) {
    const number = typeof amount === 'number'
      ? amount
      : Number(String(amount ?? '').replace(/[$,\s]/g, '') || Number.NaN)
    if (Number.isFinite(number)) {
      total += number
      found = true
    }
  }
  return found ? Math.round(total * 100) / 100 : ''
}

function toPendingPackage(row) {
  return {
    id: row.package_id,
    number: row.package_number,
    packageDate: row.package_date,
    cutoffDate: row.cutoff_date,
    cutoffSource: row.cutoff_source,
    netAmount: toNumberOrNull(row.net_amount),
    // What is still owed: the balance QuickBooks reports for the open invoice (a Package that was
    // partly paid is still unpaid), else the whole net amount, which is also what an older answer
    // without a balance means. 'quickbooks' or 'invoice' says which it is.
    balanceAmount: toNumberOrNull(row.balance_amount) ?? toNumberOrNull(row.net_amount),
    balanceSource: row.balance_source === 'quickbooks' ? 'quickbooks' : 'invoice',
    // The manual difference line the invoice carries (null when it has none), and what is still owed
    // with it. `balanceAmount` is what is owed without it.
    differenceDescription: row.difference_amount == null ? null : (row.difference_description ?? null),
    differenceAmount: toNumberOrNull(row.difference_amount),
    balanceWithDifference: toNumberOrNull(row.balance_with_difference)
      ?? toNumberOrNull(row.balance_amount)
      ?? toNumberOrNull(row.net_amount),
    status: row.status,
    workflowStatus: row.workflow_status,
  }
}

function toFinalRelease(row) {
  const finalRelease = row ?? {}
  return {
    // false: nothing says where a Final applies (no scope in the Builder setup)
    // or the Package is a Retention Release; `reason` tells which.
    applicable: finalRelease.applicable === true,
    reason: finalRelease.reason ?? null,
    scope: finalRelease.scope ?? null,
    // True when this Package, counted as billed, leaves nothing to bill in
    // every scope it touches.
    isFinal: finalRelease.is_final === true,
    // True when the Job's Retention Release is the Final: the setup has retention and releases it at
    // the level the Final Release is set to. The Draw Packages then use the Progress form.
    retentionFinal: finalRelease.retention_final === true,
    scopes: (finalRelease.scopes ?? []).map((scope) => ({
      key: scope.key,
      label: scope.label,
      total: Number(scope.total),
      remainingAfter: Number(scope.remaining_after),
      closes: scope.closes === true,
    })),
  }
}

/**
 * Whether an unpaid earlier Package belongs to a cut-off that has already passed
 * for this one. Packages in the same cut-off are billed together, so they are not
 * "earlier" payments to list: only a strictly earlier cut-off date counts. Dates
 * are ISO (YYYY-MM-DD), which compare as text. A date that is missing cannot be
 * told apart, so that Package is kept rather than hidden.
 */
export function isFromPastCutoff(pendingCutoffDate, ownCutoffDate) {
  if (!pendingCutoffDate || !ownCutoffDate) return true
  return pendingCutoffDate < ownCutoffDate
}

/** The row the values RPC returns, in the shape the screen uses. */
export function toPackageReleaseValues(row) {
  const unpaidEarlier = (row.pending_packages ?? []).map(toPendingPackage)
  return {
    packageId: row.package_id,
    jobId: row.job_id,
    packageNumber: row.package_number,
    packageType: row.package_type ?? 'DRAW',
    packageDate: row.package_date,
    cutoffDate: row.cutoff_date,
    // 'builder_setup': the cut-off of the Builder's setup. 'package_date': the
    // setup bills on any date, so the Package date stands in for it.
    cutoffSource: row.cutoff_source,
    invoiceNumber: row.invoice_number ?? null,
    grossAmount: toNumberOrNull(row.gross_amount),
    retentionAmount: toNumberOrNull(row.retention_amount),
    wrapAmount: toNumberOrNull(row.wrap_amount),
    netAmount: toNumberOrNull(row.net_amount),
    // The manual difference line this Package's invoice carries, when it has one already.
    differenceDescription: row.difference_amount == null ? null : (row.difference_description ?? null),
    differenceAmount: toNumberOrNull(row.difference_amount),
    // Earlier Packages of the Job that are not paid yet and whose cut-off date has
    // already passed, oldest first. These fill the Exceptions lines.
    pendingPackages: unpaidEarlier.filter(
      (pending) => isFromPastCutoff(pending.cutoffDate, row.cutoff_date),
    ),
    // Unpaid earlier Packages left out because they share this Package's cut-off
    // date: they are part of the same billing, not an earlier payment.
    sameCutoffPackages: unpaidEarlier.filter(
      (pending) => !isFromPastCutoff(pending.cutoffDate, row.cutoff_date),
    ),
    finalRelease: toFinalRelease(row.final_release),
  }
}

/**
 * Which Release a Package needs and whether it can be generated.
 *  - `retention`: a Retention Release Package whose setup does not release retention at the level
 *    the Final Release is set to; it has no Release. When it does, the Retention Release is the
 *    Conditional Final (`forRetention`) and the Draw Packages never are.
 *  - `price_adjustment`: a Price Adjustment Package; it bills no Lot or Draw, so
 *    there is no Release to fill.
 *  - A Package of Options only has the Conditional Progress Release, as a Draw does, and is never
 *    the Final: it finishes no Phase or Building (`optionsOnly`).
 *  - `missing_template`: the Job has no confirmed template of the type needed.
 *    A last Package is never filled with the Progress form instead.
 *  - `ready`: `template` is the one to fill.
 * `isFinal` is true for the Conditional Final Release; `closing` names the
 * scopes this Package finishes (e.g. "Phase 5").
 */
export function chooseRelease(values, templates, { changeOrderReleaseType = CHANGE_ORDER_RELEASE.PROGRESS } = {}) {
  const { finalRelease } = values
  // The Package of an Extra / CO: the person says whether it is a Progress or a Final Release.
  if (values.packageType === 'CHANGE_ORDER') {
    const isFinal = changeOrderReleaseType === CHANGE_ORDER_RELEASE.FINAL
    const releaseType = isFinal ? CONDITIONAL_FINAL_TYPE : CONDITIONAL_PROGRESS_TYPE
    const template = templates.find((candidate) => candidate.releaseType === releaseType) ?? null
    return {
      state: template ? 'ready' : 'missing_template',
      releaseType,
      template,
      isFinal,
      changeOrder: true,
      closing: [],
    }
  }
  const forRetention = finalRelease.reason === 'RETENTION_RELEASE'
    || values.packageType === 'RETENTION_RELEASE'
  if (forRetention && !finalRelease.applicable) {
    return { state: 'retention', releaseType: null, template: null, isFinal: false, closing: [] }
  }
  if (finalRelease.reason === 'PRICE_ADJUSTMENT' || values.packageType === 'PRICE_ADJUSTMENT') {
    return { state: 'price_adjustment', releaseType: null, template: null, isFinal: false, closing: [] }
  }

  const isFinal = finalRelease.applicable && finalRelease.isFinal
  const releaseType = isFinal ? CONDITIONAL_FINAL_TYPE : CONDITIONAL_PROGRESS_TYPE
  const template = templates.find((candidate) => candidate.releaseType === releaseType) ?? null

  return {
    state: template ? 'ready' : 'missing_template',
    releaseType,
    template,
    isFinal,
    forRetention,
    optionsOnly: finalRelease.reason === 'OPTIONS' || values.packageType === 'OPTIONS',
    retentionFinal: finalRelease.retentionFinal,
    // Setups made before the Final option have no scope: every Package keeps
    // using the Progress form until the Builder setup is edited.
    scopeConfigured: finalRelease.applicable,
    closing: finalRelease.scopes.filter((scope) => scope.closes).map((scope) => scope.label),
  }
}

/**
 * The Release already saved on the Package when it is not the type that would be generated now: a Final whose
 * Package stopped being the last one, or the other way round. Generating again would change it, so the person says
 * which one goes. Null when there is none, when the types agree, or for an Extra / CO, whose type is chosen by hand.
 * `releases` as `listPackageReleases` gives them, newest first.
 */
export function savedReleaseOfOtherType(choice, releases = [], labelOf = (type) => type) {
  if (!choice?.releaseType || choice.changeOrder) return null
  const saved = releases[0]
  if (!saved || saved.label === labelOf(choice.releaseType)) return null
  const other = [CONDITIONAL_PROGRESS_TYPE, CONDITIONAL_FINAL_TYPE].find((type) => labelOf(type) === saved.label)
  return other ? { ...saved, name: other === CONDITIONAL_FINAL_TYPE ? 'Final' : 'Progress' } : null
}

/**
 * The line printed under the signature of a Conditional Final Release, saying
 * what the Release is final for, from the Builder setup: per Phase, per
 * Building or per Project. `closing` names the Phases / Buildings this Package
 * finishes. Null when the setup does not say (or for anything but a Final).
 */
export function buildFinalReleaseNote({ scope, closing = [], jobCode = '' }) {
  const names = closing.filter(Boolean).join(', ')

  if (scope === 'PHASE') return names ? `Final release per Phase: ${names}` : 'Final release per Phase'
  if (scope === 'BUILDING') return names ? `Final release per Building: ${names}` : 'Final release per Building'
  if (scope === 'PROJECT') {
    return jobCode ? `Final release per Project (Job #${jobCode})` : 'Final release per Project'
  }
  return null
}

/** Short description of an unpaid earlier Package for the list. */
export function describePendingPackage(pending) {
  return {
    workflowLabel: drawPackageStatusLabel(pending.workflowStatus),
    // Part of the invoice was paid: what is still owed is less than its net amount.
    partlyPaid: pending.balanceSource === 'quickbooks'
      && pending.balanceAmount !== null
      && pending.netAmount !== null
      && pending.balanceAmount < pending.netAmount,
  }
}

/**
 * The manual difference line the Release has to know about: the one the Package's invoice already
 * carries, else the one being typed in the invoice that is created together with the Release. Null
 * when there is none.
 */
export function releaseDifference(values, pendingDifference = null) {
  if (values?.differenceAmount != null) {
    return {
      description: values.differenceDescription ?? 'DIFFERENCE',
      amount: values.differenceAmount,
      source: 'invoice',
    }
  }
  if (pendingDifference?.amount != null) {
    return {
      description: pendingDifference.description ?? 'DIFFERENCE',
      amount: pendingDifference.amount,
      source: 'draft',
    }
  }
  return null
}

/** Whether the person has a choice to make: this Package's invoice or an earlier unpaid one has a difference. */
export function hasDifferenceChoice(values, difference) {
  return difference != null
    || (values?.pendingPackages ?? []).some((item) => item.differenceAmount != null)
}

/**
 * The check amount: the Package net, and with the difference line on top when the person chose to
 * print the invoice total (`basis` 'with') and there is one. Null when the Package has no amount.
 */
export function checkAmountFor(values, difference, basis) {
  if (values?.netAmount == null) return null
  if (basis !== 'with' || !difference) return values.netAmount
  return Math.round((values.netAmount + difference.amount) * 100) / 100
}

/** What is still owed of an earlier Package, with or without its difference line. */
export function pendingAmountFor(item, basis) {
  if (basis === 'with' && item.differenceAmount != null) return item.balanceWithDifference
  return item.balanceAmount
}

/**
 * The values to print, as raw inputs for the filler.
 *  - Through Date: the cut-off date of the Package.
 *  - Amount of Check: the invoice net amount (after retention and wrap).
 *  - Date of Signature: the same date as Through Date.
 *  - Date(s) of waiver and release: the cut-off date of each unpaid earlier
 *    Package of the Job.
 *  - Amount(s) of unpaid progress payment(s): what is still owed of each of them (the whole
 *    net amount, less what was already paid when QuickBooks says so).
 *  - Disputed claims for extras (Conditional Final form): those amounts added up.
 *
 * `pending` is the part of `values.pendingPackages` to include, in order. Dates
 * and amounts are lists; a Package without an invoice amount adds only its date.
 */
export function buildPackageFillValues(values, pending = values.pendingPackages ?? []) {
  return {
    through_date: values.cutoffDate ?? '',
    check_amount: values.netAmount ?? '',
    signature_date: values.cutoffDate ?? '',
    waiver_release_dates: pending.map((item) => item.cutoffDate).filter(Boolean),
    unpaid_progress_amount: pending
      .map((item) => item.balanceAmount)
      .filter((amount) => amount !== null),
    disputed_claims_amount: sumAmounts(pending.map((item) => item.balanceAmount)),
  }
}

/**
 * The editable Exceptions lines a Package starts with: one per unpaid earlier
 * Package (included, with its cut-off date and what is still owed as input text). A
 * person can edit them, leave one out or add lines by hand before generating.
 */
export function buildExceptionRows(values, { basis = 'with' } = {}) {
  return (values.pendingPackages ?? []).map((item) => {
    const owed = pendingAmountFor(item, basis)
    return {
      key: `package-${item.id}`,
      packageId: item.id,
      include: true,
      date: item.cutoffDate ?? '',
      amount: owed === null ? '' : String(owed),
    }
  })
}

/**
 * The rows after the person switched between printing the totals with or without the differences:
 * the amount of an earlier Package that has a difference follows, unless it was typed over by hand.
 */
export function switchExceptionBasis(rows, values, from, to) {
  return rows.map((row) => {
    const item = (values.pendingPackages ?? []).find((pending) => pending.id === row.packageId)
    if (!item || item.differenceAmount == null) return row
    const before = pendingAmountFor(item, from)
    if (String(row.amount) !== (before === null ? '' : String(before))) return row
    const after = pendingAmountFor(item, to)
    return { ...row, amount: after === null ? '' : String(after) }
  })
}

/** An empty line the person fills in by hand. `key` must be unique among the rows. */
export function newManualExceptionRow(key) {
  return { key, packageId: null, include: true, date: '', amount: '' }
}

/**
 * What the Exceptions blanks print, from the rows: a date and an amount per
 * included row for the Progress form, and the amounts added up for the Final
 * form. A blank date or amount adds nothing.
 */
export function buildExceptionFillValues(rows) {
  const included = rows.filter((row) => row.include)
  return {
    waiver_release_dates: included.map((row) => row.date).filter(Boolean),
    unpaid_progress_amount: included
      .map((row) => String(row.amount ?? '').trim())
      .filter((amount) => amount !== ''),
    disputed_claims_amount: sumAmounts(included.map((row) => row.amount)),
  }
}

/**
 * What a template will do for this Package: the variables it maps that a
 * Package fills, and those it maps that stay blank for now.
 */
export function describeFillPlan(mapping) {
  const mapped = [...new Set((mapping?.fields ?? []).map((field) => field.variable))]
  const labelOf = (key) => getReleaseVariable(key)?.label ?? key

  // The two Exceptions lines only exist on some forms; a form without them is
  // normal, so only the three always-expected values are reported as missing.
  const expected = ['through_date', 'check_amount', 'signature_date']

  return {
    filled: mapped
      .filter((key) => PACKAGE_RELEASE_VARIABLES.includes(key))
      .map((key) => ({ key, label: labelOf(key) })),
    blank: mapped
      .filter((key) => !PACKAGE_RELEASE_VARIABLES.includes(key))
      .map((key) => ({ key, label: labelOf(key) })),
    missingFromForm: expected
      .filter((key) => !mapped.includes(key))
      .map((key) => ({ key, label: labelOf(key) })),
  }
}

export function buildPackageDocumentStoragePath(packageId, uniqueId) {
  return `${Number(packageId)}/release/${uniqueId}.pdf`
}

export function cleanNamePart(value) {
  return Array.from(String(value ?? ''))
    // Control characters and the ones a file name cannot hold.
    .map((character) => (character.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(character) ? ' ' : character))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Name of the generated file, e.g. "Release - Job 1307 - DP-46 - Conditional Progress.pdf". */
export function buildPackageReleaseFileName({ jobCode, packageNumber, releaseType }) {
  const type = RELEASE_TYPES.find(({ value }) => value === releaseType)
    ?.shortLabel.replace(' · ', ' ')
  const parts = [
    'Release',
    jobCode ? `Job ${cleanNamePart(jobCode)}` : '',
    cleanNamePart(packageNumber),
    cleanNamePart(type),
  ].filter(Boolean)

  // 255 is the database limit for a file name, including ".pdf".
  return `${parts.join(' - ').slice(0, 250)}.pdf`
}

/** Hex SHA-256 of some bytes, stored with the file to detect a changed copy. */
export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}
