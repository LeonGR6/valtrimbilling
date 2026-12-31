// The builder POs that go into the Package PDF of an Extra / CO: the surest PO of each of its lines (the same ones its
// page shows), each once. A PDF can hold several orders, so only the pages of the order are taken when they were read.
// Pure; the reading lives in services/changeOrderPackagePos.js.

const byNumber = (left, right) => String(left.number).localeCompare(String(right.number), undefined, { numeric: true })

/**
 * The POs behind the lines of an Extra / CO, once each and by number: `{ poId, number, kindLabel, issuedDate, file,
 * lineCount }`. `matches` as `listLinePoMatches` gives them; only the surest of each line (`isBest`) count.
 */
export function pickChangeOrderPos(matches = []) {
  const pos = new Map()
  for (const match of matches) {
    if (!match.isBest || !match.file?.storagePath) continue
    const entry = pos.get(match.poId) ?? {
      poId: match.poId,
      number: match.number,
      kindLabel: match.kindLabel,
      issuedDate: match.issuedDate,
      file: match.file,
      lines: new Set(),
    }
    entry.lines.add(String(match.lineId))
    pos.set(match.poId, entry)
  }
  return [...pos.values()]
    .map(({ lines, ...entry }) => ({ ...entry, lineCount: lines.size }))
    .sort(byNumber)
}

/**
 * The pages of a PDF of `pageCount` pages to keep for an order printed on `pages` (1-based, as read), as 0-based
 * indexes in order and once each. All of them when the pages were not read or none of them is in the PDF.
 */
export function pageIndexesToKeep(pages = [], pageCount = 0) {
  const kept = [...new Set((pages ?? []).map(Number))]
    .filter((page) => Number.isInteger(page) && page >= 1 && page <= pageCount)
    .sort((left, right) => left - right)
    .map((page) => page - 1)
  return kept.length > 0 ? kept : Array.from({ length: pageCount }, (_, index) => index)
}

/** "CO #3 · 2 pages of CO #03.pdf": what a PO adds to the Package. */
export function describeChangeOrderPo(po) {
  const where = po.pages?.length > 0
    ? `${po.pages.length === 1 ? 'page' : 'pages'} ${po.pages.join(', ')} of ${po.file.name}`
    : po.file.name
  return `${po.kindLabel} ${po.number || '(no number printed)'} · ${where}`
}
