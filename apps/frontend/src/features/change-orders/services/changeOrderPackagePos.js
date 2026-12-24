import { requireSupabase } from '../../../services/api.js'
import { pageIndexesToKeep, pickChangeOrderPos } from '../utils/changeOrderPackagePos.js'
import { downloadPoFile, listLinePoMatches } from './changeOrderPoFileRepository.js'

export { describeChangeOrderPo, pageIndexesToKeep, pickChangeOrderPos } from '../utils/changeOrderPackagePos.js'

/** The POs of an Extra / CO for its Package PDF, with the pages each order was read on (`pages`, empty when not read). */
export async function loadChangeOrderPackagePos(changeOrderId) {
  const pos = pickChangeOrderPos(await listLinePoMatches(Number(changeOrderId)))
  if (pos.length === 0) return []

  const client = await requireSupabase()
  const { data, error } = await client
    .from('change_order_pos')
    .select('id, pages')
    .in('id', pos.map((po) => po.poId))
  if (error) throw new Error(error.message || 'The pages of the Purchase Orders could not be read.', { cause: error })
  const pagesOf = new Map((data ?? []).map((row) => [String(row.id), row.pages ?? []]))
  return pos.map((po) => ({ ...po, pages: pagesOf.get(String(po.poId)) ?? [] }))
}

/** The PDF of one PO of the Extra / CO, only the pages of its order. */
export async function changeOrderPoBytes(po) {
  const blob = await downloadPoFile(po.file)
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const { PDFDocument } = await import('@cantoo/pdf-lib')
  const source = await PDFDocument.load(bytes, { ignoreEncryption: true })
  const keep = pageIndexesToKeep(po.pages, source.getPageCount())
  if (keep.length === source.getPageCount()) return bytes

  const output = await PDFDocument.create()
  const pages = await output.copyPages(source, keep)
  for (const page of pages) output.addPage(page)
  return output.save()
}
