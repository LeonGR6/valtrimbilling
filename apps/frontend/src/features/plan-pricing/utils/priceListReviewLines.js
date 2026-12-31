import { rowNeedsReview } from './priceListImport.js'

// The review of a read as builders print their lists: one entry per Option, and under it one line per
// price with the Plans that have it. A read has a row for every elevation, so 972 rows are about 100
// Options, and 27 price changes can be 4.

const cents = (value) => {
  const number = value === null || value === undefined || value === '' ? NaN : Number(value)
  return Number.isFinite(number) ? Math.round(number * 100) : null
}

/** Whether applying the row changes the Job. */
export function rowChanges(row) {
  return row.action === 'new' || row.action === 'price_change' || Boolean(row.rename)
}

/** What the price moves, in dollars; null when there is nothing to compare. */
export function priceDifference(row) {
  const next = cents(row.price)
  const current = row.currentNotApplicable ? null : cents(row.currentPrice)
  return next === null || current === null ? null : (next - current) / 100
}

/** The number a Plan's elevations share: "1A" and "1C" are "1"; "UTILITY" is its own. */
function planNumber(plan) {
  const match = /^(\d[\d.]*X?)-?([A-Z]{1,3})$/i.exec(plan)
  return match && match[2].toUpperCase() !== 'X' ? match[1].toUpperCase() : plan
}

/** Rows by the number of their Plan, in the order they come: [[1A, 1C, 1D], [2A, 2B]]. */
export function planGroups(rows) {
  const groups = new Map()
  for (const row of rows) {
    const number = planNumber(row.plan)
    groups.set(number, [...(groups.get(number) ?? []), row])
  }
  return [...groups.values()]
}

// Two rows share a line only when everything the person reads about them is the same.
const lineKey = (row) => JSON.stringify([
  cents(row.price) ?? row.price, cents(row.hardwarePrice), row.action, cents(row.currentPrice), cents(row.currentHardwarePrice),
  row.currentNotApplicable, row.rename, row.blocked, row.check, row.note, row.flags.map((flag) => [flag.level, flag.message]),
])

/** [{ key, kind, option, description, lines: [{ key, rows }] }]; a Plan or Utility line is its own entry. */
export function reviewEntries(rows) {
  const entries = new Map()
  for (const row of rows) {
    const key = row.kind === 'option'
      ? `option|${row.option.toUpperCase()}|${row.description.toLowerCase()}`
      : `plan|${row.index}`
    if (!entries.has(key)) {
      entries.set(key, { key, kind: row.kind, option: row.option, description: row.description, planName: row.planName, lines: new Map() })
    }
    const { lines } = entries.get(key)
    const same = lineKey(row)
    if (lines.has(same)) lines.get(same).push(row)
    else lines.set(same, [row])
  }
  const list = [...entries.values()].map((entry) => ({
    ...entry,
    lines: [...entry.lines.values()].map((own) => ({ key: `${entry.key}|${own[0].index}`, rows: own })),
  }))
  const plans = list.filter((entry) => entry.kind !== 'option')
  const options = list.filter((entry) => entry.kind === 'option')
    .sort((a, b) => a.option.localeCompare(b.option, 'en', { numeric: true, sensitivity: 'base' }))
  return [...plans, ...options]
}

export function matchesView(row, view) {
  if (view === 'changes') return rowChanges(row)
  if (view === 'review') return rowNeedsReview(row)
  if (view === 'same') return row.action === 'same' && !row.rename
  return true
}

/** The rows of a view with a Plan and the words searched (OPT #, description or Plan). */
export function visibleRows(rows, { view, plan = '', search = '' }) {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return rows.filter((row) => {
    if (!matchesView(row, view) || (plan && row.plan !== plan)) return false
    const text = `${row.option} ${row.description} ${row.plan} ${row.planName}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
}

/**
 * Where a price is: "Page 2", "Pages 9, 16". The page comes first and the only file is not named, as
 * every price would repeat it; with several files, the name follows: "Page 3, contract.pdf".
 */
export function shortSource(rows, files) {
  const sources = [...new Set(rows.map((row) => row.source).filter(Boolean))]
  const only = files.length === 1 ? files[0].name : null
  const places = sources.map((source) => {
    const match = /^(.+), page (\d+)$/i.exec(source)
    return match ? { file: match[1], page: Number(match[2]) } : { file: '', text: only ? source.replace(`${only}, `, '') : source }
  })
  const [first] = places
  if (!first) return ''
  if (places.some((place) => !place.page || place.file !== first.file)) {
    return places.map((place) => place.text ?? `Page ${place.page}, ${place.file}`).join('; ')
  }
  const pages = places.map((place) => place.page).sort((a, b) => a - b)
  return `${pages.length > 1 ? 'Pages' : 'Page'} ${pages.join(', ')}${only ? '' : `, ${first.file}`}`
}

/** How many changes Apply saves, from the counts of the comparison. */
export function changeCount(counts) {
  return ['plans_new', 'plans_changed', 'plans_renamed', 'options_new', 'options_changed']
    .reduce((total, key) => total + Number(counts?.[key] ?? 0), 0)
}

/**
 * The comparison leaves out the rows that are not applied. What it said of them before is kept, so
 * a Plan that is left out still shows its price and can be put back.
 */
export function mergeComparedRows(known, preview) {
  const rows = new Map(known)
  for (const row of preview?.rows ?? []) rows.set(Number(row.index), row)
  return rows
}
