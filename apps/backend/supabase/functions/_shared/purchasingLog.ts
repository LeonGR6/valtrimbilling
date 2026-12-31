// Reading the Purchasing Log for the Purchasing Control (PO Check). The spreadsheet is the source of truth
// for purchasing and is only ever read: these functions turn its formatted cell text into records, and
// never invent a PO number, a date or a note that is not there.
//
// Main tab "Purchasing Log": headers on row 3, data from row 4, columns A-P.
// "BACK ORDER" tab: headers on row 1, data from row 2, columns A-K, joined to the main tab by exact PO number.

import { parseSheetDate, type SheetDate } from './purchasingDates.ts'

export const MAIN_HEADER_ROW = 3
export const MAIN_FIRST_DATA_ROW = 4
export const BACK_ORDER_FIRST_DATA_ROW = 2

/** The headers each tab must still have where the PO Check expects them; otherwise the run stops. */
export const MAIN_HEADERS = [
  'JOB BUILDER', 'JOB NAME', 'JOB #', 'LOTS', 'PO #', 'ORDER DATE', 'REQUEST DATE', 'VENDOR DATE',
  'DM DATE', 'ACK', 'CHANGED', 'VENDOR', 'MATERIAL', 'RECEIVED', 'PACKING SLIP', 'NOTE',
] as const
export const BACK_ORDER_HEADERS = [
  'JOB NAME', 'JOB #', 'PO #', 'RECEIVED', 'VENDOR', 'MISSING', 'RECEIVED 1', 'STATUS', 'B/0',
  'RECEIVED 2', 'STATUS 1',
] as const

export class PurchasingLogError extends Error {}

function cell(row: readonly unknown[] | undefined, index: number) {
  return String(row?.[index] ?? '').trim()
}

function sameHeader(found: string, expected: string) {
  const clean = (value: string) => value.replace(/\s+/gu, ' ').trim().toUpperCase()
  return clean(found) === clean(expected)
}

/** Stops the run when a header moved: reading shifted columns would produce wrong purchasing decisions. */
export function checkHeaders(found: readonly unknown[] | undefined, expected: readonly string[], tab: string) {
  const wrong = expected
    .map((name, index) => ({ name, found: cell(found, index), column: String.fromCharCode(65 + index) }))
    .filter((header) => !sameHeader(header.found, header.name))
  if (wrong.length) {
    const list = wrong.map((header) => `${header.column} "${header.found}" (expected "${header.name}")`).join(', ')
    throw new PurchasingLogError(`The ${tab} tab headers changed: ${list}. The run stopped without using it.`)
  }
}

// ---------------------------------------------------------------------------------------------------------
// Names, job numbers and lots

/** "Smith´s Landing", "SMITH'S LANDING" and "Smiths Landing" are the same community; "(Poinsettia)" is dropped. */
export function normalizeName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/gu, '')
    .replace(/\([^)]*\)/gu, ' ')
    .replace(/['´`’‘]/gu, '')
    .replace(/[^A-Za-z0-9]+/gu, ' ')
    .trim()
    .toUpperCase()
}

/** The names a Job Name cell stands for: "HAVEN/EDEN" -> HAVEN, EDEN; "WESTLAKE - LOMA VERDE" -> both parts too. */
export function communityNames(value: string): string[] {
  const names = new Set<string>()
  const whole = normalizeName(value)
  if (whole) names.add(whole)
  for (const part of value.split(/\/|\s+-\s+/u)) {
    const name = normalizeName(part)
    if (name) names.add(name)
  }
  return [...names]
}

/** Phase codes compared as written in the app: "P4" and "4" are 4, "PM" is M, "08A" is 8A. */
export function normalizePhase(value: string): string {
  const code = value.trim().toUpperCase().replace(/^P(?=[0-9M])/u, '')
  return code.replace(/^0+(?=\d)/u, '')
}

export function normalizeBuilding(value: string): string {
  return value.trim().toUpperCase().replace(/^(?:BLDG|BUILDING|B)\s*/u, '').replace(/\s+/gu, '').replace(/^0+(?=\d)/u, '')
}

export interface JobNumber {
  raw: string
  /** "1293" of "1293-4"; '' when the cell has no job number. */
  base: string
  phases: string[]
  buildings: string[]
  /** False when part of the cell could not be read with certainty ("1268-1-2", "1236-L1-21", "1254-MBO"). */
  ok: boolean
}

/**
 * The Job # column: "1293-4", "1323-B5", "1264-16 B24", "1304-SF P4", "1304-P3, P4", "1293-1 & 2", "1314-M".
 * The part after the base number names phases and buildings. A cell that cannot be read with certainty is
 * marked not ok and only matches through an approved alias.
 */
export function parseJobNumber(value: string): JobNumber {
  const raw = value.trim()
  const match = raw.match(/^(\d{3,5})\s*(?:-\s*(.*))?$/u)
  if (!match) return { raw, base: '', phases: [], buildings: [], ok: false }
  const base = match[1]
  const rest = (match[2] ?? '').toUpperCase().trim()
  const phases = new Set<string>()
  const buildings = new Set<string>()
  let ok = true
  if (rest) {
    const tokens = rest.replace(/\bSF\s*(?=P)/gu, '').split(/[\s,&]+/u).filter(Boolean)
    let previousWasBuilding = false
    for (const token of tokens) {
      if (/^B\d+[A-Z]?$/u.test(token)) {
        buildings.add(normalizeBuilding(token))
        previousWasBuilding = true
        continue
      }
      if (/^\d+[A-Z]?$/u.test(token) && previousWasBuilding) {
        buildings.add(normalizeBuilding(token)) // "B21 & 22"
        continue
      }
      previousWasBuilding = false
      if (/^P?(?:\d+(?:\.\d+)?[A-Z]?|M[A-Z]?|S)$/u.test(token) && token !== 'P') {
        phases.add(normalizePhase(token))
        continue
      }
      ok = false
    }
  }
  return { raw, base, phases: [...phases], buildings: [...buildings], ok }
}

export interface LotGroup {
  raw: string
  /** Lot keys: "25", "25.1"; an ADU of lot 25 is written "25 ADU" in the log and is the app's lot "25.1". */
  lots: string[]
  buildings: string[]
  /** UTIL 4, UNIT 1...: kept for the reports, never compared with app lots. */
  units: string[]
  /** "ALL UNITS", "UNITS", "STOCK ITEMS" or an empty cell: the row does not name lots. */
  wholeGroup: boolean
  /** Parts that could not be read ("55-556-557"). */
  unread: string[]
}

const MAX_RANGE = 80

/** The lot key the app uses: "25", "25.1"; "25 ADU" and "25ADU" are "25.1". */
export function lotKey(value: string): string | null {
  const text = value.trim().toUpperCase().replace(/^LOTS?\s*/u, '')
  const adu = text.match(/^(\d+)\s*ADU$/u)
  if (adu) return `${Number(adu[1])}.1`
  const plain = text.match(/^(\d+)(?:\.(\d+))?$/u)
  if (!plain) return null
  return plain[2] ? `${Number(plain[1])}.${plain[2]}` : String(Number(plain[1]))
}

/** The Lots column: "43-48", "43–48", "Lots 78–79, 127", "25, 25 ADU", "19, 20, B4", "25, 26, UTIL 4 + 28". */
export function parseLots(value: string): LotGroup {
  const raw = value.trim()
  const result: LotGroup = { raw, lots: [], buildings: [], units: [], wholeGroup: false, unread: [] }
  const lots = new Set<string>()
  if (!raw || /^(?:ALL\s+UNITS|UNITS|ALL|STOCK\s+ITEMS?)$/iu.test(raw)) {
    result.wholeGroup = true
    return result
  }
  for (const piece of raw.toUpperCase().split(/[,+&;]/u)) {
    const part = piece.trim().replace(/^LOTS?\s*/u, '')
    if (!part) continue
    if (/^(?:UTIL(?:ITY)?|UNIT)\b/u.test(part)) {
      result.units.push(part)
      continue
    }
    if (/^(?:BLDG|BUILDING)\s*\S/u.test(part) || /^B\s*\d+[A-Z]?$/u.test(part)) {
      result.buildings.push(normalizeBuilding(part))
      continue
    }
    if (/^B\d+\s*[-–—]\s*B\d+$/u.test(part)) {
      result.buildings.push(part.replace(/\s+/gu, ''))
      continue
    }
    const range = part.match(/^(\d+)\s*[-–—]\s*(\d+)$/u)
    if (range) {
      const from = Number(range[1])
      const to = Number(range[2])
      if (to >= from && to - from <= MAX_RANGE) {
        for (let lot = from; lot <= to; lot += 1) lots.add(String(lot))
        continue
      }
    }
    const key = lotKey(part)
    if (key) {
      lots.add(key)
      continue
    }
    result.unread.push(part)
  }
  result.lots = [...lots]
  return result
}

// ---------------------------------------------------------------------------------------------------------
// Notes, statuses and materials

/** A standalone completion mark: C, COMPLETE, COMPLETED, "C 10/15/2026", "C/12/3/2026", "C /610/2026". */
export function isCompletionNote(value: string): boolean {
  return /^(?:C|COMPLETE|COMPLETED)(?:$|[\s/\-.,:])/iu.test(value.trim())
}

export function isBackOrderNote(value: string): boolean {
  return /^(?:BO|B0|BACK\s*ORDER(?:ED)?)(?:$|[\s/\-.,:])/iu.test(value.trim())
}

export function isCancelledText(value: string): boolean {
  return /^CANCEL+ED\b/iu.test(value.trim())
}

/** A PO number that is not confirmed yet ("PENDING", "TBD", blank) must never be shown as a PO number. */
export function isConfirmedPoNumber(value: string): boolean {
  const text = value.trim()
  return text !== '' && /\d{3,}/u.test(text) && !/PENDING|TBD/iu.test(text)
}

export type MaterialDisplay =
  | 'INT DOORS'
  | 'EXT DOORS'
  | 'EXT + INT DOORS'
  | 'HW'
  | 'HW / BATH ACC'
  | 'MEDICINE CABINETS'

function materialParts(material: string) {
  return material.toUpperCase().split(/\s*\+\s*/u).map((part) => part.trim()).filter(Boolean)
}

/**
 * The door category of a material for DM events: only the INT and EXT purchase orders ("INT", "EXT",
 * "EXT + INT", "INT - SC MADISON"). Hollow metal, entry, utility, louver and other door items are not
 * INT/EXT even if they say DOOR, and neither is "EXT FRAMES".
 */
export function dmMaterialDisplay(material: string): MaterialDisplay | null {
  const parts = materialParts(material)
  const has = (code: string) => parts.some((part) => part === code || part.startsWith(`${code} - `))
  const int = has('INT')
  const ext = has('EXT')
  if (int && ext) return 'EXT + INT DOORS'
  if (int) return 'INT DOORS'
  if (ext) return 'EXT DOORS'
  return null
}

const HW_FINISH_WORDS = /\b(?:BLACK|MATTE|SATIN|BRUSHED|NICKEL|CHROME|BRONZE|REVISED)\b/gu

/**
 * The hardware category of a material for HW and WS events (section 14 of the PO Check spec). Bath
 * accessories are any material containing BATH ACC or BATH ACCESSORIES, whatever the case or spacing, and are
 * always shown as HW / BATH ACC ("BATH ACC", " BATH ACC", "HW + BATH ACC", "PASSAGE + BATH ACC"). The outside
 * automation does not follow this the same way every time (BATH ACC on one event, HW on another): the spec
 * is the rule. Medicine cabinets are any material containing MEDICINE CABINET; hardware a part that is HW or
 * HARDWARE once finish words and notes in brackets are set aside ("BLACK HW", "HW (INT)"). Pocket, barn-door,
 * track and other specialty hardware is not the HW order.
 */
export function hwMaterialDisplay(material: string): MaterialDisplay | null {
  const text = material.toUpperCase()
  if (/MEDICINE\s+CABINET/u.test(text)) return 'MEDICINE CABINETS'
  if (/BATH\s+ACC(?:ESSORIES)?\b/u.test(text)) return 'HW / BATH ACC'
  const isHw = materialParts(text).some((part) => {
    const core = part.replace(/\([^)]*\)/gu, ' ').replace(HW_FINISH_WORDS, ' ').replace(/[-–]/gu, ' ')
      .replace(/\s+/gu, ' ').trim()
    return core === 'HW' || core === 'HARDWARE'
  })
  return isHw ? 'HW' : null
}

export type PoStatus = 'COMPLETE' | 'BACK_ORDER' | 'RECEIVED' | 'PENDING' | 'CANCELLED'

export interface BackOrderItem {
  missing: string
  received: string
  status: string
  complete: boolean
}

export interface BackOrderRecord {
  row: number
  jobName: string
  jobNumber: string
  poNumber: string
  mainReceived: string
  vendor: string
  items: BackOrderItem[]
}

export interface BackOrderState {
  /** At least one missing item is not C, or the main note says BO and the BACK ORDER tab has no record. */
  active: boolean
  /** The main note says BO but no BACK ORDER record has this exact PO number. */
  detailsMissing: boolean
  records: BackOrderRecord[]
}

export interface PurchasingRecord {
  /** Spreadsheet row number. */
  row: number
  builder: string
  jobName: string
  jobNumber: JobNumber
  lots: LotGroup
  poNumber: string
  poConfirmed: boolean
  vendorDate: SheetDate
  receivedDate: SheetDate
  vendor: string
  material: string
  note: string
  backOrder: BackOrderState
  status: PoStatus
}

/** Status of a Back Order item: complete only when its status is a standalone C. */
export function backOrderItemComplete(status: string): boolean {
  return isCompletionNote(status)
}

export function parseBackOrderRows(rows: readonly (readonly unknown[])[], firstRow = BACK_ORDER_FIRST_DATA_ROW) {
  const records: BackOrderRecord[] = []
  rows.forEach((values, index) => {
    const poNumber = cell(values, 2)
    if (!poNumber) return
    const items: BackOrderItem[] = []
    for (const [missingAt, receivedAt, statusAt] of [[5, 6, 7], [8, 9, 10]]) {
      const missing = cell(values, missingAt)
      if (!missing) continue
      const status = cell(values, statusAt)
      items.push({ missing, received: cell(values, receivedAt), status, complete: backOrderItemComplete(status) })
    }
    records.push({
      row: firstRow + index,
      jobName: cell(values, 0),
      jobNumber: cell(values, 1),
      poNumber,
      mainReceived: cell(values, 3),
      vendor: cell(values, 4),
      items,
    })
  })
  return records
}

export function backOrdersByPo(records: readonly BackOrderRecord[]) {
  const byPo = new Map<string, BackOrderRecord[]>()
  for (const record of records) {
    const list = byPo.get(record.poNumber) ?? []
    list.push(record)
    byPo.set(record.poNumber, list)
  }
  return byPo
}

/**
 * Status of a purchase order. The BACK ORDER tab overrides the main completion mark: a C in the Note does
 * not close a PO while any missing item is still open. Receiving material is not completing the PO.
 */
export function poStatus(input: {
  note: string
  vendorDate: SheetDate
  receivedDate: SheetDate
  backOrder: BackOrderState
}): PoStatus {
  if (isCancelledText(input.note) || isCancelledText(input.vendorDate.raw)) return 'CANCELLED'
  if (input.backOrder.active) return 'BACK_ORDER'
  if (isCompletionNote(input.note)) return 'COMPLETE'
  if (input.receivedDate.kind === 'date') return 'RECEIVED'
  return 'PENDING'
}

export function parsePurchasingRows(
  rows: readonly (readonly unknown[])[],
  backOrders: Map<string, BackOrderRecord[]>,
  firstRow = MAIN_FIRST_DATA_ROW,
): PurchasingRecord[] {
  const records: PurchasingRecord[] = []
  rows.forEach((values, index) => {
    if (!values || values.slice(0, 16).every((value) => String(value ?? '').trim() === '')) return
    const poNumber = cell(values, 4)
    const note = cell(values, 15)
    const vendorDate = parseSheetDate(cell(values, 7))
    const receivedDate = parseSheetDate(cell(values, 13))
    const linked = poNumber ? backOrders.get(poNumber) ?? [] : []
    const openItem = linked.some((record) => record.items.some((item) => !item.complete))
    const detailsMissing = isBackOrderNote(note) && linked.length === 0
    const backOrder: BackOrderState = { active: openItem || detailsMissing, detailsMissing, records: linked }
    records.push({
      row: firstRow + index,
      builder: cell(values, 0),
      jobName: cell(values, 1),
      jobNumber: parseJobNumber(cell(values, 2)),
      lots: parseLots(cell(values, 3)),
      poNumber,
      poConfirmed: isConfirmedPoNumber(poNumber),
      vendorDate,
      receivedDate,
      vendor: cell(values, 11),
      material: cell(values, 12),
      note,
      backOrder,
      status: poStatus({ note, vendorDate, receivedDate, backOrder }),
    })
  })
  return records
}
