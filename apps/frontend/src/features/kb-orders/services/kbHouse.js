// What the PDFs of KB Home say of a Lot, in words for the page. Pure: no I/O (tests/kb-house.test.mjs).
// The comparison itself comes from the database (private.kb_portal_lot_pdf, migration 20270108137200).

import { formatMoney } from '../../../utils/format.js'

const money = (value) => (value === null || value === undefined ? '—' : formatMoney(value))

/** How an Option of the PDF compares with Valtrim. `ok`: nothing to look at. */
export const OPTION_STATE = {
  SAME: { label: 'Same', ok: true },
  FREE: { label: 'No cost', ok: true },
  IN_BASE: { label: 'In the KB base', ok: true },
  DIFFERENT: { label: 'Other amount', ok: false },
  ONLY_KB: { label: 'Not in Valtrim', ok: false },
  ONLY_VALTRIM: { label: 'Not in KB Home', ok: false },
  NO_PRICE: { label: 'No price in Valtrim', ok: false },
}

export const oddOptions = (options) => (options ?? []).filter((option) => !OPTION_STATE[option.state]?.ok)

/** "2000001: KB Home $90.00, Valtrim $100.00" */
export function describeOption({ code, kb, valtrim, state }) {
  if (state === 'ONLY_KB') return `${code}: KB Home ${money(kb)}, not in the Lot`
  if (state === 'ONLY_VALTRIM') return `${code}: Valtrim ${money(valtrim)}, not in the KB Home order`
  if (state === 'NO_PRICE') return `${code}: no price in Valtrim${kb === null ? '' : `, KB Home ${money(kb)}`}`
  return `${code}: KB Home ${money(kb)}, Valtrim ${money(valtrim)}`
}

/** What can be filled in the Lot: only what it does not have. */
export const fillable = ({ pdf }) => ({
  address: pdf?.address?.state === 'EMPTY',
  elevation: pdf?.elevation?.state === 'EMPTY',
})
export const canFill = (lot) => Object.values(fillable(lot)).some(Boolean)

/** Each value that can be filled, by itself: "<house>:address" and "<house>:elevation". */
export const fillKeys = (lots, field = null) => lots.flatMap((lot) => Object.entries(fillable(lot))
  .filter(([name, empty]) => empty && (!field || name === field))
  .map(([name]) => `${houseKey(lot)}:${name}`))

/** What is asked to be filled: the values nobody took out (`left`), and only the Lots that still have one. */
export function fillItems(lots, left) {
  const chosen = new Set(fillKeys(lots).filter((key) => !left.includes(key)))
  return lots
    .map(({ division, communityId, lotKey }) => {
      const key = houseKey({ division, communityId, lotKey })
      return { division, communityId, lotKey, address: chosen.has(`${key}:address`), elevation: chosen.has(`${key}:elevation`) }
    })
    .filter(({ address, elevation }) => address || elevation)
}

const many = (number, one, several) => `${number} ${number === 1 ? one : several}`
/** "3 addresses and 1 Elevation" */
export const describeFill = ({ addresses, elevations }) => [
  addresses > 0 && many(addresses, 'address', 'addresses'), elevations > 0 && many(elevations, 'Elevation', 'Elevations'),
].filter(Boolean).join(' and ')

/** What of the house is not the same in both places. */
export function houseDifferences({ pdf }) {
  if (!pdf?.lotId) return []
  return [
    ['Plan', pdf.plan], ['Elevation', pdf.elevation], ['Address', pdf.address],
  ].filter(([, value]) => value?.state === 'DIFFERENT').map(([label, value]) => `${label}: KB Home ${value.kb}, Valtrim ${value.valtrim}`)
}

/** Whether somebody still has to approve something of the house: a value to fill, or one that is not the same. */
export const isPending = (lot) => canFill(lot) || houseDifferences(lot).length > 0

/** What waits for approval in some houses: { houses, addresses, elevations, different }. */
export const countPending = (lots) => ({
  houses: lots.filter(isPending).length,
  addresses: fillKeys(lots, 'address').length,
  elevations: fillKeys(lots, 'elevation').length,
  different: lots.filter((lot) => houseDifferences(lot).length > 0).length,
})

/** "3 addresses and 1 Elevation to fill, 2 houses with other data in KB Home" */
export const describePending = (pending) => [
  (pending.addresses > 0 || pending.elevations > 0) && `${describeFill(pending)} to fill`,
  pending.different > 0 && `${many(pending.different, 'house', 'houses')} with other data in KB Home`,
].filter(Boolean).join(', ')

export const HOUSE_VIEWS = {
  fill: canFill,
  // Only the house: its money is in KB vs Valtrim.
  differences: (lot) => houseDifferences(lot).length > 0,
  waiting: (lot) => lot.pdf?.state === 'PENDING',
  all: () => true,
}

const bySize = new Intl.Collator('en', { numeric: true })
export function filterHouses(lots, { view, search = '' }) {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  return lots
    .filter(HOUSE_VIEWS[view] ?? HOUSE_VIEWS.all)
    .filter((lot) => {
      const text = [lot.community, lot.jobCode, lot.jobCommunity, `lot ${lot.lotKey}`, lot.pdf?.plan?.valtrim, lot.pdf?.address?.kb, ...lot.orderNumbers]
        .join(' ').toLowerCase()
      return words.every((word) => text.includes(word))
    })
    .sort((left, right) => bySize.compare(left.jobCode, right.jobCode) || bySize.compare(left.lotKey, right.lotKey))
}

export const houseKey = ({ division, communityId, lotKey }) => [division, communityId, lotKey].join('_')
