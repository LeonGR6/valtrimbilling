import { assertEquals, assertThrows } from '@std/assert'
import {
  BACK_ORDER_HEADERS,
  backOrdersByPo,
  checkHeaders,
  communityNames,
  dmMaterialDisplay,
  hwMaterialDisplay,
  isCompletionNote,
  isConfirmedPoNumber,
  MAIN_HEADERS,
  normalizeName,
  parseBackOrderRows,
  parseJobNumber,
  parseLots,
  parsePurchasingRows,
  PurchasingLogError,
} from './purchasingLog.ts'

Deno.test('checkHeaders stops the run when a column moved', () => {
  checkHeaders([...MAIN_HEADERS], MAIN_HEADERS, 'Purchasing Log')
  checkHeaders(['JOB NAME', 'JOB #', 'PO #', 'RECEIVED ', 'VENDOR ', 'MISSING', 'RECEIVED 1', 'STATUS', 'B/0', 'RECEIVED 2', 'STATUS 1'], BACK_ORDER_HEADERS, 'BACK ORDER')
  const moved = [...MAIN_HEADERS]
  moved[7] = 'REQUEST DATE'
  assertThrows(() => checkHeaders(moved, MAIN_HEADERS, 'Purchasing Log'), PurchasingLogError, 'H "REQUEST DATE"')
})

Deno.test('community names ignore apostrophes, accents and brackets', () => {
  assertEquals(normalizeName("Smith's Landing"), 'SMITHS LANDING')
  assertEquals(normalizeName('SMITH´S LANDING'), 'SMITHS LANDING')
  assertEquals(normalizeName('El Monte (Poinsettia)'), 'EL MONTE')
  assertEquals(communityNames('HAVEN/EDEN'), ['HAVEN EDEN', 'HAVEN', 'EDEN'])
  assertEquals(communityNames('WESTLAKE - LOMA VERDE').includes('LOMA VERDE'), true)
})

Deno.test('parseJobNumber reads phases and buildings', () => {
  assertEquals(parseJobNumber('1293-4'), { raw: '1293-4', base: '1293', phases: ['4'], buildings: [], ok: true })
  assertEquals(parseJobNumber('1323-B5').buildings, ['5'])
  assertEquals(parseJobNumber('1264-16 B24'), { raw: '1264-16 B24', base: '1264', phases: ['16'], buildings: ['24'], ok: true })
  assertEquals(parseJobNumber('1264-15 B21 & 22').buildings, ['21', '22'])
  assertEquals(parseJobNumber('1304-SF P4').phases, ['4'])
  assertEquals(parseJobNumber('1304-P3, P4').phases, ['3', '4'])
  assertEquals(parseJobNumber('1293-1 & 2').phases, ['1', '2'])
  assertEquals(parseJobNumber('1290-8A').phases, ['8A'])
  assertEquals(parseJobNumber('1304-PM').phases, ['M'])
  assertEquals(parseJobNumber('1247'), { raw: '1247', base: '1247', phases: [], buildings: [], ok: true })
})

Deno.test('parseJobNumber marks the cells it cannot read with certainty', () => {
  for (const value of ['1268-1-2', '1236-L1-21', '1254-MBO', '1197-9/BO', '']) {
    assertEquals(parseJobNumber(value).ok, false, value)
  }
})

Deno.test('parseLots expands ranges and keeps buildings, units and ADUs apart', () => {
  assertEquals(parseLots('43-48').lots, ['43', '44', '45', '46', '47', '48'])
  assertEquals(parseLots('43–48').lots, ['43', '44', '45', '46', '47', '48'])
  assertEquals(parseLots('Lots 78–79, 127').lots, ['78', '79', '127'])
  assertEquals(parseLots('Lot 25').lots, ['25'])
  assertEquals(parseLots('25, 25 ADU').lots, ['25', '25.1'])
  assertEquals(parseLots('12, 12ADU').lots, ['12', '12.1'])
  assertEquals(parseLots('25, 25.1').lots, ['25', '25.1'])
  assertEquals(parseLots('25, 25, 26').lots, ['25', '26'])
  const withBuilding = parseLots('19, 20, 21, 22, B4')
  assertEquals(withBuilding.lots, ['19', '20', '21', '22'])
  assertEquals(withBuilding.buildings, ['4'])
  const withUnits = parseLots('25, 26, 27, UTIL 4 + 28, 29, 30, UNIT 1')
  assertEquals(withUnits.lots, ['25', '26', '27', '28', '29', '30'])
  assertEquals(withUnits.units, ['UTIL 4', 'UNIT 1'])
  assertEquals(parseLots('ALL UNITS').wholeGroup, true)
  assertEquals(parseLots('').wholeGroup, true)
  assertEquals(parseLots('4-58, 55-556-557').unread, ['55-556-557'])
})

Deno.test('completion needs a standalone C', () => {
  for (const value of ['C', 'COMPLETE', 'COMPLETED', 'C 10/15/2026', 'C/12/3/2026', 'c']) {
    assertEquals(isCompletionNote(value), true, value)
  }
  for (const value of ['CANCELLED', 'CHECK SHIPPER', 'NEED SHIPPER FROM SHOP', 'BO', '']) {
    assertEquals(isCompletionNote(value), false, value)
  }
})

Deno.test('PENDING is not a confirmed PO number', () => {
  assertEquals(isConfirmedPoNumber('34036'), true)
  assertEquals(isConfirmedPoNumber('PENDING'), false)
  assertEquals(isConfirmedPoNumber(''), false)
})

Deno.test('DM categories are only the INT and EXT purchase orders', () => {
  assertEquals(dmMaterialDisplay('INT'), 'INT DOORS')
  assertEquals(dmMaterialDisplay('EXT'), 'EXT DOORS')
  assertEquals(dmMaterialDisplay('EXT + INT'), 'EXT + INT DOORS')
  assertEquals(dmMaterialDisplay('INT - SC MADISON'), 'INT DOORS')
  for (const value of ['HOLLOW METAL DOORS', 'ENTRY DOORS', 'UTILITY DOORS', 'LOUVER DOORS', 'EXT FRAMES', 'HW (INT)']) {
    assertEquals(dmMaterialDisplay(value), null, value)
  }
})

Deno.test('HW categories find bath accessories and medicine cabinets anywhere in the text', () => {
  assertEquals(hwMaterialDisplay('HW'), 'HW')
  assertEquals(hwMaterialDisplay('BLACK HW'), 'HW')
  assertEquals(hwMaterialDisplay('HW (INT)'), 'HW')
  // Section 14 of the spec: every bath accessories material is HW / BATH ACC.
  for (const value of [
    'BATH ACC',
    ' BATH ACC',
    'bath acc',
    'BLACK BATH ACC',
    'PASSAGE + BATH ACC',
    'HW + BATH ACC',
    'BATH ACC + STRIKES',
    'FRANKLIN BRASS ADD BATH ACC',
    'BATH ACCESSORIES',
  ]) {
    assertEquals(hwMaterialDisplay(value), 'HW / BATH ACC', value)
  }
  assertEquals(hwMaterialDisplay('MEDICINE CABINET'), 'MEDICINE CABINETS')
  assertEquals(hwMaterialDisplay('3 - CHROME MEDICINE CABINETS'), 'MEDICINE CABINETS')
  for (const value of ['POCKET HW', 'BARN DOOR HW', 'ENTRY HANDLE', 'INT']) {
    assertEquals(hwMaterialDisplay(value), null, value)
  }
})

function row(values: Partial<Record<'builder' | 'job' | 'jobNumber' | 'lots' | 'po' | 'vendorDate' | 'vendor' | 'material' | 'received' | 'note', string>>) {
  return [
    values.builder ?? 'SAMPLE HOMES', values.job ?? 'SAMPLE PARK', values.jobNumber ?? '9001-1', values.lots ?? '1-3',
    values.po ?? '50001', '11/1/2026', '11/2/2026', values.vendorDate ?? '12/10/2026', '', '11/3/2026', '',
    values.vendor ?? 'Sample Vendor', values.material ?? 'INT', values.received ?? '', '', values.note ?? '',
  ]
}

function backOrder(po: string, first: [string, string, string], second?: [string, string, string]) {
  return ['SAMPLE PARK', '9001-1', po, '11/20/2026', 'Sample Vendor', ...first, ...(second ?? ['', '', ''])]
}

Deno.test('received is not complete; C completes; BACK ORDER overrides C', () => {
  const backOrders = backOrdersByPo(parseBackOrderRows([
    backOrder('50003', ['2 HINGES', '12/1/2026', 'C'], ['1 LEVER', '', 'BO']),
    backOrder('50004', ['2 HINGES', '12/1/2026', 'C'], ['1 LEVER', '12/2/2026', 'C']),
  ]))
  const records = parsePurchasingRows([
    row({ po: '50001' }),
    row({ po: '50002', received: '12/10/2026' }),
    row({ po: '50003', received: '12/10/2026', note: 'C 10/26/2026' }),
    row({ po: '50004', received: '12/10/2026', note: 'C' }),
    row({ po: '50005', received: '12/10/2026', note: 'BO' }),
    row({ po: '50006', received: '12/10/2026', note: 'NEED SHIPPER FROM SHOP' }),
    row({ po: '50007', vendorDate: 'CANCELLED', note: 'CANCELLED' }),
  ], backOrders)
  assertEquals(records.map((record) => [record.poNumber, record.status]), [
    ['50001', 'PENDING'],
    ['50002', 'RECEIVED'],
    ['50003', 'BACK_ORDER'],
    ['50004', 'COMPLETE'],
    ['50005', 'BACK_ORDER'],
    ['50006', 'RECEIVED'],
    ['50007', 'CANCELLED'],
  ])
  assertEquals(records[0].row, 4)
  assertEquals(records[4].backOrder.detailsMissing, true)
  assertEquals(records[2].backOrder.records[0].items.map((item) => item.complete), [true, false])
})

Deno.test('a PO can have several BACK ORDER records', () => {
  const byPo = backOrdersByPo(parseBackOrderRows([
    backOrder('50010', ['A', '', 'C']),
    backOrder('50010', ['B', '', 'ETA 1/5']),
  ]))
  const [record] = parsePurchasingRows([row({ po: '50010', note: 'C' })], byPo)
  assertEquals(record.backOrder.records.length, 2)
  assertEquals(record.status, 'BACK_ORDER')
})
