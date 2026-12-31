// Orders the builder changed or cancelled in Hyphen, and what they touch here. Pure: no I/O
// (tests/hyphen-changes.test.mjs). A date change is not here: the Calendar proposes it.

import { eventOfTask } from './hyphenTask.js'

export const CHANGE_KINDS = { calendar: 'CALENDAR_CHANGE', billing: 'BILLING_CHANGE' }

/** "CODE_CODE: Door Hardware" → "Door Hardware"; a name without its code stays as the builder wrote it. */
export const optionName = (value) => String(value ?? '').replace(/^([^_:\s]+)_\1:\s*/u, '').replace(/^_+/u, '').replace(/\s+/gu, ' ').trim()

const toPackage = (entry) => ({ id: entry.id, number: entry.number, status: entry.status, phaseId: entry.phase_id })

export function toOrderChange(row) {
  const eventType = eventOfTask(row.task_name)
  const cancelledOptions = (row.cancelled_options ?? [])
    .map((option) => ({
      name: optionName(option.description), onLot: Boolean(option.on_lot),
      // Without its code it cannot be looked for on the Packages.
      billed: option.code ? (option.packages ?? []).length > 0 : null,
    }))
  // Where a cancelled Option was billed says more than where the rest of its order was.
  const billedOptions = new Map((row.cancelled_options ?? []).flatMap((option) => option.packages ?? [])
    .map((entry) => [entry.id, toPackage(entry)]))
  return {
    key: `${row.order_id}|${row.last_message_id}`,
    orderId: Number(row.order_id),
    poNumber: row.po_number ?? '',
    cancelled: row.status === 'CANCELLED',
    eventType,
    total: Number(row.order_total ?? 0),
    // Null when the original order never came to Valtrim.
    originalTotal: row.original_total == null ? null : Number(row.original_total),
    cancelledOptions,
    builderId: row.builder_id,
    jobId: row.job_id,
    jobCode: row.job_code,
    community: row.community,
    lotNumber: row.lot_number,
    phaseId: row.phase_id,
    dates: (row.events ?? []).filter((event) => event.type === eventType).map((event) => event.date).sort(),
    packages: billedOptions.size > 0 ? [...billedOptions.values()]
      : (row.packages ?? []).filter((entry) => entry.event === eventType).map(toPackage),
    seen: row.seen ?? [],
  }
}

/**
 * The changes one area has to look at. 'calendar': work still scheduled, today or later. 'billing': work already on
 * a Package. Each area marks its own as seen, and a newer message of the order brings it back.
 */
export function changesFor(area, changes, today) {
  const kind = CHANGE_KINDS[area]
  return changes.filter((change) => !change.seen.includes(kind) && (area === 'calendar'
    ? change.dates.some((date) => date >= today)
    : change.packages.length > 0))
}

/** What goes before the Packages of a change: an Option that was never billed must not read as if it was. */
export function packagesLead({ cancelledOptions = [] }) {
  if (cancelledOptions.length === 0) return 'It is already on'
  if (cancelledOptions.every((option) => option.billed)) return 'Billed on'
  const names = cancelledOptions.filter((option) => option.billed).map((option) => option.name)
  if (names.length > 0) return `${inWords(names)} billed on`
  return `${cancelledOptions.every((option) => option.billed === false) ? 'Not billed as an Option. ' : ''}The work of this order is on`
}

const inWords = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)

/**
 * "The builder cancelled PO 1." / "The builder changed PO 1 from $100.00 to $120.00." / "The builder cancelled Door
 * Hardware on PO 1. The PO total is still $100.00. It is still on this Lot in Valtrim."
 */
export function describeChange(change, money) {
  if (change.cancelled) return `The builder cancelled PO ${change.poNumber}.`
  const known = change.originalTotal !== null
  const same = known && Math.round(change.total * 100) === Math.round(change.originalTotal * 100)
  const options = change.cancelledOptions ?? []
  if (options.length > 0) {
    const left = options.filter((option) => option.onLot)
    return [
      `The builder cancelled ${inWords(options.map((option) => option.name))} on PO ${change.poNumber}.`,
      same ? `The PO total is still ${money(change.total)}.`
        : known ? `The PO total went from ${money(change.originalTotal)} to ${money(change.total)}.` : `The PO total is now ${money(change.total)}.`,
      left.length > 0 && `${options.length === 1 ? 'It' : inWords(left.map((option) => option.name))} ${left.length === 1 ? 'is' : 'are'} still on this Lot in Valtrim.`,
    ].filter(Boolean).join(' ')
  }
  if (!known) return `The builder changed the lines of PO ${change.poNumber}. Its total is now ${money(change.total)}.`
  if (same) return `The builder changed the lines of PO ${change.poNumber}. The total is the same: ${money(change.total)}.`
  return `The builder changed PO ${change.poNumber} from ${money(change.originalTotal)} to ${money(change.total)}.`
}
