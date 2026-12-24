// A PDF laid out like a KB Home Work Order, with whatever values are asked for. Only for tests and local rehearsals.

import { PDFDocument, StandardFonts } from 'npm:@cantoo/pdf-lib@2.11.1'

export interface SampleOrder {
  orderNumber: string
  revision?: string
  place?: string
  /** The start of a long community name, printed in the line above. */
  placeStart?: string
  street?: string
  city?: string
  plan?: string
  elevation?: string
  orientation?: string
  color?: string
  base?: number
  /** `word`: printed as the amount of an Option at no cost (STD, N/C, N/A). */
  options?: { code: string; name: string; amount: number; quantity?: number; word?: string }[]
  /** A revised order: one more column in "Option details". */
  change?: boolean
  /** Printed as the total instead of the sum of the lines. */
  total?: number
  note?: string
}

const money = (value: number) => {
  const text = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return value < 0 ? `(${text})` : text
}

export async function sampleKbOrderPdf(order: SampleOrder): Promise<Uint8Array> {
  const {
    orderNumber, revision = '1', place = 'Sample Oaks/12345/043', street = '100 Sample Way', city = 'Sample City, CA 90000',
    plan = '1000-200 - 1000-200', elevation = 'D - 1000-200 Elevation D', orientation = 'Right', color = '11', base = 1400, options = [],
  } = order
  const total = order.total ?? base + options.reduce((sum, option) => sum + option.amount, 0)
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  let page = pdf.addPage([612, 792])
  const put = (text: string, x: number, y: number, size = 8) => page.drawText(text, { x, y, size, font })
  const endAt = (text: string, x: number, y: number) => put(text, x - font.widthOfTextAtSize(text, 8), y)

  const headings = (y: number) => {
    for (const [text, x] of [['Item', 63], ['Description', 194], ['Quantity', 314], ['Unit', 362], ['Unit price', 392], ['Supplement', 438], ['Sales tax', 494], ['Amount', 550]] as const) put(text, x, y)
  }
  // Drawn after every label: pdf.js joins what is drawn one after the other in the same line.
  const values: [string, number, number][] = []
  put('Work order', 20, 657.5, 18)
  if (order.note) put(order.note, 20, 760, 10)
  for (const [label, value, y] of [
    ['Page', '1 of 1', 671.9], ['Work order', `${orderNumber}-${revision}`, 657.3], ['Work order date', '12/16/2026', 643],
    ['Revision date', '12/16/2026', 628.4], ['Our account number', '', 613.7], ['Terms of payment', 'Net0', 599.1],
  ] as const) {
    endAt(label, 448, y)
    values.push([value, 452, y])
  }
  for (const [text, y] of [[place, order.placeStart ? 537.2 : 547.2], [street, 526], [city, 514], ['USA', 507.3]] as const) put(text, 20, y)
  if (order.placeStart) put(order.placeStart, 20, 547.2)
  for (const [label, value, y] of [
    ['House plan', plan, 547.2], ['Elevation', elevation, 532.6], ['Lot orientation', orientation, 517.9], ['Color scheme', color, 503.3],
  ] as const) {
    endAt(label, 232, y)
    values.push([value, 236, y])
  }
  for (const [label, value, y] of [
    ['Superintendent', '', 547.2], ['Telephone', '', 532.6], ['Email', '', 517.9], ['Pricing effectivity date', '12/14/2026', 503.3],
  ] as const) {
    endAt(label, 448, y)
    values.push([value, 452, y])
  }
  for (const [value, x, y] of values) if (value) put(value, x, y)

  let y = 480.7
  headings(y)
  const next = () => {
    y -= 14.65
    if (y > 60) return
    page = pdf.addPage([612, 792])
    y = 480.7
    headings(y)
    y -= 14.65
  }
  const line = (item: string, amount: number, word = money(amount)) => {
    next()
    put(item, 20, y)
    put('1.0000 LS', 331, y)
    endAt(money(amount), 433, y)
    endAt('0.00', 484, y)
    endAt(word, 592, y)
  }
  next()
  put('Base house', 20, y)
  line('Trim and Doors Draw 1', base)
  for (const option of options) {
    next()
    put(`${option.code} - ${option.name}`, 20, y)
    line('Interior Trim Options', option.amount, option.word)
  }
  next()
  endAt(`${order.placeStart ? `${order.placeStart} ` : ''}${place} total`, 484, y)
  endAt('0.00', 534, y)
  endAt(money(total), 592, y)
  if (options.length) {
    next()
    put('Option details', 20, y, 10)
    next()
    for (const [text, x] of [['Option', 41], ['Description', 212], ['Location', 398], ['Quantity', 470]] as const) put(text, x, y)
    if (order.change) put('Change', 544, y)
    for (const option of options) {
      next()
      put(option.code, 20, y)
      put(option.name, 92, y)
      put(String(option.quantity ?? 1), 515, y)
      if (order.change) put('0', 588, y)
    }
  }
  next()
  endAt('Grand total', 484, y)
  endAt('0.00', 534, y)
  endAt(money(total), 592, y)
  return await pdf.save()
}
