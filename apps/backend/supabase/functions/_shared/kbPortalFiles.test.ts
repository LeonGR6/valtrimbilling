import { assertEquals, assertRejects } from '@std/assert'
import { type SampleOrder, sampleKbOrderPdf } from './kbOrderPdfSample.ts'
import { type KbOrder, KbPortalError } from './kbPortal.ts'
import { downloadFiles, type FilesPortal, type OrderFile, readOrderFile, rereadFiles, WrongFile } from './kbPortalFiles.ts'
import { readReleasePdf } from './releasePdf.ts'

const listed = (more: Partial<KbOrder> = {}): KbOrder => ({
  orderNumber: '101', community: 'Sample Oaks', lot: '043', tract: '12345', address: '100 Sample Way', description: 'Trim Carpentry Material',
  amountCents: 140000, type: 'Work Order', dateSent: '2026-12-16', dateViewed: null, currentSequence: '300', paySequence: '330', ...more,
})
const readPdf = (pdf: Uint8Array) => readReleasePdf(pdf, { maxContentPages: 20 })
const pdfOf = (order: Partial<SampleOrder> = {}) => sampleKbOrderPdf({ orderNumber: '101', ...order })
const codeOf = async (order: KbOrder, pdf: Uint8Array) => (await assertRejects(() => readOrderFile(order, pdf, readPdf), WrongFile)).code

Deno.test('the PDF of the order is read; the one of another order or Lot is refused', async () => {
  const good = await readOrderFile(listed(), await pdfOf(), readPdf)
  assertEquals([good.status, good.pages, good.order?.totalCents, good.problems], ['READ', 1, 140000, []])
  assertEquals(await codeOf(listed({ orderNumber: '102' }), await pdfOf()), 'WRONG_DOCUMENT')
  assertEquals(await codeOf(listed({ lot: '044' }), await pdfOf()), 'WRONG_DOCUMENT')
  assertEquals(await codeOf(listed(), new TextEncoder().encode('%PDF-1.4 broken')), 'UNREADABLE')
})

Deno.test('a PDF that does not add up, or not to the amount of the list, is kept to look at, without using it', async () => {
  const odd = await readOrderFile(listed(), await pdfOf({ total: 1390 }), readPdf)
  assertEquals([odd.status, odd.problems.length], ['REVIEW', 1])
  const other = await readOrderFile(listed({ amountCents: 140100 }), await pdfOf(), readPdf)
  assertEquals([other.status, other.problems.length], ['REVIEW', 1])
  const field = await readOrderFile(listed({ type: 'Field PO', amountCents: 5 }), await pdfOf(), readPdf)
  assertEquals([field.status, field.order], ['VIEW', null])
})

Deno.test('saved PDFs are read again, and only the ones that can be used now are changed', async () => {
  const order = (orderNumber: string, amountCents = 140000) => ({ orderNumber, lot: '043', type: 'Work Order' as const, amountCents })
  const pdfs: Record<string, Uint8Array> = { a: await pdfOf(), b: await pdfOf({ orderNumber: '102', total: 1390 }), c: await pdfOf() }
  const saved: [number, string][] = []
  const read = await rereadFiles(
    [{ fileId: 1, path: 'a', order: order('101') }, { fileId: 2, path: 'b', order: order('102') }, { fileId: 3, path: 'c', order: order('103') }],
    (path) => Promise.resolve(pdfs[path]),
    (fileId, file) => { saved.push([fileId, file.status]); return Promise.resolve() },
    readPdf,
  )
  assertEquals([read, saved], [1, [[1, 'READ']]])
})

function setUp(answers: Record<string, () => Promise<Uint8Array>>, division = '3020') {
  const saved: [string, OrderFile][] = []
  const failed: [string, string][] = []
  let signIns = 0
  const portal: FilesPortal = {
    signIn: () => { signIns += 1; return Promise.resolve() },
    openSearch: () => Promise.resolve({ division: { code: division } }),
    orderPdf: async (_community, _type, orderNumber) => ({ order: listed({ orderNumber }), pdf: await answers[orderNumber]() }),
  }
  const store = {
    save: (number: string, file: OrderFile) => { saved.push([number, file]); return Promise.resolve() },
    fail: (number: string, code: string) => { failed.push([number, code]); return Promise.resolve() },
  }
  const run = (now?: () => number) => downloadFiles(portal, store, readPdf, { division: '3020', vendorId: 'v', password: 'p' },
    Object.keys(answers).map((orderNumber) => ({ orderNumber, communityId: '18', type: 'Work Order' as const })), now)
  return { run, saved, failed, signIns: () => signIns }
}

Deno.test('one order that fails does not stop the others, with one sign-in', async () => {
  const { run, saved, failed, signIns } = setUp({
    101: () => pdfOf(),
    102: () => pdfOf(),
    103: () => Promise.reject(new KbPortalError('ORDER_NOT_FOUND', 'gone')),
    104: () => pdfOf({ orderNumber: '104' }),
  })
  assertEquals(await run(), 2)
  assertEquals(saved.map(([number]) => number), ['101', '104'])
  assertEquals(failed, [['102', 'WRONG_DOCUMENT'], ['103', 'ORDER_NOT_FOUND']])
  assertEquals(signIns(), 1)
})

Deno.test('it stops when the portal changed, the session is lost or the time is over', async () => {
  const wrong = setUp({ 201: () => pdfOf(), 202: () => pdfOf(), 203: () => pdfOf(), 204: () => pdfOf() })
  assertEquals((await assertRejects(wrong.run, KbPortalError)).code, 'PORTAL_CHANGED')
  assertEquals(wrong.failed.length, 3)

  const lost = setUp({ 101: () => Promise.reject(new KbPortalError('SESSION_LOST', 'again')), 104: () => pdfOf({ orderNumber: '104' }) })
  assertEquals((await assertRejects(lost.run, KbPortalError)).code, 'SESSION_LOST')
  assertEquals([lost.saved, lost.failed], [[], []])

  const late = setUp({ 101: () => pdfOf(), 104: () => pdfOf({ orderNumber: '104' }) })
  const times = [0, 1, 100_000]
  assertEquals(await late.run(() => times.shift() ?? 100_000), 1)

  const other = setUp({ 101: () => pdfOf() }, '3022')
  assertEquals((await assertRejects(other.run, KbPortalError)).code, 'WRONG_DIVISION')
})
