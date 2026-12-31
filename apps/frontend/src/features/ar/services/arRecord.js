// The checks as the page works with them, and what each of their lines pays, in words.

import { partLabel, toCents } from '../utils/arLedger.js'

export const CHECK_COLUMNS = '*, files:ar_check_files(id, storage_path, original_name, mime_type, size_bytes), lines:ar_check_lines(*)'

const number = (value) => (value === null || value === undefined ? null : Number(value))

export function toCheck(row) {
  return {
    id: row.id, builderId: row.builder_id, checkNumber: row.check_number ?? '', checkDate: row.check_date ?? '', receivedOn: row.received_on ?? '',
    amount: number(row.amount), payer: row.payer ?? '', notes: row.notes ?? '', status: row.status, inQuickbooks: row.in_quickbooks,
    readStatus: row.read_status, readError: row.read_error, reading: row.reading, updatedAt: row.updated_at, createdAt: row.created_at,
    appliedAt: row.applied_at, voidReason: row.void_reason,
    files: (row.files ?? []).map((file) => ({ id: file.id, path: file.storage_path, name: file.original_name, mimeType: file.mime_type }))
      .sort((a, b) => a.id - b.id),
    lines: (row.lines ?? []).map((line) => ({
      key: `saved-${line.id}`, position: line.position, printed: line.printed ?? '', kind: line.kind, jobId: line.job_id, phaseId: line.phase_id,
      lotId: line.lot_id, draw: line.draw_number, event: line.event_type, packageId: line.package_id, changeOrderId: line.change_order_id,
      amount: Number(line.amount),
    })).sort((a, b) => a.position - b.position),
  }
}

/** The state of a check in the list: { value, label, color }. */
export function checkState(check) {
  if (check.status === 'APPLIED') return { value: 'APPLIED', label: 'Applied', color: 'success' }
  if (check.status === 'VOIDED') return { value: 'VOIDED', label: 'Voided', color: 'default' }
  if (check.readStatus === 'READING') return { value: 'READING', label: 'Reading…', color: 'info' }
  if (check.readStatus === 'FAILED') return { value: 'FAILED', label: 'Not read', color: 'error' }
  return { value: 'DRAFT', label: 'To review', color: 'warning' }
}

/** What valtrim.save_ar_check takes for each line. */
export const toSavedLine = (line) => ({
  printed: line.printed, kind: line.kind, jobId: line.jobId, phaseId: line.phaseId, lotId: line.lotId, drawNumber: line.draw,
  eventType: line.event, packageId: line.packageId, changeOrderId: line.changeOrderId, amount: Number(line.amount),
})

/** What a line pays, in two short texts. */
export function describeTarget(ledger, line) {
  const job = ledger.jobById.get(line.jobId)
  const phase = ledger.phaseById.get(line.phaseId)
  const lot = ledger.lotById.get(line.lotId)
  const invoice = ledger.packageById.get(line.packageId)
  const order = ledger.orderById.get(line.changeOrderId)
  const place = [job && `${job.code} ${job.community}`, phase && `Phase ${phase.code}`]
  const billed = invoice && line.kind !== 'INVOICE' && (invoice.invoiced ? `Invoice ${invoice.invoiceNumber}` : 'Package not invoiced yet')
  if (line.kind === 'UNASSIGNED') return { title: 'No place yet', detail: 'Choose what it pays' }
  if (line.kind === 'INVOICE') {
    return invoice
      ? { title: invoice.invoiced ? `Invoice ${invoice.invoiceNumber}` : 'Package not invoiced yet', detail: place.filter(Boolean).join(' · ') }
      : { title: 'Invoice no longer in Valtrim', detail: place.filter(Boolean).join(' · ') }
  }
  if (line.kind === 'PHASE') return { title: `Phase ${phase?.code ?? ''}, no Lot`, detail: place[0] ?? '' }
  const label = partLabel({ kind: line.kind, draw: line.draw, event: line.event, changeOrderNumber: order?.number })
  return {
    title: lot ? `Lot ${lot.number} · ${label}` : label,
    detail: [...place, billed || (line.kind !== 'CHANGE_ORDER' && 'Not invoiced')].filter(Boolean).join(' · '),
  }
}

const targetKey = (line) => [line.kind, line.lotId, line.draw, line.event, line.changeOrderId,
  line.kind === 'INVOICE' ? line.packageId : '', line.kind === 'PHASE' ? line.phaseId : ''].join('|')

/** The parts of the ledger a line pays. */
export const targetParts = (ledger, line) => (line.kind === 'CHANGE_ORDER'
  ? (ledger.orderById.get(line.changeOrderId)?.parts ?? []).filter((part) => !line.lotId || part.lotId === line.lotId)
  : (ledger.lotById.get(line.lotId)?.parts ?? []).filter((part) => part.kind === line.kind && part.draw === line.draw && part.event === line.event))

/** What the target of a line owes in cents, before this check; null when nobody can say (money with no Lot). */
export function owedOf(ledger, line) {
  if (line.kind === 'INVOICE') return ledger.packageById.get(line.packageId)?.left ?? null
  if (line.kind === 'PHASE' || line.kind === 'UNASSIGNED') return null
  return targetParts(ledger, line).reduce((sum, part) => sum + (part.settles ? part.covers - part.received - part.removed : part.left), 0)
}

/** For each line: what its target owes and what stays missing once the whole check is applied (cents). */
export function lineBalances(ledger, lines) {
  const paid = new Map()
  for (const line of lines) paid.set(targetKey(line), (paid.get(targetKey(line)) ?? 0) + toCents(line.amount))
  return lines.map((line) => {
    const owed = owedOf(ledger, line)
    return { owed, after: owed === null ? null : owed - paid.get(targetKey(line)) }
  })
}

export function checkTotals(amount, lines) {
  const total = toCents(amount)
  const assigned = lines.filter((line) => line.kind !== 'UNASSIGNED').reduce((sum, line) => sum + toCents(line.amount), 0)
  return { total, assigned, rest: total - assigned }
}

/** An amount as somebody types it: "$1,234.50" → 1234.5; null when it is not one. */
export function parseAmount(text) {
  const clean = String(text ?? '').replace(/[$,\s]/g, '')
  return /^-?(\d+(\.\d{1,2})?|\.\d{1,2})$/.test(clean) ? Number(clean) : null
}

export const PART_STATE = {
  PAID: { label: 'Paid', color: 'success' },
  REMOVED: { label: 'Difference removed', color: 'default' },
  SHORT: { label: 'Paid short', color: 'error' },
  OVER: { label: 'Paid over', color: 'warning' },
  INVOICED: { label: 'Invoiced, not paid', color: 'info' },
  IN_PACKAGE: { label: 'In a Draft Package', color: 'default' },
  TO_BILL: { label: 'Not invoiced', color: 'default' },
  WAITING: { label: 'Pays a difference', color: 'default' },
  IN_PROGRESS: { label: 'In progress', color: 'default' },
  EMPTY: { label: 'No prices', color: 'default' },
}
