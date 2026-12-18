// Which PDFs the page of an Extra / CO offers to look at next to it: only the builder's POs of this
// Extra / CO. That is the orders the database matched to its lines, and the orders of its Job that carry
// its PO / CO # (or the PO number of one of its lines) even when no line could be matched to them. The
// other PDFs of the Job are not offered. Nothing here touches the network or React.

const lotsText = (lots) => (lots.length === 1 ? `Lot ${lots[0]}` : `Lots ${lots.join(', ')}`)

/** A PO number as it is compared: "4400102/247" and "4400102 247" are the same number. */
export function poNumberKey(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
}

/** The numbers an order may carry to belong to this Extra / CO: its PO / CO # and its lines' PO numbers. */
export function changeOrderPoNumbers(order) {
  const keys = [order?.poCoNumber, ...(order?.lines ?? []).map((line) => line.poNumber)]
    .map(poNumberKey)
    .filter(Boolean)
  return [...new Set(keys)]
}

/** The page an order starts on in its PDF: the first of its pages, 1 when they were not read. */
function firstPage(pages) {
  const numbers = (pages ?? []).map(Number).filter((page) => Number.isInteger(page) && page > 0)
  return numbers.length > 0 ? Math.min(...numbers) : 1
}

/**
 * The documents, in the order they are offered: `[{ key, poId, number, title, subtitle, file, page, level }]`.
 * `pos` is the summary of the POs behind the lines (`summarizeLinePos().pos`); `orders` every order read
 * from the PDFs of the Job (`toPoOrder`), which gives the page each one starts on; `files` the PO PDFs of
 * the Job; `numbers` what `changeOrderPoNumbers` gives. One PDF with several orders of this Extra / CO is
 * listed once per order, each opening at its own page.
 */
export function poDocuments({ pos = [], orders = [], files = [], numbers = [] } = {}) {
  const pagesById = new Map(orders.map((item) => [String(item.id), item.pages]))
  const matched = pos.map((po) => ({
    key: `po-${po.poId}`,
    poId: po.poId,
    number: po.number ?? '',
    title: `${po.kindLabel} ${po.number || '(no number printed)'}`,
    subtitle: [
      po.lots.length > 0 ? lotsText(po.lots) : '',
      po.places > 0 ? `${po.places} line${po.places === 1 ? '' : 's'} with no Lot` : '',
    ].filter(Boolean).join(' · '),
    file: po.file,
    page: firstPage(pagesById.get(String(po.poId))),
    level: po.level,
  }))

  const wanted = new Set(numbers.map(poNumberKey).filter(Boolean))
  const shown = new Set(matched.map((item) => String(item.poId)))
  const fileById = new Map(files.map((file) => [String(file.id), file]))
  const numbered = orders
    .filter((item) => !shown.has(String(item.id)))
    .filter((item) => wanted.has(poNumberKey(item.number)))
    .filter((item) => fileById.has(String(item.fileId)))
    .map((item) => ({
      key: `po-${item.id}`,
      poId: item.id,
      number: item.number,
      title: `${item.kindLabel} ${item.number}`,
      subtitle: 'Same number as this Extra / CO',
      file: fileById.get(String(item.fileId)),
      page: firstPage(item.pages),
      level: 'NUMBER',
    }))

  // Once the Extra / CO has an order with its own number, an order with another number that only shares a
  // Lot with it is most likely another Extra / CO's: it is left to the Purchase Orders card.
  const all = [...matched, ...numbered]
  const own = (item) => wanted.has(poNumberKey(item.number))
  return all.some(own) ? all.filter((item) => own(item) || item.level !== 'LOT') : all
}

/**
 * The builder's POs the form of an Extra / CO offers to look at while it is filled: the order it was filled from
 * (`orderId`, chosen in "Fill from the builder's PO" or opened from a PDF) first, then every other order of the Job
 * that carries its PO / CO #. `orders` and `files` are the orders and PDFs of the Job (`toPoOrder`, `toPoFile`).
 * Same shape as `poDocuments`; an order whose PDF is not among `files` is left out.
 */
export function formPoDocuments({ orders = [], files = [], poCoNumber = '', orderId = '' } = {}) {
  const fileById = new Map(files.map((file) => [String(file.id), file]))
  const wanted = poNumberKey(poCoNumber)
  const picked = String(orderId ?? '')
  return orders
    .filter((item) => fileById.has(String(item.fileId)))
    .filter((item) => (picked && String(item.id) === picked) || (wanted && poNumberKey(item.number) === wanted))
    .sort((left, right) => Number(String(right.id) === picked) - Number(String(left.id) === picked))
    .map((item) => ({
      key: `po-${item.id}`,
      poId: item.id,
      number: item.number ?? '',
      title: `${item.kindLabel} ${item.number || '(no number printed)'}`,
      subtitle: String(item.id) === picked ? 'Filled from this order' : 'Same number as this Extra / CO',
      file: fileById.get(String(item.fileId)),
      page: firstPage(item.pages),
      level: 'NUMBER',
    }))
}

/** The address of a PDF opened at a page, fitted to the width of its frame and without the side list of pages. */
export function pdfPageUrl(url, page) {
  return `${url}#${Number(page) > 1 ? `page=${Number(page)}&` : ''}navpanes=0&view=FitH`
}
