import { assertEquals } from '@std/assert'
import { buildQuickbooksInvoicePayload, printsPoNumbers } from './quickbooksInvoice.ts'
import { optionsWithoutPo, poNumberFinder } from './quickbooksOptionPos.ts'
import { mapPackageToCharges, type PackageOptionRow } from './quickbooksPackageCharges.ts'

const option = (lot: string, code: string, price: number, po: string | null): PackageOptionRow => ({
  lot_number: lot,
  phase_code: '4',
  building: '6',
  option_price: price,
  option_code: code,
  po_number: po,
})

const build = (optionLines: PackageOptionRow[], printPoNumbers: boolean, billed?: number) => {
  const optionsTotal = billed ?? optionLines.reduce((sum, row) => sum + Number(row.option_price), 0)
  const mapped = mapPackageToCharges({
    package: { package_type: 'DRAW', status: 'DRAFT', invoice_line_format: 'BUILDING_SCOPE' },
    draws: [{
      lot_number: '29',
      phase_code: '4',
      building: '6',
      draw_number: 1,
      is_utility_building: false,
      utility_name: null,
      utility_event_type: null,
      utility_amount: 0,
      base_draw_amount: 1000,
      hardware_amount: 0,
      hardware_event_type: null,
      options_amount: optionsTotal,
      retention_amount: 0,
      wrap_amount: 0,
    }],
    hardwareLines: [],
    optionLines,
    invoice: { net_amount: 1000 + optionsTotal },
  })
  return buildQuickbooksInvoicePayload({
    customerId: '58',
    itemId: '19',
    txnDate: '2026-12-28',
    ...mapped,
    printPoNumbers,
  })
}

const descriptions = (...args: Parameters<typeof build>) => build(...args).Line.map((line) => line.Description)

Deno.test('the Options line names the PO of each Lot, and only when it is asked for', () => {
  const rows = [
    option('29', '1STR1000', 614, '0424004D29-13325-1'),
    option('30', '1STR1000', 626, '0424004D30-13325-1'),
    option('30', 'Custom3221560', 375, '0806004D30-13325-4'),
  ]
  assertEquals(descriptions(rows, true), [
    'PHASE 4 BUILDING 6 LOT #29\nDRAW 1',
    'PHASE 4 BUILDING 6 LOTS #29-30\nOPTIONS\n'
    + 'PO #0424004D29-13325-1 (LOT #29)\nPO #0424004D30-13325-1, 0806004D30-13325-4 (LOT #30)',
  ])
  assertEquals(descriptions(rows, false)[1], 'PHASE 4 BUILDING 6 LOTS #29-30\nOPTIONS')
  // The amounts are the same either way.
  assertEquals(build(rows, true).Line.map((line) => line.Amount), build(rows, false).Line.map((line) => line.Amount))
})

Deno.test('a line of one Lot does not repeat it, and a PO is named once', () => {
  assertEquals(
    descriptions([option('33', '1STR1014', 714, 'WO-1'), option('33', '1STR1000', 626, 'WO-1')], true)[1],
    'PHASE 4 BUILDING 6 LOT #33\nOPTIONS\nPO #WO-1',
  )
})

Deno.test('Lots with the same PO share a row, and a Lot without one is not on any', () => {
  assertEquals(
    descriptions([option('1', 'A', 1, 'WO-1'), option('2', 'A', 1, 'WO-1'), option('3', 'A', 1, null)], true)[1],
    'PHASE 4 BUILDING 6 LOTS #1-3\nOPTIONS\nPO #WO-1 (LOTS #1-2)',
  )
})

Deno.test('Options that do not add up to the draw lines name no PO: their Lots are not known', () => {
  assertEquals(printsPoNumbers(build([option('29', 'A', 10, 'WO-1')], true, 12)), false)
})

Deno.test('the description never passes the 4000 characters of QuickBooks', () => {
  const rows = Array.from({ length: 300 }, (_, index) => option(String(index + 1), 'A', 1, `0424004D${index + 1}-13325-1`))
  const text = descriptions(rows, true)[1]
  assertEquals(text.length <= 4000, true)
  const printed = text.split('\n').filter((row) => row.startsWith('PO #')).length
  assertEquals(text.endsWith(`AND ${300 - printed} MORE PO ROWS`), true)
})

Deno.test('an Option takes the PO it was matched with, else the one with its code for its Lot', () => {
  const find = poNumberFinder([
    { lot_id: 1, plan_option_id: 7, option_code_key: '1STR1000', work_order_no: 'PINNED' },
    { lot_id: 1, plan_option_id: null, option_code_key: '2FIN5006', work_order_no: 'BY-CODE' },
    { lot_id: null, plan_option_id: 9, option_code_key: '2FIN5006', work_order_no: 'NO-LOT' },
  ])
  assertEquals(find({ lotId: 1, optionId: 7, optionCode: 'OTHER' }), 'PINNED')
  assertEquals(find({ lotId: 1, optionId: 8, optionCode: '2fin-5006' }), 'BY-CODE')
  assertEquals(find({ lotId: 2, optionId: 9, optionCode: '2FIN5006' }), null)
})

Deno.test('the Options without a PO are told once each', () => {
  assertEquals(
    optionsWithoutPo([option('29', 'A', 1, null), option('29', 'A', 1, null), option('30', 'A', 1, 'WO-1')]),
    ['Phase 4 Lot 29 · A'],
  )
})
