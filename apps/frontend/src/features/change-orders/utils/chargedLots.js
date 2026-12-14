import { lotList, poLotKey } from './poPrefill.js'

// A Lot charged twice for the same work: once by an Extra / CO already in the app (a "Specific plan types"
// rule, or the Extra / CO of an earlier PO) and again by a new one. The same Lot for the same amount (one
// cent either way) is taken as the same work; another amount on the same Lot is other work and is fine. The
// database applies the same rule to what a Package charges by Plan (`change_order_lot_charged_by`).

const TOLERANCE = 0.011

/** The keys a Lot is known by: "016" and "Lot 16" are Lot 16; "H0051" is also Lot 51. */
export function lotKeys(value) {
  const key = poLotKey(value)
  if (!key) return []
  const bare = key.replace(/^[A-Z]+0*(?=\d)/u, '')
  return bare && bare !== key ? [key, bare] : [key]
}

/** A line without a Lot named like one ("Lot 45"): the Lot it names, or ''. */
function placeLot(location) {
  const match = /^\s*lot\s*#?\s*([0-9][0-9A-Za-z.]*)\s*$/iu.exec(String(location ?? ''))
  return match ? match[1] : ''
}

/**
 * A row of the lines of the live Extras / COs of a Job (`listJobChargedLines`) as what it charges:
 * `{ lotKey, amount, changeOrder: { id, number, poCoNumber, status } }`, or null for a line that is not on a
 * Lot (a Sales Office).
 */
export function toChargedLine(row) {
  const lot = row.lot_number || placeLot(row.location)
  if (!lot) return null
  const changeOrder = row.change_orders ?? {}
  return {
    lotKey: poLotKey(lot),
    lot: String(lot).replace(/^0+(?=\d)/u, ''),
    amount: Number(row.amount),
    changeOrder: {
      id: row.change_order_id,
      number: changeOrder.change_order_number ?? '',
      poCoNumber: changeOrder.po_co_number ?? '',
      status: changeOrder.status ?? '',
    },
  }
}

const sameAmount = (left, right) => Math.abs(Number(left) - Number(right)) <= TOLERANCE

/** The Extras / COs that already charge `lot` for `amount`, once each (`charged` from `toChargedLine`). */
export function chargesOf(lot, amount, charged = [], { excludeId = null } = {}) {
  if (amount === null || amount === undefined || Number.isNaN(Number(amount))) return []
  const keys = new Set(lotKeys(lot))
  const found = new Map()
  for (const line of charged) {
    if (!line || !keys.has(line.lotKey) || !sameAmount(line.amount, amount)) continue
    if (excludeId !== null && String(line.changeOrder.id) === String(excludeId)) continue
    found.set(String(line.changeOrder.id), line.changeOrder)
  }
  return [...found.values()]
}

/**
 * Which Lots of an order read from a PO are already charged for the same amount by Extras / COs of the Job:
 * `{ all, some, lots: [{ lot, changeOrders }], changeOrders }`. A line that prints one amount for several Lots
 * gives each Lot its share. A Lot with no amount cannot be compared and counts as not charged.
 */
export function orderCharges(order, charged = []) {
  const lots = []
  let compared = 0
  for (const line of order.lines ?? []) {
    const printed = line.lots ?? []
    if (printed.length === 0) continue
    const share = line.amount === null || line.amount === undefined
      ? null
      : Math.round((Number(line.amount) / printed.length) * 100) / 100
    for (const lot of printed) {
      compared += 1
      const changeOrders = chargesOf(lot, share, charged)
      if (changeOrders.length > 0) lots.push({ lot: String(lot).replace(/^0+(?=\d)/u, ''), changeOrders })
    }
  }
  const changeOrders = [...new Map(lots.flatMap((item) => item.changeOrders).map((item) => [String(item.id), item])).values()]
  return { all: compared > 0 && lots.length === compared, some: lots.length > 0, lots, changeOrders }
}

/**
 * The Lot lines of an Extra / CO being written that another live Extra / CO already charges for the same
 * amount: `[{ lot, changeOrders }]`. `lines` as the form builds them (`lotId`, `lot`, `amount`); the Extra /
 * CO itself (`excludeId`, when it is being edited) does not count.
 */
export function doubleCharges(lines = [], charged = [], { excludeId = null } = {}) {
  return lines
    .map((line) => ({ lot: String(line.lot), changeOrders: chargesOf(line.lot, line.amount, charged, { excludeId }) }))
    .filter((item) => item.changeOrders.length > 0)
}

/** "Lots 10, 11 are already charged on CO-0031 (PO 4400102/247) for the same amount." */
export function chargedText(items = []) {
  if (items.length === 0) return ''
  const changeOrders = [...new Map(items.flatMap((item) => item.changeOrders).map((item) => [String(item.id), item])).values()]
  const where = changeOrders
    .map((item) => [item.number || 'an Extra / CO', item.poCoNumber && `(PO / CO # ${item.poCoNumber})`].filter(Boolean).join(' '))
    .join(', ')
  const lots = lotList(items.map((item) => item.lot))
  return `${lots} ${items.length === 1 ? 'is' : 'are'} already charged on ${where} for the same amount.`
}
