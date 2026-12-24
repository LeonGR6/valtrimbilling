// Reads the PDF of a KB Home order: which house it is for, and what each line pays. Pure: it works on the text and its
// position that releasePdf.ts takes out of the file (kbOrderPdf.test.ts). No AI: every value is printed text.
//
// Two answers, on purpose apart:
//   isPdfOfOrder  whether the file is the one that was asked for. When it is not, the file is not kept.
//   readKbOrder   what a Work Order says. When a line cannot be read or the lines do not add up to the total,
//                 `problems` says so, and nobody may use its numbers.

import type { PageContent, TextRun } from './releaseTypes.ts'

export interface KbPdfLine {
  item: string
  quantity: number | null
  unitPriceCents: number | null
  amountCents: number
}

export interface KbPdfOption {
  code: string
  name: string
  /** How many of it the house has, from "Option details"; null when it is not listed there. */
  quantity: number | null
  amountCents: number
  lines: KbPdfLine[]
}

export interface KbPdfOrder {
  orderNumber: string
  /** The number after the dash, "123456789-1" → "1". */
  revision: string
  orderDate: string | null
  revisionDate: string | null
  pricingDate: string | null
  community: string
  lot: string
  address: string | null
  plan: string | null
  elevation: string | null
  orientation: string | null
  colorScheme: string | null
  baseCents: number
  options: KbPdfOption[]
  totalCents: number
  problems: string[]
}

const clean = (text: string) => text.replace(/\s+/g, ' ').trim()
const right = (run: TextRun) => run.x + run.width

interface Row {
  y: number
  runs: TextRun[]
}

/** The runs of a page by line, from the top, each line from the left. */
function rowsOf(page: PageContent): Row[] {
  const rows: Row[] = []
  for (const run of [...page.runs].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const row = rows.at(-1)
    if (row && Math.abs(row.y - run.y) <= 2) row.runs.push(run)
    else rows.push({ y: run.y, runs: [run] })
  }
  for (const row of rows) row.runs.sort((a, b) => a.x - b.x)
  return rows
}

function toCents(text: string): number | null {
  const match = clean(text).match(/^(\()?(-)?\$?((?:\d{1,3}(?:,\d{3})+|\d+))\.(\d{2})(\))?$/)
  if (!match || Boolean(match[1]) !== Boolean(match[5])) return null
  const cents = Number(match[3].replace(/,/g, '')) * 100 + Number(match[4])
  return cents !== 0 && (match[1] || match[2]) ? -cents : cents
}

function toDate(text: string | null) {
  const match = text?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (!match) return null
  const iso = `${match[3]}-${match[1].padStart(2, '0')}-${match[2].padStart(2, '0')}`
  const date = new Date(`${iso}T00:00:00Z`)
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso ? null : iso
}

/** Whether the PDF names that order. It is the only proof: KB Home gives the file of the session, not of a number. */
export function isPdfOfOrder(pages: PageContent[], orderNumber: string) {
  const named = new RegExp(`(^|\\D)${orderNumber}(\\D|$)`)
  return /^\d+$/.test(orderNumber) && pages.some((page) => page.runs.some(({ text }) => named.test(text)))
}

// The labels of the top of the page. A value is the first text at the right of its label, before the next label.
const LABELS = [
  'Page', 'Work order', 'Work order date', 'Revision date', 'Our account number', 'Terms of payment',
  'Agreement description', 'Trade type', 'House plan', 'Elevation', 'Lot orientation', 'Color scheme',
  'Superintendent', 'Telephone', 'Email', 'Pricing effectivity date',
]

function valueOf(rows: Row[], label: string): string | null {
  for (const { runs } of rows) {
    // The title of the page, "Work order", is in the same line as the label.
    for (const [at, { text }] of runs.entries()) {
      const value = clean(text) === label && runs[at + 1] ? clean(runs[at + 1].text) : ''
      if (value && !LABELS.includes(value)) return value
    }
  }
  return null
}

const COLUMNS = ['Item', 'Description', 'Quantity', 'Unit', 'Unit price', 'Supplement', 'Sales tax', 'Amount'] as const
type Column = typeof COLUMNS[number]

const headingsOf = (row: Row, wanted: readonly string[]) => {
  const found = new Map(row.runs.map((run) => [clean(run.text), run]))
  return wanted.every((name) => found.has(name)) ? found : null
}

/** "D - 1000-200 Elevation D" → "D". */
function elevationOf(text: string | null) {
  const code = text?.split(/\s+-\s+/)[0].trim().toUpperCase() ?? ''
  return code && code.length <= 20 ? code : null
}

/** "1000-200 - 1000-200" → "1000-200": the code and its name are often the same words. */
function planOf(text: string | null) {
  if (!text) return null
  const at = text.length / 2 - 1.5
  return Number.isInteger(at) && text.slice(at, at + 3) === ' - ' && text.slice(0, at) === text.slice(at + 3) ? text.slice(0, at) : text
}

/** The house: "Sample Oaks/12345/043" (a long name takes two lines) and, under it, its street and city, all in the left column. */
function houseOf(rows: Row[], from: number, to: number) {
  const left = rows.slice(from, to).map(({ runs }) => runs[0]).filter((run) => run && run.x < 170).map(({ text }) => clean(text))
  const at = left.findIndex((text) => /^.+\/[^/]*\/[^/]+$/.test(text))
  if (at < 0) return null
  const parts = left[at].split('/')
  const lines = left.slice(at + 1).filter((text) => !LABELS.includes(text) && !/^USA$/i.test(text))
  // Without a ZIP code it is not a whole address.
  const whole = lines.length >= 2 && /\b[A-Z]{2} \d{5}(-\d{4})?$/.test(lines.at(-1)!)
  return {
    place: left[at],
    community: [...left.slice(0, at), parts.slice(0, -2).join('/')].join(' '),
    lot: parts.at(-1)!,
    address: whole ? lines.join(', ') : null,
  }
}

/** What a Work Order says, or null when the page is not laid out like one. */
export function readKbOrder(pages: PageContent[]): KbPdfOrder | null {
  const problems: string[] = []
  const first = pages[0] ? rowsOf(pages[0]) : []
  const number = valueOf(first, 'Work order')?.match(/^(\d+)-(\d+)$/)
  const tableAt = first.findIndex((row) => headingsOf(row, COLUMNS))
  const houseAt = first.findIndex(({ runs }) => runs.some(({ text }) => clean(text) === 'House plan'))
  if (!number || tableAt < 0 || houseAt < 0 || houseAt > tableAt) return null
  const house = houseOf(first, houseAt, tableAt)
  if (!house) return null

  let baseCents = 0
  let linesTotal = 0
  let totalCents: number | null = null
  const options: KbPdfOption[] = []
  const quantities = new Map<string, number>()
  let part: 'LINES' | 'BETWEEN' | 'DETAILS' = 'LINES'
  // null = the base house.
  let option: KbPdfOption | null = null
  let grouped = false
  let titleOpen = false
  let detailColumns: Map<string, TextRun> | null = null

  for (const page of pages) {
    const rows = rowsOf(page)
    let columns: [Column, number][] | null = null
    for (const row of rows) {
      const texts = row.runs.map(({ text }) => clean(text))
      const grandTotal = texts.includes('Grand total')
      if (grandTotal) {
        totalCents = toCents(texts.at(-1)!)
        continue
      }
      const headings = headingsOf(row, COLUMNS)
      if (headings) {
        columns = COLUMNS.map((name) => [name, headings.get(name)!.x])
        continue
      }
      if (texts[0] === 'Option details') {
        part = 'DETAILS'
        continue
      }
      if (part === 'DETAILS') {
        const found = headingsOf(row, ['Option', 'Description', 'Quantity'])
        if (found) {
          detailColumns = found
          continue
        }
        // The number under "Quantity"; a revised order also has a "Change" column after it. The lines without a code are
        // the description.
        const from = detailColumns?.get('Quantity')?.x ?? Infinity
        const until = detailColumns?.get('Change')?.x ?? Infinity
        const quantity = row.runs.find((run) => right(run) >= from && run.x < until && /^\d+(\.\d+)?$/.test(clean(run.text)))
        if (quantity && row.runs.length > 1) {
          const code = texts[0].toUpperCase()
          quantities.set(code, (quantities.get(code) ?? 0) + Number(clean(quantity.text)))
        }
        continue
      }
      if (part !== 'LINES' || !columns) continue
      // It has the whole name in one line, where the house may have only its end.
      if (texts.some((text) => text.endsWith(`${house.place} total`))) {
        part = 'BETWEEN'
        continue
      }

      // A value belongs to the last column that starts before the value ends: the numbers are aligned to the right.
      const cells = new Map<Column, string>()
      for (const run of row.runs) {
        const column = [...columns].reverse().find(([name, x]) => (name === 'Item' ? true : right(run) > x))![0]
        const place = run.x < columns[1][1] - 60 ? 'Item' : column
        cells.set(place, clean([cells.get(place), run.text].filter(Boolean).join(' ')))
      }
      const item = cells.get('Item') ?? ''
      const amountText = cells.get('Amount')
      if (!amountText) {
        const title = cells.size === 1 ? item : ''
        const named = title.match(/^([A-Z0-9][A-Z0-9.-]*)\s+-\s+(.+)$/i)
        if (/^base house$/i.test(title)) {
          option = null
          grouped = true
          titleOpen = false
        } else if (named) {
          option = { code: named[1].toUpperCase(), name: named[2], quantity: null, amountCents: 0, lines: [] }
          options.push(option)
          grouped = true
          titleOpen = true
        } else if (title && titleOpen && option) {
          // A long name goes on in the next line.
          option.name = `${option.name} ${title}`
        }
        continue
      }
      titleOpen = false
      // An Option at no cost has a word there: STD (standard), N/C (no charge), N/A, TBD... with a unit price and a
      // supplement of 0.00. The total of the order still has to add up.
      const free = /^[A-Z][A-Z/. ]{0,14}$/i.test(amountText) && ['Unit price', 'Supplement'].every((name) => toCents(cells.get(name as Column) ?? '') === 0)
      const amountCents = toCents(amountText) ?? (free ? 0 : null)
      if (amountCents === null || !grouped) {
        problems.push('A line of the order could not be read.')
        continue
      }
      const quantity = [cells.get('Quantity'), cells.get('Unit')].join(' ').match(/\d+(?:,\d{3})*(?:\.\d+)?/)
      const line: KbPdfLine = {
        item, amountCents,
        quantity: quantity ? Number(quantity[0].replace(/,/g, '')) : null,
        unitPriceCents: toCents(cells.get('Unit price') ?? ''),
      }
      linesTotal += amountCents
      if (option) {
        option.amountCents += amountCents
        option.lines.push(line)
      } else baseCents += amountCents
    }
  }

  // The same Option can come in two groups.
  const merged = new Map<string, KbPdfOption>()
  for (const found of options) {
    const same = merged.get(found.code)
    if (same) {
      same.amountCents += found.amountCents
      same.lines.push(...found.lines)
    } else merged.set(found.code, found)
  }
  for (const found of merged.values()) found.quantity = quantities.get(found.code) ?? null

  if (totalCents === null) problems.push('The total of the order could not be read.')
  else if (totalCents !== linesTotal) problems.push('The lines of the order do not add up to its total.')

  const plan = valueOf(first, 'House plan')
  return {
    orderNumber: number[1],
    revision: number[2],
    orderDate: toDate(valueOf(first, 'Work order date')),
    revisionDate: toDate(valueOf(first, 'Revision date')),
    pricingDate: toDate(valueOf(first, 'Pricing effectivity date')),
    community: house.community,
    lot: house.lot,
    address: house.address,
    plan: planOf(plan),
    elevation: elevationOf(valueOf(first, 'Elevation')),
    orientation: valueOf(first, 'Lot orientation'),
    colorScheme: valueOf(first, 'Color scheme'),
    baseCents,
    options: [...merged.values()],
    totalCents: totalCents ?? 0,
    problems: [...new Set(problems)],
  }
}
