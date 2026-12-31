// Creates the QuickBooks invoice of one Package.
//
// Every side effect is injected so the order of operations -- the part that
// protects against duplicate invoices -- can be tested without QuickBooks or a
// database. Rules this enforces:
//   * the environment (Test or Production) is given, never guessed: it is where
//     the invoice goes, and the caller took it from the platform setting,
//   * nothing leaves the server before the lines add up to the Package net (plus the one manual
//     difference line, when the person added it and it is within the limit for the invoice),
//   * the invoice number is typed by a person and must be unused in that
//     environment, in the database and in QuickBooks,
//   * the Package is claimed (locked) before QuickBooks is called,
//   * a failure always releases the claim and records why,
//   * if the invoice was created but could not be recorded, the claim keeps its
//     request id so a retry gets the same invoice back instead of a second one.

import {
  createQuickbooksInvoice,
  type CreatedQuickbooksInvoice,
  fetchQuickbooksCustomFieldDefinitions,
  findQuickbooksCustomers,
  findQuickbooksInvoiceByDocNumber,
  getQuickbooksCustomer,
  QuickbooksApiError,
  type QuickbooksApiOptions,
  type QuickbooksCustomer,
  type QuickbooksCustomerDetail,
  type QuickbooksEnvironment,
} from './quickbooksApi.ts'
import { type CustomFieldDefinition, matchJobCustomFields } from './quickbooksCustomFields.ts'
import {
  type ResolvedQuickbooksCustomer,
  resolveBuilderCustomer,
} from './quickbooksCustomer.ts'
import { ENVIRONMENT_LABELS } from './quickbooksEnvironment.ts'
import {
  buildQuickbooksInvoicePayload,
  dueDateFor,
  parseInvoiceNumber,
  QuickbooksInvoiceError,
  printsPoNumbers,
  type QuickbooksInvoicePayload,
} from './quickbooksInvoice.ts'
import { differenceLimit, type InvoiceDifference } from './quickbooksInvoiceDifference.ts'
import { optionsWithoutPo } from './quickbooksOptionPos.ts'
import { mapPackageToCharges } from './quickbooksPackageCharges.ts'
import type { LoadedPackage } from './quickbooksPackageSource.ts'
import type { QuickbooksSession } from './quickbooksSession.ts'
import { createStepTimer, type StepTimer } from './stepTimer.ts'

export type SyncConflictReason =
  | 'VOIDED'
  | 'ALREADY_CREATED'
  | 'IN_PROGRESS'
  | 'NUMBER_IN_USE'
  | 'OTHER_ENVIRONMENT'

export class QuickbooksSyncConflictError extends Error {
  readonly reason: SyncConflictReason

  constructor(reason: SyncConflictReason, environment: string | null = null) {
    const other = environment === 'production' ? 'Production' : environment === 'sandbox' ? 'Test' : 'the other mode'
    super(
      reason === 'IN_PROGRESS'
        ? 'Another QuickBooks invoice attempt for this Package is still running. Try again in a few minutes.'
        : reason === 'VOIDED'
        ? 'A voided Package cannot be invoiced.'
        : reason === 'NUMBER_IN_USE'
        ? 'That invoice number is already used by another Package in this mode. Choose another one.'
        : reason === 'OTHER_ENVIRONMENT'
        ? `An earlier attempt for this Package may have reached QuickBooks ${other}. `
          + `Switch to ${other}, finish or void it there, then try again.`
        : 'This Package already has a QuickBooks invoice.',
    )
    this.name = 'QuickbooksSyncConflictError'
    this.reason = reason
  }
}

export type ClaimResult =
  | { claimed: true; requestId: string; invoiceNumber: string }
  | { claimed: false; reason: SyncConflictReason; environment?: string }

export interface InvoiceSyncDeps {
  loadPackage(packageId: number): Promise<LoadedPackage>
  openSession(environment: QuickbooksEnvironment): Promise<QuickbooksSession>
  getCustomerMapping(
    builderId: number,
    environment: string,
  ): Promise<{ customerId: string; displayName: string | null } | null>
  saveCustomerMapping(
    builderId: number,
    environment: string,
    customer: { customerId: string; displayName: string },
  ): Promise<void>
  clearCustomerMapping(builderId: number, environment: string): Promise<void>
  searchCustomers(api: QuickbooksApiOptions, name: string): Promise<QuickbooksCustomer[]>
  verifyCustomer(api: QuickbooksApiOptions, customerId: string): Promise<QuickbooksCustomerDetail | null>
  getCustomFieldDefinitions(api: QuickbooksApiOptions): Promise<CustomFieldDefinition[]>
  /** Whether another Package already uses this invoice number in this environment. */
  isNumberTaken(environment: string, invoiceNumber: string, packageId: number): Promise<boolean>
  /**
   * The numeric invoice numbers used in this environment, highest first, and whether each one is
   * a voided invoice's.
   */
  numberCandidates(environment: string): Promise<{ number: string; voided: boolean }[]>
  /**
   * Frees the number of a voided invoice that QuickBooks no longer has (it was deleted there).
   * Returns whether a number was freed.
   */
  releaseVoidedNumber(environment: string, invoiceNumber: string): Promise<boolean>
  /** The QuickBooks invoice that already has this number, if any. */
  findInvoiceByNumber(api: QuickbooksApiOptions, invoiceNumber: string): Promise<{ id: string } | null>
  claim(
    packageId: number,
    environment: string,
    realmId: string,
    invoiceNumber: string,
  ): Promise<ClaimResult>
  createInvoice(
    api: QuickbooksApiOptions,
    payload: QuickbooksInvoicePayload,
    requestId: string,
  ): Promise<CreatedQuickbooksInvoice>
  complete(
    packageId: number,
    created: CreatedQuickbooksInvoice,
    payload: QuickbooksInvoicePayload,
    /** The manual difference line the invoice carries, recorded with the invoice. */
    difference: InvoiceDifference | null,
  ): Promise<void>
  /** Saves QuickBooks' own PDF of the new invoice as the Package's INVOICE document. */
  saveInvoicePdf(
    api: QuickbooksApiOptions,
    input: { packageId: number; invoiceId: string; documentNumber: string },
  ): Promise<void>
  fail(packageId: number, message: string, requestReusable: boolean): Promise<void>
}

/** What is known about the invoice number the person typed. */
export interface InvoiceNumberCheck {
  /** The number typed, or null when none was. */
  number: string | null
  /** Another Package already uses it in this environment. */
  inDatabase: boolean
  /** QuickBooks already has an invoice with it. */
  inQuickbooks: boolean
  /** The highest numeric number used in this environment; only a preview looks for it. */
  last: string | null
  /** The Package's own number from an earlier attempt in this environment, if any. */
  current: string | null
}

export type CreatePackageInvoiceResult =
  | {
    dryRun: true
    environment: QuickbooksEnvironment
    customer: ResolvedQuickbooksCustomer
    invoice: QuickbooksInvoicePayload
    numberCheck: InvoiceNumberCheck
    /** The Package net before any difference, and the most a difference may be for it. */
    packageNet: number
    differenceLimit: number
    /** The same lines naming the uploaded Purchase Orders, or null when none is behind them. */
    poLines: QuickbooksInvoicePayload['Line'] | null
    /** The Options no uploaded Purchase Order prints, e.g. "Phase 4 Lot 29 · 1STR1000". */
    optionsWithoutPo: string[]
    /** Things that were left out or changed, e.g. a custom field QuickBooks does not have. */
    warnings: string[]
  }
  | {
    dryRun: false
    environment: QuickbooksEnvironment
    invoiceId: string
    invoiceNumber: string
    docNumber: string | null
    totalAmount: number | null
    customer: ResolvedQuickbooksCustomer
    /** The difference line the invoice carries, if any. */
    difference: InvoiceDifference | null
    warnings: string[]
  }

export function realDeps(
  base: Pick<
    InvoiceSyncDeps,
    | 'loadPackage'
    | 'openSession'
    | 'getCustomerMapping'
    | 'saveCustomerMapping'
    | 'clearCustomerMapping'
    | 'isNumberTaken'
    | 'numberCandidates'
    | 'releaseVoidedNumber'
    | 'claim'
    | 'complete'
    | 'saveInvoicePdf'
    | 'fail'
  >,
): InvoiceSyncDeps {
  return {
    ...base,
    searchCustomers: (api, name) => findQuickbooksCustomers(api, name),
    verifyCustomer: (api, customerId) => getQuickbooksCustomer(api, customerId),
    getCustomFieldDefinitions: (api) => fetchQuickbooksCustomFieldDefinitions(api),
    findInvoiceByNumber: (api, invoiceNumber) => findQuickbooksInvoiceByDocNumber(api, invoiceNumber),
    createInvoice: (api, payload, requestId) => createQuickbooksInvoice(api, payload, requestId),
  }
}

/**
 * The highest numeric invoice number still in use in this environment, to show beside the field. A
 * voided invoice keeps its number while QuickBooks has it; one that was deleted there is released
 * (its number is free again) and no longer counts.
 */
async function lastNumberInUse(
  deps: Pick<InvoiceSyncDeps, 'numberCandidates' | 'findInvoiceByNumber' | 'releaseVoidedNumber'>,
  api: QuickbooksApiOptions,
  environment: string,
): Promise<string | null> {
  for (const candidate of await deps.numberCandidates(environment)) {
    if (!candidate.voided) return candidate.number
    if (await deps.findInvoiceByNumber(api, candidate.number)) return candidate.number
    await deps.releaseVoidedNumber(environment, candidate.number)
  }
  return null
}

/**
 * Whether the number typed is free, here and in QuickBooks, and the last one used. The last one is only for the page to
 * show, so a real send does not look for it.
 */
async function checkInvoiceNumber(
  deps: Pick<InvoiceSyncDeps, 'findInvoiceByNumber' | 'isNumberTaken' | 'numberCandidates' | 'releaseVoidedNumber'>,
  api: QuickbooksApiOptions,
  { environment, packageId, typedNumber, loaded, dryRun }: {
    environment: QuickbooksEnvironment
    packageId: number
    typedNumber: string | null
    loaded: LoadedPackage
    dryRun: boolean
  },
): Promise<InvoiceNumberCheck> {
  // The Package's own number from an earlier attempt is not a clash: it is the same invoice being retried.
  const current = loaded.syncEnvironment === environment ? loaded.syncInvoiceNumber : null
  const toCheck = typedNumber !== current ? typedNumber : null
  const [existing, taken] = toCheck != null
    ? await Promise.all([
      deps.findInvoiceByNumber(api, toCheck),
      deps.isNumberTaken(environment, toCheck, packageId),
    ])
    : [null, false]
  const inQuickbooks = existing != null
  // A voided invoice keeps its number only while QuickBooks has it: one that was deleted there
  // gives its number back.
  const freed = taken && !inQuickbooks && toCheck != null && await deps.releaseVoidedNumber(environment, toCheck)

  return {
    number: typedNumber,
    inDatabase: taken && !freed,
    inQuickbooks,
    // After the number typed: looking for the last one can free voided numbers too.
    last: dryRun ? await lastNumberInUse(deps, api, environment) : null,
    current,
  }
}

export async function createPackageInvoice(
  deps: InvoiceSyncDeps,
  { packageId, txnDate, dryRun, environment, invoiceNumber, difference = null, printPoNumbers = false }: {
    packageId: number
    txnDate: string
    dryRun: boolean
    environment: QuickbooksEnvironment
    /** What the person typed; a preview may not have one yet. */
    invoiceNumber?: string | null
    /** One manual line for a gap with what the Builder requires; checked against its limit. */
    difference?: InvoiceDifference | null
    /** Names the uploaded Purchase Orders on the lines of Options. A preview always tells both ways. */
    printPoNumbers?: boolean
  },
  /** Measures the steps, for the caller to keep. */
  timer: StepTimer = createStepTimer(),
): Promise<CreatePackageInvoiceResult> {
  const label = ENVIRONMENT_LABELS[environment]
  const loaded = await timer.time('load_package', () => deps.loadPackage(packageId))
  if (loaded.quickbooksStatus === 'CREATED') {
    throw new QuickbooksSyncConflictError('ALREADY_CREATED')
  }

  // A real send needs the number; a preview shows what is known without one.
  const typedNumber = dryRun && !invoiceNumber?.trim() ? null : parseInvoiceNumber(invoiceNumber)

  // Validates package type, status and totals before QuickBooks is contacted.
  const mapped = mapPackageToCharges(loaded.source)

  const session = await timer.time('open_session', () => deps.openSession(environment))
  if (!session.itemId) {
    throw new QuickbooksInvoiceError(
      'PRODUCT_MISSING',
      `The QuickBooks ${label} Product "Material Installation & Supply" was not found. Create it and reconnect QuickBooks.`,
    )
  }

  const api: QuickbooksApiOptions = {
    environment: session.environment,
    realmId: session.realmId,
    accessToken: session.accessToken,
  }

  // Three things QuickBooks is asked that do not need each other, so they go at the same time. All of them are waited
  // for, even when one fails, and the Customer is the first one told about.
  const [customerResult, fieldsResult, numberResult] = await Promise.allSettled([
    timer.time('customer', async () =>
      resolveBuilderCustomer({
        builderName: loaded.builder.name,
        mapping: await deps.getCustomerMapping(loaded.builder.id, session.environment),
        verify: (customerId) => deps.verifyCustomer(api, customerId),
        // A preview must not change anything, so only a real send drops a stale mapping.
        clearMapping: () =>
          dryRun
            ? Promise.resolve()
            : deps.clearCustomerMapping(loaded.builder.id, session.environment),
        search: (name) => deps.searchCustomers(api, name),
      })),
    timer.time('custom_fields', () => deps.getCustomFieldDefinitions(api)),
    timer.time('number', () => checkInvoiceNumber(deps, api, { environment, packageId, typedNumber, loaded, dryRun })),
  ])
  if (customerResult.status === 'rejected') throw customerResult.reason
  if (numberResult.status === 'rejected') throw numberResult.reason
  const customer = customerResult.value
  const numberCheck = numberResult.value

  const warnings: string[] = []
  if (customer.replacedStale) {
    warnings.push(
      `The QuickBooks Customer saved for ${loaded.builder.name} no longer existed, so it was matched again by name.`,
    )
  }
  if (loaded.quickbooksEnvironment && loaded.quickbooksEnvironment !== environment) {
    const earlier = ENVIRONMENT_LABELS[loaded.quickbooksEnvironment as QuickbooksEnvironment] ?? 'another mode'
    warnings.push(`This Package was last attempted in QuickBooks ${earlier}; this send goes to ${label}.`)
  }

  // Job Name and Job # are optional extras: a failure reading them never blocks the invoice.
  let customFields: ReturnType<typeof matchJobCustomFields>['fields'] = []
  try {
    if (fieldsResult.status === 'rejected') throw fieldsResult.reason
    const matched = matchJobCustomFields(fieldsResult.value, {
      jobName: loaded.job.community,
      jobNumber: loaded.job.code,
    })
    customFields = matched.fields
    warnings.push(...matched.warnings)
  } catch (error) {
    warnings.push(`The QuickBooks custom fields could not be read: ${(error as Error).message}`)
  }

  const itemId = session.itemId
  const build = (withPos: boolean) => buildQuickbooksInvoicePayload({
    customerId: customer.customerId,
    itemId,
    txnDate,
    dueDate: dueDateFor(txnDate, loaded.paymentTermsDays),
    docNumber: typedNumber ?? undefined,
    // The Package number stays in the private note so the two can be matched.
    privateNote: `ValtrimBilling ${loaded.packageNumber}`,
    customFields,
    ...mapped,
    difference,
    printPoNumbers: withPos,
  })
  const payload = build(printPoNumbers)
  if (printPoNumbers && !printsPoNumbers(payload)) {
    warnings.push('No uploaded Purchase Order is behind the Options of this Package, so the invoice names none.')
  }

  if (dryRun) {
    const withPos = build(true)
    return {
      dryRun: true,
      environment,
      customer,
      invoice: payload,
      numberCheck,
      packageNet: mapped.expectedNetAmount,
      differenceLimit: differenceLimit(mapped.expectedNetAmount),
      poLines: printsPoNumbers(withPos) ? withPos.Line : null,
      optionsWithoutPo: optionsWithoutPo(loaded.source.optionLines ?? []),
      warnings,
    }
  }

  if (numberCheck.inDatabase) throw new QuickbooksSyncConflictError('NUMBER_IN_USE')
  if (numberCheck.inQuickbooks) {
    throw new QuickbooksInvoiceError(
      'NUMBER_IN_USE',
      `Invoice number ${typedNumber} already exists in QuickBooks ${label}. Choose another number.`,
    )
  }

  if (customer.source === 'quickbooks') {
    await deps.saveCustomerMapping(loaded.builder.id, session.environment, {
      customerId: customer.customerId,
      displayName: customer.displayName,
    })
  }

  const claim = await timer.time('claim', () =>
    deps.claim(packageId, session.environment, session.realmId, typedNumber as string))
  if (!claim.claimed) throw new QuickbooksSyncConflictError(claim.reason, claim.environment ?? null)

  // After an attempt that may have reached QuickBooks the number is fixed to the
  // one it used; the claim says which.
  const sendPayload: QuickbooksInvoicePayload = { ...payload, DocNumber: claim.invoiceNumber }

  let created: CreatedQuickbooksInvoice
  try {
    created = await timer.time('create_invoice', () => deps.createInvoice(api, sendPayload, claim.requestId))
  } catch (error) {
    const definite = error instanceof QuickbooksApiError ? error.definite : false
    await deps.fail(packageId, (error as Error).message, !definite)
    throw error
  }

  try {
    await timer.time('complete', () => deps.complete(packageId, created, sendPayload, difference))
  } catch (error) {
    // The invoice exists in QuickBooks; keep the request id so a retry gets it back.
    await deps.fail(
      packageId,
      `QuickBooks created invoice ${created.id}, but saving it failed: ${(error as Error).message}`,
      true,
    )
    throw error
  }

  // The invoice is the money record and is already saved: a PDF that cannot be
  // stored is reported, never allowed to undo or fail the invoice.
  try {
    await timer.time('save_pdf', () =>
      deps.saveInvoicePdf(api, {
        packageId,
        invoiceId: created.id,
        documentNumber: created.docNumber ?? claim.invoiceNumber,
      }))
  } catch (error) {
    warnings.push(
      `The invoice was created, but its PDF could not be saved: ${(error as Error).message} `
        + 'Use "Save PDF" on the Package to try again.',
    )
  }

  return {
    dryRun: false,
    environment,
    invoiceId: created.id,
    invoiceNumber: claim.invoiceNumber,
    docNumber: created.docNumber,
    totalAmount: created.totalAmount,
    customer,
    difference,
    warnings,
  }
}
