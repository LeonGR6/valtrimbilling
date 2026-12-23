// A Draw Package next to the builder's POs that Hyphen sent for the same Lots. Pure: no I/O
// (tests/hyphen-package-check.test.mjs).
//
// One Hyphen order is one task of one Lot, and one task is one Calendar event of our Draws: the Lot and the event tie
// them. The order's total is what the builder will pay for that Lot, with the Options it lists.

import { extraKind } from '../../change-orders/utils/hyphenExtras.js'
import { eventOfTask } from '../../hyphen-orders/services/hyphenTask.js'
import { formatCurrency } from './drawInvoiceFormatters.js'
import { DIFFERENCE_REASON_MAX, differenceLimit } from './invoiceDifference.js'

const cents = (value) => Math.round((Number(value) || 0) * 100)
const money = (value) => value / 100

/** One order as the comparison reads it, from valtrim.spconnect_draw_orders(). */
export function toDrawOrder(row) {
  return {
    orderId: Number(row.order_id),
    poNumber: row.po_number ?? '',
    type: row.order_type ?? null,
    eventType: eventOfTask(row.task_name),
    lotId: Number(row.lot_id),
    total: Number(row.order_total),
    optionsTotal: Number(row.options_total ?? 0),
    lines: Array.isArray(row.lines) ? row.lines.map((line) => line ?? '') : [],
  }
}

const drawNumberOf = (drawIndex) => (drawIndex == null ? null : Number(drawIndex) + 1)

/** What a saved Package bills: { lines: [{ lotId, lotNumber, drawNumber, eventType, amount }], options: [{ lotId, amount }], other }. */
export function savedPackageLines(record) {
  const drawLines = record?.persistedDrawLines ?? []
  return {
    lines: [
      ...drawLines.filter((line) => !line.isUtilityBuilding)
        .map((line) => ({ ...line, amount: money(cents(line.baseDrawAmount) + cents(line.hardwareAmount)) })),
      ...(record?.persistedHardwareLines ?? []).map((line) => ({ ...line, amount: line.hardwareAmount })),
    ].map(({ lotId, lotNumber, drawIndex, eventType, amount }) => (
      { lotId, lotNumber, drawNumber: drawNumberOf(drawIndex), eventType, amount }
    )),
    options: (record?.persistedOptionLines ?? []).map(({ lotId, price }) => ({ lotId, amount: price })),
    // Utility rows and collected price changes have no PO of a Lot.
    other: drawLines.some((line) => line.isUtilityBuilding)
      || (record?.persistedUtilityLines ?? []).length > 0
      || (record?.priceAdjustment ?? null) !== null,
  }
}

/** The same for a Package being made: its Lot / Draw cells and what `summarizeDrawPackage` says of them. */
export function newPackageLines({ selections, summary, draws }) {
  const rows = new Map(summary.selectedRows.map((row) => [String(row.id), row]))
  const cells = selections.flatMap((selection) => {
    const row = rows.get(String(selection.lotId))
    if (!row || row.isUtilityBuilding) return []
    return [{
      lotId: row.id,
      lotNumber: row.lotNumber,
      drawNumber: drawNumberOf(selection.drawIndex),
      eventType: draws[selection.drawIndex]?.eventType ?? null,
      amount: row.drawAmounts?.[selection.drawIndex] ?? 0,
    }]
  })
  const hardware = summary.hardwareIsDue
    ? summary.hardwareRows.filter((row) => row.chargeHardware !== false).map((row) => ({
        lotId: row.lotId,
        lotNumber: row.lotNumber,
        drawNumber: drawNumberOf(row.drawIndex),
        eventType: row.hardwareEventType ?? draws[row.drawIndex]?.eventType ?? null,
        amount: row.hardwareAmount,
      }))
    : []
  return {
    lines: [...cells, ...hardware],
    options: summary.optionRows.map(({ lotId, price }) => ({ lotId, amount: price })),
    other: summary.utilityCount > 0,
  }
}

/**
 * The Package against the POs, Lot by Lot; null when Hyphen sent nothing for it.
 *
 * `complete` is true when every amount of the Package has its PO: only then does the total of the POs say what the
 * invoice should be. An event shared by two Draws of the Setup is not compared: one PO would cover both.
 */
export function compareWithHyphen({ lines, options, other = false }, orders, draws = []) {
  const shared = new Set(['EXT', 'DM', 'HW'].filter((event) => draws.filter((draw) => draw.eventType === event).length > 1))
  const byLotEvent = new Map()
  for (const order of orders) {
    // Extras are billed on their own Extra / CO.
    if (!order.eventType || extraKind({ ...order, hasOriginal: true })) continue
    const key = `${order.lotId}|${order.eventType}`
    byLotEvent.set(key, [...(byLotEvent.get(key) ?? []), order])
  }

  const lots = new Map()
  for (const line of lines) {
    const lot = lots.get(line.lotId) ?? { lotId: line.lotId, lotNumber: line.lotNumber, events: new Set(), appBase: 0, appOptions: 0 }
    lot.events.add(line.eventType)
    lot.appBase += cents(line.amount)
    lots.set(line.lotId, lot)
  }
  for (const option of options) {
    const lot = lots.get(option.lotId)
    if (lot) lot.appOptions += cents(option.amount)
  }

  const compared = [...lots.values()].map((lot) => {
    const found = [...lot.events].map((event) => (shared.has(event) ? [] : byLotEvent.get(`${lot.lotId}|${event}`) ?? []))
    const pos = found.flat()
    const hyphen = pos.reduce((sum, order) => sum + cents(order.total), 0)
    const hyphenOptions = pos.reduce((sum, order) => sum + cents(order.optionsTotal), 0)
    const app = lot.appBase + lot.appOptions
    return {
      lotId: lot.lotId,
      lotNumber: lot.lotNumber,
      hasPo: found.every((ordersOfEvent) => ordersOfEvent.length > 0),
      poNumbers: [...new Set(pos.map((order) => order.poNumber).filter(Boolean))],
      app: money(app),
      hyphen: money(hyphen),
      difference: money(hyphen - app),
      planDifference: money(hyphen - hyphenOptions - lot.appBase),
      optionsDifference: money(hyphenOptions - lot.appOptions),
    }
  }).sort((left, right) => String(left.lotNumber).localeCompare(String(right.lotNumber), 'en', { numeric: true }))

  const withPo = compared.filter((lot) => lot.hasPo)
  if (withPo.length === 0) return null
  const sum = (field) => money(withPo.reduce((total, lot) => total + cents(lot[field]), 0))
  // Options of a Lot that has no Draw in this Package have no PO to compare with.
  const strayOptions = options.some((option) => !lots.has(option.lotId))
  return {
    lots: compared,
    missing: compared.filter((lot) => !lot.hasPo).map((lot) => lot.lotNumber),
    complete: withPo.length === compared.length && !other && !strayOptions,
    app: sum('app'),
    hyphen: sum('hyphen'),
    difference: sum('difference'),
    planDifference: sum('planDifference'),
    optionsDifference: sum('optionsDifference'),
    poNumbers: [...new Set(withPo.flatMap((lot) => lot.poNumbers))],
  }
}

/**
 * The difference line that brings the invoice to what the POs say: { amount, reason }, or null. A person still
 * confirms the invoice. Nothing is offered when a PO is missing, when the Package holds back Retention or WRAP (the
 * PO is before them), or when it would take off more than an invoice allows.
 */
export function suggestedDifference(check, invoice) {
  if (!check?.complete || !invoice || cents(check.difference) === 0) return null
  if (cents(invoice.grossAmount) !== cents(invoice.netAmount) || cents(invoice.netAmount) !== cents(check.app)) return null
  if (check.difference < 0 && cents(-check.difference) > cents(differenceLimit(invoice.netAmount))) return null
  return {
    amount: check.difference,
    reason: `The builder's POs in Hyphen add up to ${formatCurrency(check.hyphen)}: ${check.poNumbers.join(', ')}.`
      .slice(0, DIFFERENCE_REASON_MAX),
  }
}
