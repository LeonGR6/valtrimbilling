// Pure builder for the QuickBooks Online Invoice payload of a Package.
//
// No network, no database: it receives already-normalised charges and returns
// the JSON accepted by `POST /v3/company/{realmId}/invoice`. Every line uses the
// same Product/Service (Material Installation & Supply), Qty 1 and Rate equal to
// Amount. Draw/Options/Hardware/Utility lines carry the GROSS amount; Retention
// and Wrap are separate negative lines so the invoice total equals the Package
// net amount. A Price Adjustment Package has PRICE_ADJUSTMENT lines instead: the
// gross price difference of the Package it comes from, which may be negative (a
// credit that the other lines of the same invoice outweigh). A Draw Package that carries price
// differences adds one PRICE_CHANGE line for each, named after its Phase, Lot and Draw. A Package that
// invoices an Extra / Change Order has CHANGE_ORDER lines, already described by
// quickbooksChangeOrderLines.ts, kept in the order they come.
//
// When a person asks for it, the OPTIONS lines also name the Builder's Purchase Orders behind their Options
// (read from the PDFs uploaded to the Job), on rows of their own under the scope:
//
//   PHASE 4 BUILDING 6 LOTS #29-30
//   OPTIONS
//   PO #0424004D29-13325-1 (LOT #29)
//   PO #0424004D30-13325-1, 0806004D30-13325-4 (LOT #30)

import type { InvoiceCustomField } from './quickbooksCustomFields.ts'
import {
  cleanDifferenceDescription,
  differenceProblem,
  type InvoiceDifference,
} from './quickbooksInvoiceDifference.ts'

export type InvoiceLineFormat = 'LOT_SCOPE' | 'BUILDING_SCOPE'

export type PackageChargeKind =
  | 'DRAW'
  | 'HARDWARE'
  | 'OPTIONS'
  | 'UTILITY'
  | 'PRICE_ADJUSTMENT'
  | 'PRICE_CHANGE'
  | 'CHANGE_ORDER'

export interface PackageCharge {
  phaseCode: string
  /** For UTILITY charges this is the Utility row label (e.g. "Utility 1"). */
  lotNumber: string
  building?: string | null
  kind: PackageChargeKind
  /** Required for DRAW charges; rendered as "DRAW 3". */
  drawNumber?: number
  /** Overrides the default scope text (e.g. a utility or hardware event). */
  scopeLabel?: string
  /** A PRICE_CHANGE line names its Lot as "LOT 2" unless this says otherwise (a Utility row). */
  lotLabel?: string
  /** Gross amount in dollars. Negative only for a credit (a price difference, a credit of a Change Order). */
  amount: number
  /** A CHANGE_ORDER line comes described; it is used as it is. */
  description?: string
  /** The place of a CHANGE_ORDER line among the others. */
  sequence?: number
  /** The Purchase Orders behind an OPTIONS charge, printed only with `printPoNumbers`. */
  poNumbers?: string[]
}

export interface QuickbooksInvoiceInput {
  customerId: string
  itemId: string
  txnDate: string
  dueDate?: string | null
  docNumber?: string | null
  privateNote?: string | null
  /** Optional QuickBooks TaxCode id (e.g. "NON"). Omitted from the payload when unset. */
  taxCodeId?: string | null
  /** Text custom fields of the invoice (e.g. Job Name, Job #). */
  customFields?: InvoiceCustomField[]
  invoiceLineFormat: InvoiceLineFormat
  charges: PackageCharge[]
  /** Package totals as positive magnitudes; they are sent as negative lines. */
  retentionAmount?: number
  wrapAmount?: number
  /** Package net amount. The built lines must add up to exactly this (plus the difference, if any). */
  expectedNetAmount: number
  /**
   * One manual line to cover a gap between the Package and what the Builder requires. It is the only
   * thing allowed to move the total away from the Package net, and only within the limit for the size
   * of the invoice (see quickbooksInvoiceDifference.ts).
   */
  difference?: InvoiceDifference | null
  /** Names the Purchase Orders of the charges on their lines. Amounts and lines stay the same. */
  printPoNumbers?: boolean
}

export interface QuickbooksInvoiceLine {
  Amount: number
  DetailType: 'SalesItemLineDetail'
  Description: string
  SalesItemLineDetail: {
    ItemRef: { value: string }
    Qty: 1
    UnitPrice: number
    TaxCodeRef?: { value: string }
  }
}

export interface QuickbooksInvoiceCustomField {
  DefinitionId: string
  Name: string
  Type: 'StringType'
  StringValue: string
}

export interface QuickbooksInvoicePayload {
  CustomerRef: { value: string }
  TxnDate: string
  DueDate?: string
  DocNumber?: string
  PrivateNote?: string
  CustomField?: QuickbooksInvoiceCustomField[]
  Line: QuickbooksInvoiceLine[]
}

export type QuickbooksInvoiceErrorCode =
  | 'INVALID_INPUT'
  | 'NO_LINES'
  | 'TOTAL_MISMATCH'
  | 'DIFFERENCE_TOO_LARGE'
  | 'UNSUPPORTED_PACKAGE'
  | 'PRODUCT_MISSING'
  | 'NUMBER_IN_USE'

export class QuickbooksInvoiceError extends Error {
  readonly code: QuickbooksInvoiceErrorCode

  constructor(code: QuickbooksInvoiceErrorCode, message: string) {
    super(message)
    this.name = 'QuickbooksInvoiceError'
    this.code = code
  }
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u
// QuickBooks Online limits DocNumber to 21 characters.
const DOC_NUMBER_MAX_LENGTH = 21
// ... and the Description of a line to 4000.
const DESCRIPTION_MAX_LENGTH = 4000
const KIND_RANK: Record<PackageChargeKind, number> = {
  DRAW: 0,
  HARDWARE: 1,
  OPTIONS: 2,
  UTILITY: 3,
  PRICE_ADJUSTMENT: 4,
  PRICE_CHANGE: 5,
  CHANGE_ORDER: 6,
}

const naturalCompare = (left: string, right: string) =>
  left.localeCompare(right, 'en', { numeric: true, sensitivity: 'base' })

function toCents(amount: number, field: string) {
  if (!Number.isFinite(amount)) {
    throw new QuickbooksInvoiceError('INVALID_INPUT', `${field} must be a number.`)
  }
  return Math.round(amount * 100)
}

function fromCents(cents: number) {
  return cents / 100
}

function requireText(value: string | null | undefined, field: string) {
  const text = value?.trim()
  if (!text) {
    throw new QuickbooksInvoiceError('INVALID_INPUT', `${field} is required.`)
  }
  return text
}

function requireDate(value: string, field: string) {
  if (!DATE_PATTERN.test(value)) {
    throw new QuickbooksInvoiceError('INVALID_INPUT', `${field} must be YYYY-MM-DD.`)
  }
  return value
}

function phaseText(phaseCode: string) {
  const code = phaseCode.trim().replace(/^phase\s+/iu, '')
  return `PHASE ${code}`.toUpperCase()
}

const WHOLE_LOT = /^\d+$/u
// 12 and 12.1 are different, related Lots.
const NUMBERED_LOT = /^\d+(?:\.\d+)?$/u

/**
 * "97, 98, 99, 102, 12A" -> "97-99, 102, 12A". Only whole Lots run together: 12, 12.1 and 13
 * stay "12, 12.1, 13", because "12-13" would hide the Lot between them.
 */
export function formatLotRanges(lotNumbers: string[]) {
  const unique = [...new Set(lotNumbers.map((lot) => lot.trim()))]
  const numeric = unique
    .filter((lot) => NUMBERED_LOT.test(lot))
    .map((lot) => ({ lot, value: Number(lot) }))
    .sort((left, right) => left.value - right.value || naturalCompare(left.lot, right.lot))
  const other = unique.filter((lot) => !NUMBERED_LOT.test(lot)).sort(naturalCompare)
  // A whole Lot is written as a number ("06" is 6); a decimal Lot keeps the text it has.
  const written = (entry: { lot: string; value: number }) =>
    WHOLE_LOT.test(entry.lot) ? `${entry.value}` : entry.lot

  const parts: string[] = []
  for (let index = 0; index < numeric.length;) {
    let end = index
    while (
      end + 1 < numeric.length &&
      WHOLE_LOT.test(numeric[end].lot) && WHOLE_LOT.test(numeric[end + 1].lot) &&
      numeric[end + 1].value === numeric[end].value + 1
    ) end += 1
    parts.push(end > index ? `${written(numeric[index])}-${written(numeric[end])}` : written(numeric[index]))
    index = end + 1
  }
  return [...parts, ...other].join(', ')
}

function scopeText(charge: PackageCharge) {
  if (charge.scopeLabel?.trim()) return charge.scopeLabel.trim().toUpperCase()
  if (charge.kind === 'DRAW') {
    if (!Number.isInteger(charge.drawNumber)) {
      throw new QuickbooksInvoiceError(
        'INVALID_INPUT',
        `Lot ${charge.lotNumber}: a DRAW charge needs a drawNumber.`,
      )
    }
    return `DRAW ${charge.drawNumber}`
  }
  return charge.kind.replaceAll('_', ' ')
}

interface LineGroup {
  phaseCode: string
  building: string | null
  kind: PackageChargeKind
  drawNumber: number
  scope: string
  lotLabel: string | null
  lots: string[]
  cents: number
  description: string | null
  sequence: number
  /** The Purchase Orders of each Lot of the line. */
  pos: { lot: string; numbers: string[] }[]
}

function groupCharges(charges: PackageCharge[], format: InvoiceLineFormat) {
  const groups = new Map<string, LineGroup>()

  for (const charge of charges) {
    const cents = toCents(charge.amount, `Lot ${charge.lotNumber} amount`)
    if (cents === 0) continue

    // A line of a Change Order comes described and stays on its own.
    if (charge.kind === 'CHANGE_ORDER') {
      const description = requireText(charge.description, 'description')
      const sequence = charge.sequence ?? groups.size
      groups.set(`CHANGE_ORDER|${sequence}`, {
        phaseCode: '',
        building: null,
        kind: 'CHANGE_ORDER',
        drawNumber: 0,
        scope: '',
        lotLabel: null,
        lots: [],
        cents,
        description,
        sequence,
        pos: [],
      })
      continue
    }

    // Utility rows are not lots in a building: they always get a line of their own.
    // A Phase without a building has nothing to split by, so its lots are grouped by
    // Phase, like the other Phases of a Builder that bills one line per Phase.
    const building = charge.building?.trim() || null
    const byBuilding = format === 'BUILDING_SCOPE' && charge.kind !== 'UTILITY' && building !== null

    const scope = scopeText(charge)
    const key = [
      charge.phaseCode.trim(),
      byBuilding ? building : '',
      charge.kind,
      scope,
      charge.kind === 'UTILITY' || charge.kind === 'PRICE_CHANGE' ? charge.lotNumber.trim() : '',
    ].join('|')
    const group = groups.get(key) ?? {
      phaseCode: charge.phaseCode.trim(),
      building: byBuilding ? building : null,
      kind: charge.kind,
      drawNumber: charge.drawNumber ?? 0,
      scope,
      lotLabel: charge.lotLabel?.trim() || null,
      lots: [],
      cents: 0,
      description: null,
      sequence: 0,
      pos: [],
    }
    group.lots.push(charge.lotNumber)
    if (charge.poNumbers?.length) group.pos.push({ lot: charge.lotNumber, numbers: charge.poNumbers })
    group.cents += cents
    groups.set(key, group)
  }

  // A group whose charges cancel out has nothing to invoice.
  return [...groups.values()].filter((group) => group.cents !== 0).sort(
    (left, right) =>
      naturalCompare(left.phaseCode, right.phaseCode)
      || Number(left.kind === 'UTILITY') - Number(right.kind === 'UTILITY')
      || naturalCompare(left.building ?? '', right.building ?? '')
      || KIND_RANK[left.kind] - KIND_RANK[right.kind]
      || (left.kind === 'CHANGE_ORDER' ? left.sequence - right.sequence : 0)
      // The rows of price differences follow the Lots, each with its own line.
      || (left.kind === 'PRICE_CHANGE' ? naturalCompare(left.lots[0], right.lots[0]) : 0)
      || left.drawNumber - right.drawNumber
      || naturalCompare(left.scope, right.scope),
  )
}

function describe(group: LineGroup) {
  if (group.kind === 'CHANGE_ORDER' && group.description) return group.description
  // One line for each difference, in a single row: "PRICE ADJUSTMENT PHASE MODELS LOT 2 · DRAW 1".
  if (group.kind === 'PRICE_CHANGE') {
    const building = group.building && !group.lotLabel ? `BUILDING ${group.building.toUpperCase()} ` : ''
    const lot = group.lotLabel ? group.lotLabel.toUpperCase() : `LOT ${group.lots[0].trim()}`
    return `PRICE ADJUSTMENT ${phaseText(group.phaseCode)} ${building}${lot} · ${group.scope}`
  }
  if (group.kind === 'UTILITY') {
    return `${phaseText(group.phaseCode)} ${group.lots[0].trim().toUpperCase()}\n${group.scope}`
  }
  // The lots are always named, also on a line that groups a whole building.
  const lots = `${new Set(group.lots).size > 1 ? 'LOTS' : 'LOT'} #${formatLotRanges(group.lots)}`
  const place = group.building ? `BUILDING ${group.building.toUpperCase()} ${lots}` : lots
  return `${phaseText(group.phaseCode)} ${place}\n${group.scope}`
}

const PO_ROW = 'PO #'

/**
 * The description of a line with a row for each set of Purchase Orders. The Lots are named only when the line
 * has several; the ones with the same Purchase Orders share a row. What does not fit in QuickBooks is counted.
 */
function withPoNumbers(description: string, group: LineGroup) {
  const lotsByPos = new Map<string, string[]>()
  for (const { lot, numbers } of group.pos) {
    const key = [...new Set(numbers)].join(', ')
    lotsByPos.set(key, [...(lotsByPos.get(key) ?? []), lot])
  }
  const severalLots = new Set(group.lots).size > 1
  const rows = [...lotsByPos.entries()]
    .sort(([, left], [, right]) => naturalCompare(left[0], right[0]))
    .map(([numbers, lots]) => {
      if (!severalLots) return `${PO_ROW}${numbers}`
      return `${PO_ROW}${numbers} (${new Set(lots).size > 1 ? 'LOTS' : 'LOT'} #${formatLotRanges(lots)})`
    })

  const all = [description, ...rows].join('\n')
  if (all.length <= DESCRIPTION_MAX_LENGTH) return all
  let text = description
  for (const [index, row] of rows.entries()) {
    const rest = `\nAND ${rows.length - index} MORE PO ROWS`
    if (`${text}\n${row}`.length + rest.length > DESCRIPTION_MAX_LENGTH) return `${text}${rest}`
    text = `${text}\n${row}`
  }
  return text
}

/** Whether an invoice was sent with the Purchase Orders on its lines, so an update keeps them. */
export function printsPoNumbers(payload: Pick<QuickbooksInvoicePayload, 'Line'> | null) {
  return (payload?.Line ?? []).some((line) => line.Description.includes(`\n${PO_ROW}`))
}

// QuickBooks limits an invoice number (DocNumber) to 21 characters.
const INVOICE_NUMBER_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.-]{0,20}$/u

/** The invoice number a person typed, trimmed, or an error that says what is wrong with it. */
export function parseInvoiceNumber(value: unknown) {
  const number = typeof value === 'string' ? value.trim() : ''
  if (!INVOICE_NUMBER_PATTERN.test(number)) {
    throw new QuickbooksInvoiceError(
      'INVALID_INPUT',
      'Enter an invoice number of up to 21 letters, numbers, dots or dashes.',
    )
  }
  return number
}

/** YYYY-MM-DD plus a number of days, computed in UTC so the host timezone cannot shift it. */
export function dueDateFor(txnDate: string, paymentTermsDays: number | null | undefined) {
  requireDate(txnDate, 'txnDate')
  if (paymentTermsDays == null) return undefined
  if (!Number.isInteger(paymentTermsDays) || paymentTermsDays < 0) {
    throw new QuickbooksInvoiceError('INVALID_INPUT', 'paymentTermsDays must be a whole number of days.')
  }
  const due = new Date(`${txnDate}T00:00:00Z`)
  due.setUTCDate(due.getUTCDate() + paymentTermsDays)
  return due.toISOString().slice(0, 10)
}

export function buildQuickbooksInvoicePayload(
  input: QuickbooksInvoiceInput,
): QuickbooksInvoicePayload {
  const customerId = requireText(input.customerId, 'customerId')
  const itemId = requireText(input.itemId, 'itemId')
  const txnDate = requireDate(input.txnDate, 'txnDate')
  const dueDate = input.dueDate ? requireDate(input.dueDate, 'dueDate') : undefined
  const docNumber = input.docNumber?.trim() || undefined
  if (docNumber && docNumber.length > DOC_NUMBER_MAX_LENGTH) {
    throw new QuickbooksInvoiceError(
      'INVALID_INPUT',
      `docNumber cannot exceed ${DOC_NUMBER_MAX_LENGTH} characters.`,
    )
  }
  const taxCodeId = input.taxCodeId?.trim() || undefined

  const retentionCents = toCents(input.retentionAmount ?? 0, 'retentionAmount')
  const wrapCents = toCents(input.wrapAmount ?? 0, 'wrapAmount')
  if (retentionCents < 0 || wrapCents < 0) {
    throw new QuickbooksInvoiceError(
      'INVALID_INPUT',
      'retentionAmount and wrapAmount are positive magnitudes; they are negated on the invoice.',
    )
  }

  const toLine = (description: string, cents: number): QuickbooksInvoiceLine => ({
    Amount: fromCents(cents),
    DetailType: 'SalesItemLineDetail',
    Description: description,
    SalesItemLineDetail: {
      ItemRef: { value: itemId },
      Qty: 1,
      UnitPrice: fromCents(cents),
      ...(taxCodeId ? { TaxCodeRef: { value: taxCodeId } } : {}),
    },
  })

  const lines = groupCharges(input.charges, input.invoiceLineFormat).map((group) =>
    toLine(input.printPoNumbers ? withPoNumbers(describe(group), group) : describe(group), group.cents)
  )
  if (retentionCents > 0) lines.push(toLine('RETENTION', -retentionCents))
  if (wrapCents > 0) lines.push(toLine('WRAP', -wrapCents))

  if (lines.length === 0) {
    throw new QuickbooksInvoiceError('NO_LINES', 'The package has nothing to invoice.')
  }

  // The difference line goes last, after the Package's own lines, and only within its limit.
  let differenceCents = 0
  if (input.difference) {
    const problem = differenceProblem(input.difference, input.expectedNetAmount)
    if (problem) {
      throw new QuickbooksInvoiceError(
        problem.code === 'TOO_LARGE' ? 'DIFFERENCE_TOO_LARGE' : 'INVALID_INPUT',
        problem.message,
      )
    }
    differenceCents = toCents(input.difference.amount, 'difference')
    lines.push(toLine(cleanDifferenceDescription(input.difference.description), differenceCents))
  }

  const totalCents = lines.reduce((sum, line) => sum + toCents(line.Amount, 'line'), 0)
  const expectedCents = toCents(input.expectedNetAmount, 'expectedNetAmount') + differenceCents
  if (totalCents !== expectedCents) {
    throw new QuickbooksInvoiceError(
      'TOTAL_MISMATCH',
      `Invoice lines add up to ${fromCents(totalCents).toFixed(2)} but the package net amount${
        differenceCents === 0 ? '' : ' with the difference'
      } is ${fromCents(expectedCents).toFixed(2)}.`,
    )
  }

  return {
    CustomerRef: { value: customerId },
    TxnDate: txnDate,
    ...(dueDate ? { DueDate: dueDate } : {}),
    ...(docNumber ? { DocNumber: docNumber } : {}),
    ...(input.privateNote?.trim() ? { PrivateNote: input.privateNote.trim() } : {}),
    ...(input.customFields?.length
      ? {
        CustomField: input.customFields.map(({ definitionId, name, value }) => ({
          DefinitionId: definitionId,
          Name: name,
          Type: 'StringType' as const,
          StringValue: value,
        })),
      }
      : {}),
    Line: lines,
  }
}
