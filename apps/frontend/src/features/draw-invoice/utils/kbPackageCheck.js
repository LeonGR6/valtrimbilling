// A Draw Package next to the orders of the KB Home portal, before it is invoiced. Pure: no I/O
// (tests/kb-package-check.test.mjs).
//
// KB Home sends one order per Lot and Draw, for whole dollars, with all the Options of the Lot inside one Draw. So each
// Lot / Draw the Package bills is compared with its order; nothing is corrected here, a person decides.

import { formatCurrency } from './drawInvoiceFormatters.js'

const cents = (value) => Math.round((Number(value) || 0) * 100)
const money = (value) => value / 100
// KB Home rounds each order to the dollar.
const ROUNDING = 100
const STALE_DAYS = 4

const place = (row) => `Lot ${row.lotNumber} Draw ${row.drawNumber}`

function compareCell(cell, lot, optionsDraw) {
  const row = {
    key: `${cell.lotId}|${cell.drawNumber}`,
    lotId: cell.lotId,
    lotNumber: cell.lotNumber,
    drawNumber: cell.drawNumber,
    app: money(cell.app),
    kb: null,
    difference: null,
    orderNumbers: [],
    changedFrom: null,
    optionsNotBilled: null,
    unknownOrders: 0,
    accepted: null,
    early: null,
    optionDifferences: [],
  }
  if (!lot || lot.repeated) return { ...row, state: 'NOT_COMPARED' }

  const ofDraw = lot.orders.filter((order) => order.draw === cell.drawNumber)
  const active = ofDraw.filter((order) => !order.goneAt)
  if (active.length === 0) {
    return {
      ...row,
      state: ofDraw.length > 0 ? 'GONE' : 'NO_ORDER',
      orderNumbers: ofDraw.map((order) => order.orderNumber),
      unknownOrders: lot.orders.filter((order) => order.draw == null && !order.goneAt).length,
    }
  }

  const kb = active.reduce((sum, order) => sum + cents(order.amount), 0)
  const difference = kb - cell.app
  const early = active.find((order) => order.reached === false)
  const expected = lot.expected.find((draw) => draw.draw === cell.drawNumber)?.amount
  // The Package bills what KB Orders compared, so what was decided there holds here.
  const asExpected = expected != null && Math.abs(cents(expected) - cell.app) <= 1
  const missingOptions = expected == null ? 0 : cents(expected) - cell.app
  return {
    ...row,
    kb: money(kb),
    difference: money(difference),
    orderNumbers: active.map((order) => order.orderNumber),
    changedFrom: active.length === 1 && active[0].changedFrom != null ? Number(active[0].changedFrom) : null,
    state: Math.abs(difference) <= ROUNDING ? 'SAME' : 'DIFFERENT',
    optionsNotBilled: cell.drawNumber === optionsDraw && missingOptions > ROUNDING && Math.abs(difference - missingOptions) <= ROUNDING
      ? money(missingOptions)
      : null,
    // From the PDF of the order, when it is saved: which Option is not the same.
    optionDifferences: cell.drawNumber === optionsDraw && Math.abs(difference) > ROUNDING ? lot.optionDifferences ?? [] : [],
    early: early ? { stage: early.stage, payStage: early.payStage } : null,
    accepted: asExpected ? lot.accepted ?? null : null,
  }
}

/**
 * The Package against KB Home, one row per Lot and Draw; null when there is nothing to say. `orders` is what
 * valtrim.kb_portal_package_orders() answers and `package` what `savedPackageLines` / `newPackageLines` give.
 *
 * `problems` are the sentences a person has to look at before invoicing; `told` the ones that are only worth knowing.
 */
export function compareWithKb({ lines, options, other = false }, orders, now = new Date()) {
  if (!orders || lines.length === 0) return null
  if (orders.state !== 'READY') return { state: orders.state, rows: [], problems: [], told: [] }

  const lots = new Map(orders.lots.map((lot) => [Number(lot.lotId), lot]))
  const cells = new Map()
  let apart = other
  for (const line of lines) {
    if (line.drawNumber == null) { apart = true; continue }
    const key = `${line.lotId}|${line.drawNumber}`
    const cell = cells.get(key) ?? { lotId: Number(line.lotId), lotNumber: line.lotNumber, drawNumber: line.drawNumber, app: 0 }
    cell.app += cents(line.amount)
    cells.set(key, cell)
  }
  let strayOptions = 0
  for (const option of options) {
    const cell = cells.get(`${option.lotId}|${orders.optionsDraw}`)
    if (cell) cell.app += cents(option.amount)
    else strayOptions += cents(option.amount)
  }

  const rows = [...cells.values()].map((cell) => compareCell(cell, lots.get(cell.lotId), orders.optionsDraw))
    .sort((left, right) => String(left.lotNumber).localeCompare(String(right.lotNumber), 'en', { numeric: true })
      || left.drawNumber - right.drawNumber)
  const inState = (state) => rows.filter((row) => row.state === state)
  const withOptions = inState('DIFFERENT').filter((row) => row.optionsNotBilled !== null)
  const different = inState('DIFFERENT').filter((row) => !row.accepted && row.optionsNotBilled === null)
  const accepted = inState('DIFFERENT').filter((row) => row.accepted)
  const ordered = rows.filter((row) => row.kb !== null)
  const early = rows.filter((row) => row.early)
  const sum = (list, field) => money(list.reduce((total, row) => total + cents(row[field]), 0))
  const readAt = orders.readAt ? new Date(orders.readAt) : null

  const list = (found) => (found.length > 6
    ? `${found.slice(0, 6).map(place).join(', ')} and ${found.length - 6} more`
    : found.map(place).join(', '))
  const problems = [
    different.length > 0 && { kind: 'DIFFERENT', text: `KB Home has another amount: ${list(different)}.` },
    withOptions.length > 0 && {
      kind: 'OPTIONS',
      text: `KB Home also pays ${formatCurrency(sum(withOptions, 'optionsNotBilled'))} of Options that this Package does not bill: ${list(withOptions)}.`,
    },
    inState('GONE').length > 0 && { kind: 'GONE', text: `KB Home took the order back: ${list(inState('GONE'))}.` },
    inState('NO_ORDER').length > 0 && { kind: 'NO_ORDER', text: `No KB Home order yet: ${list(inState('NO_ORDER'))}.` },
    inState('NOT_COMPARED').length > 0 && { kind: 'NOT_COMPARED', text: `Could not be compared, the Lot number is repeated or not found: ${list(inState('NOT_COMPARED'))}.` },
    early.length > 0 && { kind: 'EARLY', text: `The house has not reached the stage KB Home pays this Draw at: ${list(early)}.` },
  ].filter(Boolean)
  const changed = inState('SAME').filter((row) => row.changedFrom !== null)
  const told = [
    changed.length > 0 && `KB Home changed the order and it now matches: ${list(changed)}.`,
    accepted.length > 0 && `Another amount, already looked at in KB Orders: ${list(accepted)}.`,
    apart && 'Hardware, Utility or price changes billed apart are not in this comparison.',
    strayOptions > 0 && 'Some Options go with a Draw that is not in this Package, so they are not in this comparison.',
  ].filter(Boolean)

  return {
    state: 'READY',
    rows,
    problems,
    told,
    matches: inState('SAME').length,
    // Only over the cells that have an order.
    app: sum(ordered, 'app'),
    kb: sum(ordered, 'kb'),
    difference: sum(ordered, 'difference'),
    readAt: orders.readAt ?? null,
    outdated: Boolean(orders.readFailed) || (readAt !== null && now - readAt > STALE_DAYS * 24 * 60 * 60 * 1000),
  }
}

/** What has to be ticked before the invoice is created: the problems in one text, or null when there are none. */
export function kbReviewText(check) {
  return check && check.problems.length > 0 ? check.problems.map((problem) => problem.text).join(' ') : null
}
