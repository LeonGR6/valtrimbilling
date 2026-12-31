import { reviewRows } from './priceListImport.js'

// The Excel of a read, to compare its prices with the documents outside the app:
//
//   Price list   every Plan and Option with its price, next to what the Job has when it is known.
//                Its first columns are the Valtrim layout, so the corrected file can be read again
//                by code (priceListCodeReader.ts).
//   By Plan      one line per Option and one column per Plan, the way builders print their lists.
//   Left out     what the reader did not take ($0, not offered), with the reason.

const CHANGES = { new: 'New', price_change: 'Changes', same: 'Same' }

function amount(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  // A price that could not be read stays as it was written.
  return Number.isFinite(number) ? number : String(value)
}

const cents = (value) => (typeof value === 'number' ? Math.round(value * 100) : null)

function difference(price, current) {
  if (cents(price) === null || cents(current) === null) return null
  return (cents(price) - cents(current)) / 100
}

function listSheet(rows, excluded, compared) {
  return {
    name: 'Price list',
    frozenColumns: 3,
    columns: [
      { label: 'Kind', width: 9 },
      { label: 'Plan', width: 11 },
      { label: 'OPT #', width: 14 },
      { label: 'Description', width: 60 },
      { label: 'Plan name', width: 14 },
      { label: 'Price', width: 13 },
      { label: 'Hardware', width: 12 },
      ...(compared ? [
        { label: 'In the Job now', width: 15 },
        { label: 'Hardware now', width: 14 },
        { label: 'Difference', width: 12 },
        { label: 'Change', width: 11 },
      ] : []),
      { label: 'Apply', width: 9 },
      { label: 'Checks', width: 50 },
      { label: 'Source', width: 40 },
    ],
    rows: rows.map((row) => {
      const isPlan = row.kind !== 'option'
      const kept = !row.blocked && !excluded.has(row.index)
      const changes = kept && (row.action === 'new' || row.action === 'price_change')
      const look = !kept ? 'muted' : isPlan ? 'strong' : 'text'
      const money = !kept ? 'mutedMoney' : isPlan ? 'strongMoney' : 'money'
      const price = amount(row.price)
      const current = row.currentNotApplicable ? 'NA' : amount(row.currentPrice)
      const text = (value) => ({ value, style: look })
      const checks = [...row.flags.map((flag) => flag.message), row.check && `Reader: ${row.check}`, row.note].filter(Boolean).join('\n')
      return [
        text(row.kind),
        text(row.plan),
        text(row.option),
        text(isPlan ? '' : row.description),
        text(row.planName),
        { value: price, style: changes ? 'changedMoney' : money },
        { value: isPlan ? amount(row.hardwarePrice) : null, style: money },
        ...(compared ? [
          { value: current, style: money },
          { value: isPlan ? amount(row.currentHardwarePrice) : null, style: money },
          { value: difference(price, current), style: changes ? 'changedMoney' : money },
          { value: CHANGES[row.action] ?? '', style: changes ? 'changed' : look },
        ] : []),
        text(kept ? 'Yes' : 'No'),
        text(checks),
        text(row.source),
      ]
    }),
  }
}

function byPlanSheet(rows, excluded) {
  const plans = [...new Set(rows.map((row) => row.plan))]
  const lines = new Map()
  const put = (key, option, description, row, value) => {
    if (!lines.has(key)) lines.set(key, { option, description, isPlan: row.kind !== 'option', cells: new Map() })
    const changes = !row.blocked && !excluded.has(row.index) && (row.action === 'new' || row.action === 'price_change')
    lines.get(key).cells.set(row.plan, { value, changes })
  }
  for (const row of rows) {
    if (row.kind === 'option') {
      put(`option|${row.option.toUpperCase()}|${row.description.toLowerCase()}`, row.option, row.description, row, amount(row.price))
      continue
    }
    put('price', '', 'Plan price', row, amount(row.price))
    if (row.hardwarePrice !== null) put('hardware', '', 'Hardware', row, amount(row.hardwarePrice))
  }
  const order = (line) => (line.isPlan ? 0 : 1)
  const sorted = [...lines.values()].sort((a, b) =>
    order(a) - order(b) || (a.isPlan ? 0 : a.option.localeCompare(b.option, 'en', { numeric: true })))
  return {
    name: 'By Plan',
    frozenColumns: 2,
    columns: [
      { label: 'OPT #', width: 14 },
      { label: 'Description', width: 60 },
      ...plans.map((plan) => ({ label: plan, width: 12 })),
    ],
    rows: sorted.map((line) => [
      { value: line.option, style: line.isPlan ? 'strong' : 'text' },
      { value: line.description, style: line.isPlan ? 'strong' : 'text' },
      ...plans.map((plan) => {
        const cell = line.cells.get(plan)
        return { value: cell?.value ?? null, style: cell?.changes ? 'changedMoney' : line.isPlan ? 'strongMoney' : 'money' }
      }),
    ]),
  }
}

/** The sheets of a read (writeXlsx). `preview` is its comparison with the Job, when there is one. */
export function priceListSheets(item, { preview = null, excluded = new Set() } = {}) {
  const rows = reviewRows(item.rows, preview)
  return [
    listSheet(rows, excluded, Boolean(preview)),
    byPlanSheet(rows, excluded),
    ...(item.removed.length > 0 ? [{
      name: 'Left out',
      columns: [
        { label: 'Plans', width: 40 },
        { label: 'OPT #', width: 14 },
        { label: 'Description', width: 60 },
        { label: 'Why', width: 50 },
      ],
      rows: item.removed.map((row) => [row.plan, row.option, row.description, row.reason]),
    }] : []),
  ]
}

/** "Job 1335 prices from documents 2026-12-28.xlsx"; the community while there is no Job. */
export function priceListFileName(item, jobCode) {
  const community = item.jobFacts?.find((fact) => fact.key === 'community')?.value
  const name = jobCode ? `Job ${jobCode}` : community || 'New Job'
  const day = String(item.createdAt ?? '').slice(0, 10)
  return `${`${name} prices from documents ${day}`.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()}.xlsx`
}
