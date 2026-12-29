// The two sides of what a check pays: what is printed on the check, and what Valtrim or its invoice says. It only
// puts them next to each other; what the check pays is decided in arMatch.js and by a person.

import { toCents } from './arLedger.js'
import { targetParts } from '../services/arRecord.js'

const STREET = /\b(\d{1,6})\s+((?:[A-Za-z][\w'.-]*\s+){1,4}?(?:lane|ln|street|st|avenue|ave|drive|dr|road|rd|court|ct|way|circle|cir|place|pl|boulevard|blvd|terrace|ter|loop|trail|trl|parkway|pkwy))\b/i
const lotKey = (value) => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^0+(?=\d)/, '')
const houseKey = (text) => {
  const match = String(text ?? '').match(STREET)
  return match ? `${match[1]} ${match[2].toLowerCase().split(/\s+/)[0]}` : null
}
/** A printed line without its dates, numbers of order and amounts, which the page shows apart. */
const cleanText = ({ text, invoice, order }) => String(text ?? '').split(/\s+/).filter((word) => word !== invoice && word !== order).join(' ').replace(/^(\s*\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\s+)+/, '').replace(/(\s+-?\(?\$?-?(\d{1,3}(,\d{3})+|\d+)\.\d{2}\)?)+\s*$/, '').trim()

// Two amounts this close are the same work with the cents rounded another way.
export const ROUNDING = 100

/** What the check prints, one item per house or Lot when it says which. */
function printedItems(printed) {
  const items = new Map()
  printed.forEach((line, index) => {
    const lot = line.lots?.length === 1 ? lotKey(line.lots[0]) : null
    const house = houseKey(line.text)
    const key = house ?? (lot ? `lot ${lot}` : `line ${index}`)
    const item = items.get(key) ?? { key, house, lot, label: house ? line.text.match(STREET)[0] : cleanText(line) || 'A line with no text', orders: [], cents: 0, lines: 0 }
    if (/\d/.test(line.order ?? '') && !item.orders.includes(line.order)) item.orders.push(line.order)
    item.cents += toCents(line.amount)
    item.lines += 1
    items.set(key, item)
  })
  return [...items.values()]
}

/** What an invoice bills, one item per Lot. */
function billedItems(ledger, invoice) {
  const items = new Map()
  for (const { part, amount } of invoice.sources) {
    const lot = ledger.lotById.get(part.lotId)
    const key = lot ? `lot ${lot.id}` : part.key
    const item = items.get(key) ?? { key, lot: lot ? lotKey(lot.number) : null, house: houseKey(lot?.address), title: lot ? `Lot ${lot.number}` : 'Extra line of the invoice', labels: [], cents: 0 }
    if (lot && !item.labels.includes(part.label)) item.labels.push(part.label)
    item.cents += amount
    items.set(key, item)
  }
  return [...items.values()].map((item) => ({ ...item, label: [item.title, item.labels.join(' + ')].filter(Boolean).join(' · ') }))
}

/**
 * The items of both sides next to each other: by Lot or address when the check says it, else by the closest amount.
 * Answers { rows: [{ left, right, diff }], byAmount }.
 */
export function pairItems(left, right) {
  const restLeft = new Set(left)
  const restRight = new Set(right)
  const rows = []
  const pair = (one, other) => { rows.push({ left: one, right: other, diff: one.cents - other.cents }); restLeft.delete(one); restRight.delete(other) }
  for (const one of left) {
    const same = [...restRight].filter((other) => (one.lot && one.lot === other.lot) || (one.house && one.house === other.house))
    if (same.length === 1) pair(one, same[0])
  }
  const close = [...restLeft].flatMap((one) => [...restRight].filter((other) => other.lot).map((other) => ({ one, other, off: Math.abs(one.cents - other.cents) })))
    .filter(({ one, off }) => off <= Math.max(ROUNDING, Math.abs(one.cents) * 0.005)).sort((a, b) => a.off - b.off)
  let byAmount = 0
  for (const { one, other } of close) {
    if (!restLeft.has(one) || !restRight.has(other)) continue
    pair(one, other)
    byAmount += 1
  }
  for (const one of restLeft) rows.push({ left: one, right: null, diff: one.cents })
  for (const other of restRight) rows.push({ left: null, right: other, diff: -other.cents })
  return { rows, byAmount }
}

const isWhole = (printed) => /^\d+ lines on the check$/.test(printed)
const groupKey = (line) => {
  const target = { INVOICE: line.packageId, UNASSIGNED: line.printed ? '' : line.key, CHANGE_ORDER: `co ${line.changeOrderId}` }[line.kind]
  return [line.printed, line.kind === 'INVOICE' || line.kind === 'UNASSIGNED' ? line.kind : '', target ?? line.phaseId].join('|')
}

/**
 * The lines of a check in groups, each with its two sides:
 * { key, lines, check: { cents, printedCents, items }, other: { cents, basis } | null, diff, paidAlready, invoice, rows, byAmount }.
 * `settled`: the check was applied, or QuickBooks has it, so it is compared with the whole and not with what is left.
 */
export function compareCheck({ ledger, lines, reading, settled = false }) {
  const groups = new Map()
  for (const line of lines) {
    const key = groupKey(line)
    groups.set(key, [...(groups.get(key) ?? []), line])
  }
  const shared = new Map()
  for (const [first] of groups.values()) shared.set(first.printed, (shared.get(first.printed) ?? 0) + 1)

  return [...groups].map(([key, own]) => {
    const [first] = own
    const cents = own.reduce((sum, line) => sum + toCents(line.amount), 0)
    const all = reading?.lines ?? []
    const printed = !first.printed ? [] : isWhole(first.printed) ? all : all.filter((line) => line.text === first.printed)
    const items = printedItems(printed)
    const printedCents = printed.length > 0 && shared.get(first.printed) === 1 ? printed.reduce((sum, line) => sum + toCents(line.amount), 0) : null
    const group = { key, lines: own, check: { cents, printedCents, items, lines: printed.length }, other: null, diff: null, paidAlready: false, invoice: null, rows: [], byAmount: 0 }
    if (first.kind === 'INVOICE') {
      const invoice = ledger.packageById.get(first.packageId)
      if (!invoice) return group
      group.invoice = invoice
      group.paidAlready = !settled && invoice.left <= 0
      const whole = settled || group.paidAlready || invoice.left === invoice.total
      if (cents > 0) group.other = { cents: whole ? invoice.total : invoice.left, basis: whole ? 'TOTAL' : 'LEFT' }
      const billed = billedItems(ledger, invoice)
      if (cents > 0) Object.assign(group, items.length > 1 ? pairItems(items, billed) : { rows: billed.map((right) => ({ left: null, right, diff: null })) })
    } else if (first.kind !== 'UNASSIGNED' && first.kind !== 'PHASE') {
      const parts = [...new Set(own.flatMap((line) => targetParts(ledger, line)))]
      const left = parts.reduce((sum, part) => sum + (part.settles ? part.covers - part.received - part.removed : part.left), 0)
      const worth = parts.reduce((sum, part) => sum + (part.settles ? part.covers : part.expected), 0)
      group.paidAlready = !settled && parts.length > 0 && left <= 0
      const whole = settled || group.paidAlready || left === worth
      if (cents > 0 && parts.length > 0) group.other = { cents: whole ? worth : left, basis: whole ? 'TOTAL' : 'LEFT' }
    }
    if (group.other) group.diff = cents - group.other.cents
    return group
  })
}

/** The rows of a comparison in two lists: the ones to look at first, and the ones that are the same. */
export function splitRows(rows) {
  const compared = rows.filter((row) => row.diff !== null)
  const same = compared.filter((row) => row.left && row.right && Math.abs(row.diff) <= ROUNDING)
  const other = compared.filter((row) => !same.includes(row))
    .sort((a, b) => Number(!(a.left && a.right)) - Number(!(b.left && b.right)) || Math.abs(b.diff) - Math.abs(a.diff))
  return { same, other }
}
