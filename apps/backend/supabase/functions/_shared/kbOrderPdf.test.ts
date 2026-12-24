import { assertEquals } from '@std/assert'
import { isPdfOfOrder, readKbOrder } from './kbOrderPdf.ts'
import { type SampleOrder, sampleKbOrderPdf } from './kbOrderPdfSample.ts'
import { readReleasePdf } from './releasePdf.ts'

// Invented orders, drawn like the PDFs of KB Home.
const read = async (order: Partial<SampleOrder> = {}) =>
  (await readReleasePdf(await sampleKbOrderPdf({ orderNumber: '101', ...order }), { maxContentPages: 20 })).pages

const OPTIONS = [
  { code: '2000001', name: 'Sample Garage Door', amount: 600 },
  { code: 'VT-1', name: 'Sample Hardware', amount: 40, quantity: 2 },
  { code: '2000002', name: 'Sample Patio', amount: 0 },
]

Deno.test('reads the house, the base and every Option of a Work Order', async () => {
  const order = readKbOrder(await read({ options: OPTIONS }))!
  assertEquals({ ...order, options: order.options.map(({ code, name, quantity, amountCents }) => [code, name, quantity, amountCents]) }, {
    orderNumber: '101', revision: '1', orderDate: '2026-12-16', revisionDate: '2026-12-16', pricingDate: '2026-12-14',
    community: 'Sample Oaks', lot: '043', address: '100 Sample Way, Sample City, CA 90000',
    plan: '1000-200', elevation: 'D', orientation: 'Right', colorScheme: '11',
    baseCents: 140000, totalCents: 204000, problems: [],
    options: [['2000001', 'Sample Garage Door', 1, 60000], ['VT-1', 'Sample Hardware', 2, 4000], ['2000002', 'Sample Patio', 1, 0]],
  })
  assertEquals(order.options[0].lines, [{ item: 'Interior Trim Options', quantity: 1, unitPriceCents: 60000, amountCents: 60000 }])
})

Deno.test('Options at no cost say a word instead of an amount, and a revised order has one more column', async () => {
  const free = ['STD', 'N/C', 'N/A', 'TBD'].map((word, at) => ({ code: `300000${at}`, name: `Sample ${at}`, amount: 0, word }))
  const order = readKbOrder(await read({ options: [...OPTIONS, ...free], change: true, revision: '2' }))!
  assertEquals([order.revision, order.totalCents, order.problems], ['2', 204000, []])
  assertEquals(order.options.map(({ quantity, amountCents }) => [quantity, amountCents]), [[1, 60000], [2, 4000], [1, 0], [1, 0], [1, 0], [1, 0], [1, 0]])
  // A word where there was a price is not zero.
  const odd = readKbOrder(await read({ options: [{ code: '3000000', name: 'Sample', amount: 25, word: 'STD' }] }))!
  assertEquals(odd.problems.length, 2)
})

Deno.test('an order without Options, and one KB Home takes money back with', async () => {
  const plain = readKbOrder(await read())!
  assertEquals([plain.baseCents, plain.totalCents, plain.options, plain.problems], [140000, 140000, [], []])
  const back = readKbOrder(await read({ base: -100.5 }))!
  assertEquals([back.baseCents, back.totalCents, back.problems], [-10050, -10050, []])
})

Deno.test('an order of several pages is read whole', async () => {
  const many = Array.from({ length: 30 }, (_, at) => ({ code: `20${String(at).padStart(5, '0')}`, name: `Sample Option ${at}`, amount: 10 + at }))
  const pages = await read({ options: many })
  const order = readKbOrder(pages)!
  assertEquals(pages.length > 1, true)
  assertEquals([order.options.length, order.options.at(-1)!.amountCents, order.options.every(({ quantity }) => quantity === 1), order.problems], [30, 3900, true, []])
})

Deno.test('a community name in two lines is one, and its total is not an Option', async () => {
  const order = readKbOrder(await read({ options: OPTIONS, placeStart: 'Sample Village At The', place: 'Oaks/12345/043' }))!
  assertEquals([order.community, order.lot, order.address], ['Sample Village At The Oaks', '043', '100 Sample Way, Sample City, CA 90000'])
  assertEquals([order.options.map(({ amountCents }) => amountCents), order.totalCents, order.problems], [[60000, 4000, 0], 204000, []])
})

Deno.test('lines that do not add up are told, never used in silence', async () => {
  const order = readKbOrder(await read({ options: OPTIONS, total: 2000 }))!
  assertEquals(order.problems, ['The lines of the order do not add up to its total.'])
})

Deno.test('values that are not there stay empty', async () => {
  const order = readKbOrder(await read({ plan: '', elevation: '', orientation: '', color: '', city: 'Sample City' }))!
  assertEquals([order.plan, order.elevation, order.orientation, order.colorScheme, order.address], [null, null, null, null, null])
})

Deno.test('the file has to name the very order that was asked for', async () => {
  const pages = await read({ orderNumber: '123456789' })
  assertEquals(['123456789', '12345678', '23456789', '101', ''].map((number) => isPdfOfOrder(pages, number)), [true, false, false, false, false])
})

Deno.test('another document is not read as a Work Order', () => {
  const run = { text: 'Something else 101', x: 20, y: 700, width: 80, height: 8 }
  assertEquals(readKbOrder([{ page: 1, width: 612, height: 792, rotation: 0, runs: [run], widgets: [] }]), null)
  assertEquals(readKbOrder([]), null)
})
