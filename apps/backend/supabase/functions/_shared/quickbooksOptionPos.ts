// The Builder's Purchase Orders behind the Options a Package bills, to name them on its invoice.
//
// Pure. The lines come from valtrim.purchase_order_current_lines (what was read from the PDFs uploaded to
// the Job, only the newest line of each Lot and code). An Option belongs to the line it was matched with by
// hand or, failing that, to the one of its Lot with its code: the same rule as `buildOptionOrderIndex` in the
// frontend, which chooses the PDFs that go into the Package.

import type { PackageOptionRow } from './quickbooksPackageCharges.ts'
import { normalizeOptionCode } from './purchaseOrderNormalize.ts'

export interface PoLineRow {
  lot_id: number | null
  plan_option_id: number | null
  option_code_key: string
  work_order_no: string
}

/** Finds the number of the Purchase Order that prints an Option for a Lot, or null. */
export function poNumberFinder(lines: PoLineRow[]) {
  const byOption = new Map<string, string>()
  const byCode = new Map<string, string>()
  for (const line of lines) {
    if (line.lot_id == null) continue
    if (line.plan_option_id != null) byOption.set(`${line.lot_id}|${line.plan_option_id}`, line.work_order_no)
    byCode.set(`${line.lot_id}|${line.option_code_key}`, line.work_order_no)
  }

  return ({ lotId, optionId, optionCode }: { lotId: number; optionId: number; optionCode: string }) =>
    byOption.get(`${lotId}|${optionId}`) ?? byCode.get(`${lotId}|${normalizeOptionCode(optionCode)}`) ?? null
}

/** The Options no Purchase Order prints, each once: "Phase 4 Lot 29 · 1STR1000". */
export function optionsWithoutPo(rows: PackageOptionRow[]): string[] {
  const names = rows
    .filter((row) => !row.po_number)
    .map((row) => {
      const phase = row.phase_code.trim().replace(/^phase\s+/iu, '')
      return `Phase ${phase} Lot ${row.lot_number}${row.option_code ? ` · ${row.option_code}` : ''}`
    })
  return [...new Set(names)]
}
