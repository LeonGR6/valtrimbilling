// Orders the builder changed or cancelled in Hyphen, and what they touch here. Pure: no I/O
// (tests/hyphen-changes.test.mjs). A date change is not here: the Calendar proposes it.

import { eventOfTask } from './hyphenTask.js'

export const CHANGE_KINDS = { calendar: 'CALENDAR_CHANGE', billing: 'BILLING_CHANGE' }

export function toOrderChange(row) {
  const eventType = eventOfTask(row.task_name)
  return {
    key: `${row.order_id}|${row.last_message_id}`,
    orderId: Number(row.order_id),
    poNumber: row.po_number ?? '',
    cancelled: row.status === 'CANCELLED',
    eventType,
    total: Number(row.order_total ?? 0),
    originalTotal: Number(row.original_total ?? 0),
    builderId: row.builder_id,
    jobId: row.job_id,
    jobCode: row.job_code,
    community: row.community,
    lotNumber: row.lot_number,
    phaseId: row.phase_id,
    dates: (row.events ?? []).filter((event) => event.type === eventType).map((event) => event.date).sort(),
    packages: (row.packages ?? []).filter((entry) => entry.event === eventType)
      .map((entry) => ({ id: entry.id, number: entry.number, status: entry.status, phaseId: entry.phase_id })),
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

/** "The builder cancelled PO 1." / "The builder changed PO 1 from $100.00 to $120.00." */
export function describeChange(change, money) {
  if (change.cancelled) return `The builder cancelled PO ${change.poNumber}.`
  if (Math.round(change.total * 100) === Math.round(change.originalTotal * 100)) {
    return `The builder changed the lines of PO ${change.poNumber}. The total is the same: ${money(change.total)}.`
  }
  return `The builder changed PO ${change.poNumber} from ${money(change.originalTotal)} to ${money(change.total)}.`
}
