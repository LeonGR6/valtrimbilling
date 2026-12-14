// The approved Extras / COs that already name a Lot a Package is about to bill. Such a line was saved before the
// Sequence Sheet had the Lot ("Lot 99"), so it has no Lot of its own: the database matches it by the number it
// names (`package_lot_change_orders`), and Create Package tells the person what is already approved for that Lot.

const EVENT_ORDER = ['EXT', 'DM', 'HW']

/**
 * The Lots a saved Package bills, as ids in text, once each and in number order: the Lots of its Draw, Hardware,
 * Utility and Option lines (`record` as `drawInvoicePackageRecord` reads it). None for a cancelled Package.
 */
export function savedPackageLotIds(record) {
  if (!record || record.status === 'CANCELLED') return []
  const ids = new Set()
  for (const lines of [
    record.persistedDrawLines,
    record.persistedHardwareLines,
    record.persistedUtilityLines,
    record.persistedOptionLines,
  ]) {
    for (const { lotId } of lines ?? []) {
      if (lotId !== null && lotId !== undefined && lotId !== '') ids.add(String(lotId))
    }
  }
  return [...ids].sort((left, right) => Number(left) - Number(right))
}

/** A row of `package_lot_change_orders`: one line of an approved Extra / CO that names one of the Lots. */
export function toPackageLotChangeOrderRow(row) {
  return {
    lotId: String(row.lot_id),
    lotNumber: row.lot_number ?? '',
    changeOrderId: String(row.change_order_id),
    number: row.change_order_number ?? '',
    poCoNumber: row.po_co_number ?? '',
    lineNumber: Number(row.line_number ?? 0),
    location: row.location ?? '',
    scope: row.scope_of_work ?? '',
    amount: Number(row.amount ?? 0),
    event: EVENT_ORDER.includes(row.billing_event) ? row.billing_event : null,
  }
}

const naturally = (left, right) => String(left).localeCompare(String(right), 'en', { numeric: true })

/**
 * One entry per Lot and Extra / CO, by Lot number and then CO number: `{ key, lotId, lotNumber, changeOrderId,
 * number, poCoNumber, amount, events, ownEvent, scopes }`. `amount` adds up its lines for that Lot; `events` are
 * the events they go with (EXT, DM, HW in that order) and `ownEvent` is true when some line has none.
 */
export function groupPackageLotChangeOrders(rows = []) {
  const groups = new Map()
  for (const row of rows) {
    const key = `${row.lotId}|${row.changeOrderId}`
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        lotId: row.lotId,
        lotNumber: row.lotNumber,
        changeOrderId: row.changeOrderId,
        number: row.number,
        poCoNumber: row.poCoNumber,
        cents: 0,
        events: new Set(),
        ownEvent: false,
        scopes: [],
      })
    }
    const group = groups.get(key)
    group.cents += Math.round(row.amount * 100)
    if (row.event) group.events.add(row.event)
    else group.ownEvent = true
    if (row.scope && !group.scopes.includes(row.scope)) group.scopes.push(row.scope)
  }

  return [...groups.values()]
    .map(({ cents, events, ...group }) => ({
      ...group,
      amount: cents / 100,
      events: EVENT_ORDER.filter((event) => events.has(event)),
    }))
    .sort((left, right) => naturally(left.lotNumber, right.lotNumber) || naturally(left.number, right.number))
}

/** "EXT", "EXT and HW", "EXT, DM and HW". */
const listWords = (words) => (words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`)

/** What the event of an entry says: "goes with EXT", "goes with EXT; part needs an event of its own". */
export function describeLotChangeOrderEvent(item) {
  if (item.events.length === 0) return 'needs an event of its own'
  const goesWith = `goes with ${listWords(item.events)}`
  return item.ownEvent ? `${goesWith}; part needs an event of its own` : goesWith
}
