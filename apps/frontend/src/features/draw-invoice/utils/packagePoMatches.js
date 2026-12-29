// What the search of a Package by the Builder's Purchase Order number shows. The call is in
// services/packagePoSearch.js.

const SOURCE_LABELS = { OPTIONS: 'PO', CHANGE_ORDER: 'PO', KB_HOME: 'KB Home order' }

/** Whether the text can be a PO number: it has a digit, and at least two letters or digits. */
export function canBePoNumber(text) {
  const key = String(text ?? '').replace(/[^A-Za-z0-9]/gu, '')
  return key.length >= 2 && /\d/u.test(key)
}

/** The rows of the database by Package: Map of its id to the labels ("PO 1274-C-000123"), each once. */
export function packagesByPo(rows) {
  const byPackage = new Map()
  for (const row of rows ?? []) {
    const id = String(row.package_id)
    const label = `${SOURCE_LABELS[row.source] ?? 'PO'} ${row.po_number}`
    const labels = byPackage.get(id) ?? []
    if (!labels.includes(label)) labels.push(label)
    byPackage.set(id, labels)
  }
  return byPackage
}

/** "PO 100, PO 101 and 3 more": a Package of many Lots can answer to many orders. */
export function describePoMatches(labels, most = 2) {
  if (!labels?.length) return ''
  const shown = labels.slice(0, most).join(', ')
  return labels.length > most ? `${shown} and ${labels.length - most} more` : shown
}
