// Which builder Purchase Order backs each line (each Lot) of an Extra / Change Order, as the database works
// it out (valtrim.change_order_line_po_matches) from the orders read from the Job's PO PDFs.

import { PO_KIND_LABELS } from './changeOrderPoFileRecord.js'

export const LINE_PO_COLUMNS = [
  'change_order_id',
  'change_order_number',
  'change_order_status',
  'line_id',
  'lot_number',
  'line_amount',
  'po_id',
  'po_line_number',
  'file_id',
  'file_name',
  'storage_bucket',
  'storage_path',
  'po_number',
  'document_kind',
  'issued_date',
  'lot_text',
  'lots_checked',
  'po_line_description',
  'lot_amount',
  'lot_net_amount',
  'number_matches',
  'amount_matches',
  'match_level',
  'is_best',
  // Where the amount of the Lot comes from: PER_LOT (the PO prints a price per Lot), LINE (a line or order of that Lot
  // alone) or SHARED (one amount printed for several Lots, divided here); and what the PO line prints.
  'lot_amount_source',
  'po_line_amount',
  'po_line_lot_count',
  'lots_printed',
].join(', ')

/** How sure a match is, surest first. */
export const MATCH_LEVELS = {
  NUMBER: { rank: 3, color: 'success', label: 'PO / CO # matches' },
  AMOUNT: { rank: 2, color: 'success', label: 'Lot and amount match' },
  LOT: { rank: 1, color: 'warning', label: 'Only the Lot matches: check the amount' },
}

const money = (value) => (value === null || value === undefined ? null : Number(value))

export function toLinePo(row) {
  return {
    changeOrderId: row.change_order_id,
    changeOrderNumber: row.change_order_number ?? '',
    changeOrderStatus: row.change_order_status ?? '',
    lineId: row.line_id,
    lot: row.lot_number ?? '',
    lineAmount: money(row.line_amount),
    poId: row.po_id,
    poLineNumber: row.po_line_number,
    file: {
      id: row.file_id,
      name: row.file_name ?? '',
      bucket: row.storage_bucket,
      storagePath: row.storage_path,
    },
    number: row.po_number ?? '',
    kind: row.document_kind,
    kindLabel: PO_KIND_LABELS[row.document_kind] ?? 'Order',
    issuedDate: row.issued_date ?? null,
    lotText: row.lot_text ?? '',
    lotChecked: Boolean(row.lots_checked),
    description: row.po_line_description ?? '',
    lotAmount: money(row.lot_amount),
    lotNetAmount: money(row.lot_net_amount),
    lotAmountSource: ['PER_LOT', 'LINE', 'SHARED'].includes(row.lot_amount_source) ? row.lot_amount_source : null,
    poLineAmount: money(row.po_line_amount),
    poLineLotCount: Number(row.po_line_lot_count ?? 0),
    lotsPrinted: row.lots_printed === null || row.lots_printed === undefined ? null : Number(row.lots_printed),
    numberMatches: Boolean(row.number_matches),
    amountMatches: row.amount_matches ?? null,
    level: MATCH_LEVELS[row.match_level] ? row.match_level : 'LOT',
    isBest: Boolean(row.is_best),
  }
}

/** The surest POs of each line: `{ [lineId]: match[] }`. A line with no PO is not in it. */
export function bestPosByLine(matches = []) {
  const byLine = {}
  for (const match of matches) {
    if (!match.isBest) continue
    const key = String(match.lineId)
    if (!byLine[key]) byLine[key] = []
    if (!byLine[key].some((other) => other.poId === match.poId)) byLine[key].push(match)
  }
  return byLine
}

const lotSort = (left, right) => String(left).localeCompare(String(right), undefined, { numeric: true })

/** The level of a group: the least sure of its matches. */
const weakest = (levels) => levels.reduce(
  (worst, level) => (MATCH_LEVELS[level].rank < MATCH_LEVELS[worst].rank ? level : worst),
  'NUMBER',
)

/**
 * How the lines of an Extra / CO stand: how many have a PO, which do not, and each PO with the Lots it
 * backs. `{ total, backed, missing: line[], pos: [{ poId, number, kindLabel, file, lots, level }] }`.
 */
export function summarizeLinePos(lines = [], byLine = {}) {
  const pos = new Map()
  const missing = []
  for (const line of lines) {
    const matches = byLine[String(line.id)] ?? []
    if (matches.length === 0) {
      missing.push(line)
      continue
    }
    for (const match of matches) {
      const entry = pos.get(match.poId) ?? {
        poId: match.poId,
        number: match.number,
        kindLabel: match.kindLabel,
        issuedDate: match.issuedDate,
        file: match.file,
        lots: [],
        places: 0,
        levels: [],
      }
      if (line.lot) entry.lots.push(String(line.lot))
      else entry.places += 1
      entry.levels.push(match.level)
      pos.set(match.poId, entry)
    }
  }
  return {
    total: lines.length,
    backed: lines.length - missing.length,
    missing,
    pos: [...pos.values()]
      .map(({ levels, ...entry }) => ({ ...entry, lots: entry.lots.sort(lotSort), level: weakest(levels) }))
      .sort((left, right) => lotSort(left.number, right.number)),
  }
}

/**
 * The Extras / COs each read order backs (a cancelled one is left out), for the Documents tab:
 * `{ [poId]: [{ changeOrderId, number, lots, level }] }`.
 */
export function changeOrdersByPo(matches = []) {
  const byPo = {}
  for (const match of matches) {
    if (!match.isBest || match.changeOrderStatus === 'CANCELLED') continue
    const key = String(match.poId)
    if (!byPo[key]) byPo[key] = []
    let entry = byPo[key].find((item) => item.changeOrderId === match.changeOrderId)
    if (!entry) {
      entry = { changeOrderId: match.changeOrderId, number: match.changeOrderNumber, lots: [], levels: [] }
      byPo[key].push(entry)
    }
    if (match.lot && !entry.lots.includes(match.lot)) entry.lots.push(match.lot)
    entry.levels.push(match.level)
  }
  for (const key of Object.keys(byPo)) {
    byPo[key] = byPo[key]
      .map(({ levels, ...entry }) => ({ ...entry, lots: entry.lots.sort(lotSort), level: weakest(levels) }))
      .sort((left, right) => lotSort(left.number, right.number))
  }
  return byPo
}

/**
 * What the card of a match says, only as the PDF prints it: the price per Lot when the PO prints one ("20 lots x
 * $495.00"), the amount of a line of that Lot alone, or, when the PO prints one amount for several Lots, that amount
 * for the line (no price per Lot is made up). `amountLabel` names the amount shown; `facts` say what agrees.
 */
export function describeMatch(match, formatCurrency) {
  const shared = match.lotAmountSource === 'SHARED'
  const amount = shared
    ? (match.poLineAmount === null ? null : formatCurrency(match.poLineAmount))
    : (match.lotAmount === null ? null : formatCurrency(match.lotAmount))
  const amountLabel = shared
    ? `Line on the PO (${match.poLineLotCount} Lots)`
    : match.lotAmountSource === 'PER_LOT' ? 'Price per Lot on the PO' : 'Amount on the PO'
  // The net of a shared line would be worked out too: it is left out.
  const net = shared || match.lotNetAmount === null ? null : formatCurrency(match.lotNetAmount)
  const facts = []
  if (match.numberMatches) facts.push('The PO number is the PO / CO # of this Extra / CO.')
  if (match.lotAmountSource === 'PER_LOT' && match.lotsPrinted) {
    const all = match.poLineAmount === null ? '' : `, ${formatCurrency(match.poLineAmount)} in all`
    facts.push(`The PO prints ${match.lotsPrinted} lots x ${formatCurrency(match.lotAmount)}${all}.`)
  }
  if (shared) {
    facts.push('The PO prints one amount for these Lots and no price per Lot.')
    if (match.amountMatches === 'GROSS') facts.push('The amount of the Lot is that amount shared evenly.')
    else if (match.amountMatches === 'NET') facts.push('The amount of the Lot is that amount shared evenly, net of OCIP.')
  } else if (match.amountMatches === 'GROSS') facts.push('The amount of the Lot is the same.')
  else if (match.amountMatches === 'NET') facts.push('The amount of the Lot is the same once OCIP is taken out.')
  else if (match.lotAmount !== null) facts.push('The amount of the Lot is not the same.')
  if (!match.lotChecked && match.lotText) facts.push('The Lot was not found printed in the PDF.')
  return { amount, amountLabel, net, facts }
}
