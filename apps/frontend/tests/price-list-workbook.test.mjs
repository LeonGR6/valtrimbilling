import assert from 'node:assert/strict'
import test from 'node:test'
import { inflateRawSync } from 'node:zlib'
import { notInDocuments, reviewRows, toPriceListImport } from '../src/features/plan-pricing/utils/priceListImport.js'
import { priceListFileName, priceListSheets } from '../src/features/plan-pricing/utils/priceListWorkbook.js'
import { columnLetter, writeXlsx, XLSX_TYPE } from '../src/utils/xlsx.js'

// Sample data only: invented plans, options and prices.

const row = (values) => ({ kind: 'option', plan: '1A', option: '', description: '', plan_name: '', price: null, hardware_price: null, check: '', source: 'opt.pdf, page 1', flags: [], ...values })

const ITEM = toPriceListImport({
  id: 'i-1',
  job_id: 7,
  status: 'needs_review',
  method: 'code',
  created_at: '2026-12-28T14:00:00Z',
  files: [{ name: 'opt.pdf' }],
  result: {
    rows: [
      row({ kind: 'plan', price: '1000.00', hardware_price: '200.00', plan_name: '3307 A' }),
      row({ option: '0010', description: 'Door & "trim"', price: '-28.50' }),
      row({ option: 'ZZ9', description: 'Shelf', price: null, flags: [{ level: 'error', message: 'No price' }] }),
      row({ kind: 'plan', plan: '1B', price: '1000.00' }),
      row({ plan: '1B', option: '0010', description: 'Door & "trim"', price: '30.00' }),
    ],
    removed: [{ plan: '1A, 1B', option: 'AA1', description: 'Standard door', reason: '$0' }],
    job_facts: [{ key: 'community', value: 'Sample: Grove' }],
  },
})
const PREVIEW = {
  rows: [
    { index: 0, action: 'same', current_price: 1000, current_hardware_price: 200 },
    { index: 1, action: 'price_change', current_price: 10.1 },
    { index: 3, action: 'new' },
    { index: 4, action: 'price_change', current_price: 0, current_not_applicable: true },
  ],
}

const value = (cell) => (cell !== null && typeof cell === 'object' ? cell.value : cell)
const objects = (sheet) => sheet.rows.map((cells) => Object.fromEntries(sheet.columns.map((column, at) => [column.label, value(cells[at])])))

/** Every part of a zip, read from its directory. */
async function unzip(blob) {
  const bytes = Buffer.from(await blob.arrayBuffer())
  const end = bytes.length - 22
  assert.equal(bytes.readUInt32LE(end), 0x06054b50)
  const parts = new Map()
  let at = bytes.readUInt32LE(end + 16)
  for (let left = bytes.readUInt16LE(end + 10); left > 0; left -= 1) {
    const size = bytes.readUInt32LE(at + 20)
    const nameLength = bytes.readUInt16LE(at + 28)
    const local = bytes.readUInt32LE(at + 42)
    const start = local + 30 + bytes.readUInt16LE(local + 26)
    const text = inflateRawSync(bytes.subarray(start, start + size))
    assert.equal(text.length, bytes.readUInt32LE(at + 24))
    parts.set(bytes.toString('utf8', at + 46, at + 46 + nameLength), text.toString('utf8'))
    at += 46 + nameLength
  }
  return parts
}

test('the list has every price as a number, next to what the Job has', () => {
  const [list] = priceListSheets(ITEM, { preview: PREVIEW, excluded: new Set([4]) })
  const rows = objects(list)
  assert.deepEqual(
    rows.map((entry) => [entry.Kind, entry.Plan, entry['OPT #'], entry.Price, entry['In the Job now'], entry.Difference, entry.Change, entry.Apply]),
    [
      ['plan', '1A', '', 1000, 1000, 0, 'Same', 'Yes'],
      ['option', '1A', '0010', -28.5, 10.1, -38.6, 'Changes', 'Yes'],
      ['option', '1A', 'ZZ9', null, null, null, '', 'No'],
      ['plan', '1B', '', 1000, null, null, 'New', 'Yes'],
      ['option', '1B', '0010', 30, 'NA', null, 'Changes', 'No'],
    ],
  )
  assert.equal(rows[0].Hardware, 200)
  assert.equal(rows[2].Checks, 'No price')
})

test('without a Job there is nothing to compare with', () => {
  const [list] = priceListSheets(ITEM)
  const labels = list.columns.map((column) => column.label)
  assert.ok(!labels.includes('In the Job now'))
  // The columns the code reads a corrected file by.
  assert.deepEqual(labels.slice(0, 7), ['Kind', 'Plan', 'OPT #', 'Description', 'Plan name', 'Price', 'Hardware'])
  assert.ok(list.rows.every((cells) => cells.length === list.columns.length))
})

test('By Plan has one line per Option and one column per Plan', () => {
  const [, byPlan, leftOut] = priceListSheets(ITEM, { preview: PREVIEW })
  assert.deepEqual(byPlan.columns.map((column) => column.label), ['OPT #', 'Description', '1A', '1B'])
  assert.deepEqual(byPlan.rows.map((cells) => cells.map(value)), [
    ['', 'Plan price', 1000, 1000],
    ['', 'Hardware', 200, null],
    ['0010', 'Door & "trim"', -28.5, 30],
    ['ZZ9', 'Shelf', null, null],
  ])
  assert.deepEqual(leftOut.rows, [['1A, 1B', 'AA1', 'Standard door', '$0']])
})

test('the file is a zip with one sheet each, and text never becomes a number or a formula', async () => {
  const blob = await writeXlsx([
    { name: 'One/two', columns: [{ label: 'A' }, { label: 'B' }], rows: [['=1+1', 5], ['0010', { value: -2.5, style: 'money' }], ['a\u0001<b>', null]] },
  ])
  assert.equal(blob.type, XLSX_TYPE)
  const parts = await unzip(blob)
  const sheet = parts.get('xl/worksheets/sheet1.xml')
  assert.match(parts.get('xl/workbook.xml'), /<sheet name="One two"/)
  assert.match(sheet, /<c r="A2" s="0" t="inlineStr"><is><t xml:space="preserve">=1\+1<\/t>/)
  assert.match(sheet, /<c r="B2" s="0"><v>5<\/v>/)
  assert.match(sheet, /preserve">0010<\/t>/)
  assert.match(sheet, /<c r="B3" s="2"><v>-2\.5<\/v>/)
  assert.match(sheet, /preserve">a&lt;b&gt;<\/t>/)
  assert.ok(!sheet.includes('<f>'))
  assert.deepEqual([0, 25, 26, 701, 702].map(columnLetter), ['A', 'Z', 'AA', 'ZZ', 'AAA'])
})

test('the file name says the Job, or the community while there is none', () => {
  assert.equal(priceListFileName(ITEM, '1001'), 'Job 1001 prices from documents 2026-12-28.xlsx')
  assert.equal(priceListFileName(ITEM), 'Sample Grove prices from documents 2026-12-28.xlsx')
})

test('a list with only Options does not say its Plans are missing', () => {
  const preview = { not_in_documents: [{ kind: 'plan', plan: '1A' }, { kind: 'plan', plan: '2A' }, { kind: 'option', plan: '3A', option: 'X' }] }
  const rows = reviewRows([row({ option: '0010' }), row({ kind: 'plan', plan: '3A' })], null)
  assert.deepEqual(notInDocuments(rows, preview), {
    missing: [{ kind: 'plan', plan: '2A' }, { kind: 'option', plan: '3A', option: 'X' }],
    onlyOptions: true,
  })
  assert.equal(notInDocuments(reviewRows(ITEM.rows, null), preview).onlyOptions, false)
})
