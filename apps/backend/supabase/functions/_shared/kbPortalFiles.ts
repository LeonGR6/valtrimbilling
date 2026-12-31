// Downloads the PDFs of some KB Home orders: sign in once, and for each order ask for its PDF, check that it is the one
// of that order, read it and hand it over to be saved. A PDF that names another order or Lot is never saved; one with
// another total is kept to look at, and its numbers are not used.

import { isPdfOfOrder, type KbPdfOrder, readKbOrder } from './kbOrderPdf.ts'
import { type KbOrder, type KbOrderType, KbPortalError } from './kbPortal.ts'
import type { PageContent } from './releaseTypes.ts'

// Each PDF takes seven requests at a calm pace; the function has to answer before it is cut.
const PART_MS = 90_000
const FAILURES_IN_A_ROW = 3

export interface WantedOrder {
  orderNumber: string
  communityId: string
  type: KbOrderType
}

export interface OrderFile {
  pdf: Uint8Array
  pages: number
  /** READ: its values can be used. REVIEW: a Work Order that could not be read well. VIEW: another kind, only to look at. */
  status: 'READ' | 'REVIEW' | 'VIEW'
  order: KbPdfOrder | null
  problems: string[]
}

export interface FilesPortal {
  signIn(vendorId: string, password: string): Promise<void>
  openSearch(): Promise<{ division: { code: string } }>
  orderPdf(communityId: string, type: KbOrderType, orderNumber: string): Promise<{ order: KbOrder; pdf: Uint8Array }>
}

export interface FilesStore {
  save(orderNumber: string, file: OrderFile): Promise<void>
  fail(orderNumber: string, code: string, message: string): Promise<void>
}

export type ReadPdf = (pdf: Uint8Array) => Promise<{ pageCount: number; pages: PageContent[] }>

/** What is wrong with the file of one order; the others go on. */
export class WrongFile extends Error {
  constructor(readonly code: 'UNREADABLE' | 'WRONG_DOCUMENT', message: string) {
    super(message)
  }
}

const lotKey = (lot: string) => lot.trim().toUpperCase().replace(/^0+(?=.)/, '')

/** Checks and reads the PDF the portal gave for `listed`, the order as its list shows it. */
export async function readOrderFile(listed: Pick<KbOrder, 'orderNumber' | 'lot' | 'type' | 'amountCents'>, pdf: Uint8Array, readPdf: ReadPdf): Promise<OrderFile> {
  let content
  try {
    content = await readPdf(pdf)
  } catch {
    throw new WrongFile('UNREADABLE', 'The PDF of KB Home could not be opened.')
  }
  if (!isPdfOfOrder(content.pages, listed.orderNumber)) {
    throw new WrongFile('WRONG_DOCUMENT', `KB Home gave a PDF that does not name order ${listed.orderNumber}. It was not saved.`)
  }
  const file = { pdf, pages: content.pageCount }
  if (listed.type !== 'Work Order') return { ...file, status: 'VIEW', order: null, problems: [] }

  const order = readKbOrder(content.pages)
  if (!order) return { ...file, status: 'REVIEW', order: null, problems: ['The PDF is not laid out like the other Work Orders.'] }
  if (order.orderNumber !== listed.orderNumber || lotKey(order.lot) !== lotKey(listed.lot)) {
    throw new WrongFile('WRONG_DOCUMENT', `KB Home gave the PDF of order ${order.orderNumber}, Lot ${order.lot}. It was not saved.`)
  }
  if (order.problems.length === 0 && order.totalCents !== listed.amountCents) {
    order.problems.push('The total of the PDF is not the amount KB Home lists for the order.')
  }
  return { ...file, status: order.problems.length ? 'REVIEW' : 'READ', order, problems: order.problems }
}

export interface SavedFile {
  fileId: number
  path: string
  order: Pick<KbOrder, 'orderNumber' | 'lot' | 'type' | 'amountCents'>
}

/** Reads again PDFs that are already saved. Answers how many can be used now; the others stay as they were. */
export async function rereadFiles(
  files: SavedFile[],
  load: (path: string) => Promise<Uint8Array>,
  save: (fileId: number, file: OrderFile) => Promise<void>,
  readPdf: ReadPdf,
) {
  let read = 0
  for (const { fileId, path, order } of files) {
    try {
      const file = await readOrderFile(order, await load(path), readPdf)
      if (file.status === 'REVIEW') continue
      await save(fileId, file)
      read += 1
    } catch (error) {
      if (!(error instanceof WrongFile)) throw error
    }
  }
  return read
}

const ofOneOrder = (error: unknown) =>
  error instanceof WrongFile ||
  (error instanceof KbPortalError && ['ORDER_NOT_FOUND', 'COMMUNITY_NOT_FOUND', 'PORTAL_CHANGED'].includes(error.code))

export async function downloadFiles(
  portal: FilesPortal,
  store: FilesStore,
  readPdf: ReadPdf,
  account: { division: string; vendorId: string; password: string },
  wanted: WantedOrder[],
  now: () => number = Date.now,
) {
  const startedAt = now()
  await portal.signIn(account.vendorId, account.password)
  const search = await portal.openSearch()
  if (search.division.code !== account.division) {
    throw new KbPortalError('WRONG_DIVISION', `The saved sign-in opens division ${search.division.code}, not ${account.division}.`)
  }
  let saved = 0
  let inARow = 0
  for (const { orderNumber, communityId, type } of wanted) {
    if (now() - startedAt >= PART_MS) break
    try {
      const { order, pdf } = await portal.orderPdf(communityId, type, orderNumber)
      await store.save(orderNumber, await readOrderFile(order, pdf, readPdf))
      saved += 1
      inARow = 0
    } catch (error) {
      if (!ofOneOrder(error)) throw error
      const { code, message } = error as WrongFile | KbPortalError
      await store.fail(orderNumber, code, message)
      inARow += 1
      // Not one odd order: the portal itself changed.
      if (inARow === FAILURES_IN_A_ROW) throw new KbPortalError('PORTAL_CHANGED', message)
    }
  }
  return saved
}
