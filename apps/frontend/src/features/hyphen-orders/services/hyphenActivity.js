// Everything Hyphen sent, told by house: what was ordered, which Options were added, cancelled or changed, what moved
// and what was received, each one next to what Valtrim has today. Pure: no I/O (tests/hyphen-activity.test.mjs).
// `state.action` is what approving it would save (hyphenApprovals.js).
// Nothing is left out: a message with nothing new in it is told too, and so is a receipt that names no Lot.

import { formatDay, formatMoney, formatMomentDay } from '../../../utils/format.js'
import { detailOf } from '../../sequence-sheets/utils/optionDetails.js'
import { withShortPackageNumbers } from '../../draw-invoice/utils/packageNumber.js'
import { CODED_STATE, compareCodedOptions, describeCoded, needsAPerson, placeOf, priceFor, readCodedLine } from './hyphenCodedOptions.js'
import { lotKey, matchOption, orderOptions } from './hyphenSheetProposal.js'
import { cleanTask, dayRange, lotName, nextStep, placeName, whatItSays, workKind } from './hyphenToDo.js'

export const SIGN = { ADDED: 'ADDED', CANCELLED: 'CANCELLED', CHANGED: 'CHANGED', KEPT: 'KEPT', WORK: 'WORK' }

export const ACTIVITY_VIEWS = [
  { value: 'all', label: 'Everything' },
  { value: 'added', label: 'Options added' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'changed', label: 'Changes' },
  { value: 'extras', label: 'Extras and back charges' },
  { value: 'received', label: 'Received' },
  { value: 'differs', label: 'Different in Valtrim' },
  { value: 'nolot', label: 'Without a Lot' },
]

const text = (value) => String(value ?? '').trim()
const upper = (value) => text(value).toUpperCase()
const cents = (value) => Math.round(Number(value ?? 0) * 100)
const plain = (value) => text(value).replace(/^_+/u, '').replace(/\s+/gu, ' ')
const words = (value) => upper(value).replace(/[^A-Z0-9]+/gu, ' ').trim()
function groupBy(rows, key) {
  const groups = new Map()
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row])
  return groups
}
const QUIET = { tone: 'default', text: '' }

/**
 * What approving an Option does. PRICE: the Lot has it at another price, and the person says which one stays. LOOK: it
 * cannot be saved from here, a person only sees it. NONE: nothing to change.
 */
export const ACTION = { ADD: 'ADD', PRICE: 'PRICE', SET: 'SET', REMOVE: 'REMOVE', CREATE: 'CREATE', LOOK: 'LOOK', NONE: 'NONE' }
const CODED_ACTION = { MISSING: ACTION.ADD, NOT_IN_PLAN: ACTION.CREATE, OTHER: ACTION.LOOK }

/** The Option a line is about: { code, name, words, preferences, locations }, or null for the work itself. */
export function readOption(line) {
  const coded = readCodedLine(line.description)
  if (coded) return { code: coded.code, name: coded.description, words: [], preferences: [], locations: [], coded: true }
  const [option] = orderOptions([{ ...line, quantity: Math.abs(Number(line.quantity) || 1) }]).options
  return option ? { code: option.code, name: '', words: option.words, preferences: option.preferences, locations: option.locations, coded: false } : null
}

const keyOf = (option) => `${option.code}|${option.words.join(' ')}`

/** One row per Option (or for the work itself), its lines added up. */
function toItems(lines, sign) {
  const items = new Map()
  for (const line of lines) {
    const option = readOption(line)
    const key = option ? keyOf(option) : `line|${plain(line.description)}`
    const item = items.get(key) ?? {
      key, sign, option, name: option?.name || (option ? '' : plain(line.description)), quantity: 0, total: 0, from: null, locations: [],
    }
    item.quantity += Math.abs(Number(line.quantity ?? 1))
    item.total += Number(line.total ?? 0)
    item.locations.push(...(option?.locations ?? []))
    items.set(key, item)
  }
  return [...items.values()]
}

const sameLine = (left, right) => plain(left.description) === plain(right.description)
  && Number(left.quantity) === Number(right.quantity) && cents(left.total) === cents(right.total)

/**
 * What the lines of one message change in what was in force: { added, cancelled, changed, kept }. `inForce` is changed
 * in place. A builder takes a line back by sending it again in negative; a new line for the same thing is its change.
 */
function applyLines(inForce, seen, lines, { first, isOrder }) {
  const added = []
  const cancelled = []
  const rewritten = []
  for (const line of lines) {
    const before = line.line_num ? seen.get(line.line_num) : null
    if (before) {
      // The same line again: every change resends the whole order.
      if (sameLine(before, line)) continue
      const at = inForce.indexOf(before)
      if (at >= 0) inForce.splice(at, 1)
      seen.set(line.line_num, line)
      inForce.push(line)
      rewritten.push({ before, line })
      continue
    }
    if (line.line_num) seen.set(line.line_num, line)
    if (Number(line.quantity) < 0) {
      let at = inForce.findLastIndex((other) => sameLine({ ...line, quantity: -line.quantity, total: -Number(line.total ?? 0) }, other))
      if (at < 0) at = inForce.findLastIndex((other) => plain(other.description) === plain(line.description) && cents(other.total) === -cents(line.total))
      const [gone] = at >= 0 ? inForce.splice(at, 1) : []
      const late = gone ? added.indexOf(gone) : -1
      if (late >= 0) added.splice(late, 1)
      cancelled.push(gone ?? { ...line, quantity: -Number(line.quantity), total: -Number(line.total ?? 0) })
    } else {
      inForce.push(line)
      added.push(line)
    }
  }
  const gone = toItems(cancelled, SIGN.CANCELLED)
  const items = []
  // Lines of an order that never came are not new: they were on it before Valtrim was connected.
  for (const item of toItems(added, first && !isOrder ? SIGN.KEPT : SIGN.ADDED)) {
    const at = gone.findIndex((other) => other.key === item.key)
    if (at < 0) items.push(item)
    else {
      const [was] = gone.splice(at, 1)
      const same = was.quantity === item.quantity && cents(was.total) === cents(item.total)
      items.push({ ...item, sign: same ? SIGN.KEPT : SIGN.CHANGED, from: { quantity: was.quantity, total: was.total } })
    }
  }
  for (const { before, line } of rewritten) {
    const [was] = toItems([before], SIGN.CHANGED)
    const [is] = toItems([line], SIGN.CHANGED)
    items.push(is.key === was.key ? { ...is, from: { quantity: was.quantity, total: was.total } } : { ...is, from: { quantity: was.quantity, total: was.total, name: was.name || was.option?.code } })
  }
  return [...items.filter((item) => item.sign !== SIGN.KEPT), ...gone, ...items.filter((item) => item.sign === SIGN.KEPT)]
}

const HARMED = [['damaged', 'damaged'], ['returned', 'returned'], ['unusable', 'unusable'], ['cancelled', 'cancelled']]

/** "1 damaged, 2 returned", from the lines of a receipt. */
function harmOf(lines) {
  return HARMED.map(([key, word]) => [lines.reduce((sum, line) => sum + (Number(line.quantities?.[key]) || 0), 0), word])
    .filter(([count]) => count !== 0).map(([count, word]) => `${count} ${word}`).join(', ')
}

/**
 * The story of one order: [{ id, kind, at, items, total, detail, dates }], one entry per thing that happened.
 * kind: ORDER, CHANGE, DATE, CANCELLATION, RECEIPT or NOTHING. Also what is in force at the end.
 */
export function tellOrder(messages) {
  const inForce = []
  const seen = new Map()
  const story = []
  let dates = null
  let receipt = null
  for (const [index, message] of [...messages].sort((left, right) => left.id - right.id).entries()) {
    const entry = { id: message.id, messageIds: [message.id], at: message.received_at, items: [], total: null, detail: '', dates: null }
    if (message.kind === 'GOODS_RECEIPT') {
      const harm = harmOf(message.lines)
      // Hyphen sends the same receipt twice, once without lines.
      if (receipt && !harm) receipt.messageIds.push(message.id)
      else {
        entry.kind = 'RECEIPT'
        entry.detail = harm && `The receipt reports ${harm}.`
        story.push(entry)
        receipt = entry
      }
      continue
    }
    if (message.cancellation) {
      story.push({ ...entry, kind: 'CANCELLATION', items: toItems(inForce, SIGN.CANCELLED) })
      inForce.length = 0
      continue
    }
    const isOrder = message.kind === 'ORDER'
    const first = !story.some((other) => other.kind !== 'RECEIPT')
    entry.items = applyLines(inForce, seen, message.lines, { first, isOrder })
    entry.total = inForce.reduce((sum, line) => sum + Number(line.total ?? 0), 0)
    const now = message.start_date ? { start: message.start_date, end: message.end_date ?? message.start_date } : null
    const moved = now && dates && (now.start !== dates.start || now.end !== dates.end)
    entry.dates = now
    if (moved) entry.movedFrom = dates
    if (now) dates = now
    const changes = entry.items.some((item) => item.sign !== SIGN.KEPT)
    if (isOrder && first) entry.kind = 'ORDER'
    else if (changes) entry.kind = 'CHANGE'
    else entry.kind = moved || message.change_type === 'Reschedule' ? 'DATE' : 'NOTHING'
    story.push({ ...entry, index })
  }
  return { story, inForce }
}

/** Both prices of one unit, when they are not the same: { valtrim, builder }. */
function pricesOf(price, item) {
  if (price === null || price === undefined || cents(price * item.quantity) === cents(item.total)) return null
  return { valtrim: price, builder: Math.round((item.total / Math.max(1, item.quantity)) * 100) / 100 }
}

/** The Lot has the Option at another price: a person chooses. A Package that charges it does what Plan Pricing always did. */
function stateOfPrice(text, optionId, prices, bill) {
  return { tone: 'warning', text: bill ? `${text}, billed on ${withShortPackageNumbers(bill.number)}` : text, action: ACTION.PRICE, optionId, prices, bill }
}

/** What Valtrim has today for an Option the builder ordered. */
function stateOfOrdered(item, place, billed) {
  if (!place?.plan) return { tone: 'default', text: 'No Lot to compare with', action: ACTION.NONE }
  const units = (id) => detailOf(place.lot.optionDetails, id).quantity
  const billOf = (code) => billed.find((row) => upper(row.code) === upper(code)) ?? null
  if (item.option.coded) {
    const [row] = compareCodedOptions([{ description: `${item.option.code}_${item.option.code}: ${item.name || item.option.code}`, total: item.total, quantity: item.quantity }], place)
    if (row.state === CODED_STATE.SAME && units(row.optionId) !== item.quantity) {
      return { tone: 'warning', text: `${units(row.optionId)} on the Lot`, action: ACTION.SET, optionId: row.optionId }
    }
    if (row.state === CODED_STATE.PRICE) {
      const prices = pricesOf(row.price, item)
      if (!row.selected) return { tone: 'warning', text: describeCoded(row, formatMoney), action: ACTION.ADD, optionId: row.optionId, prices }
      if (units(row.optionId) !== item.quantity) return { tone: 'warning', text: `${units(row.optionId)} on the Lot, and ${describeCoded(row, formatMoney)}`, action: ACTION.SET, optionId: row.optionId, prices }
      return stateOfPrice(`${formatMoney(row.price * item.quantity)} in Valtrim`, row.optionId, prices, billOf(row.code))
    }
    return {
      tone: needsAPerson(row) ? 'warning' : row.state === CODED_STATE.SAME ? 'success' : 'default', text: describeCoded(row, formatMoney),
      action: CODED_ACTION[row.state] ?? ACTION.NONE, optionId: row.optionId,
    }
  }
  const { option } = matchOption(item.option, (place.plan.options ?? []).filter((candidate) => candidate.isActive !== false))
  // It comes by its code alone: without its name it cannot be written in the Plan.
  if (!option) return { tone: 'warning', text: 'Not an Option of its Plan', action: ACTION.LOOK }
  const onLot = hasOption(place, option.id)
  const price = onLot ? priceFor(place, option) : option.price
  const prices = pricesOf(price, item)
  if (!onLot) return { tone: 'warning', text: 'Not on the Lot', action: ACTION.ADD, optionId: option.id, prices }
  if (units(option.id) !== item.quantity) return { tone: 'warning', text: `${units(option.id)} on the Lot`, action: ACTION.SET, optionId: option.id, prices }
  if (prices) return stateOfPrice(`${formatMoney(price * item.quantity)} in Valtrim`, option.id, prices, billOf(option.code))
  return { tone: 'success', text: 'On the Lot', action: ACTION.NONE }
}

const hasOption = (place, id) => (place.lot.optionIds ?? []).some((other) => String(other) === String(id))
const sameCode = (code, other) => upper(other) === code || upper(other).startsWith(`${code}-`)

/** What Valtrim still has of an Option the builder took back. */
function stateOfCancelled(item, place, billed, orderedAgain) {
  if (orderedAgain) return { tone: 'default', text: 'Ordered again', action: ACTION.NONE }
  if (!place) return { tone: 'default', text: 'No Lot to compare with', action: ACTION.NONE }
  const bills = billed.filter((row) => sameCode(item.option.code, row.code))
  const numbers = [...new Set(bills.map((row) => withShortPackageNumbers(row.number)))]
  const on = numbers.length > 0 ? `billed on ${numbers.join(', ')}` : ''
  const onLot = (place.plan?.options ?? []).filter((option) => sameCode(item.option.code, option.code) && hasOption(place, option.id))
  if (onLot.length > 0) {
    // The database keeps an Option a Package charges: the Package is what a person corrects.
    return on ? { tone: 'error', text: `Still on the Lot, ${on}`, action: ACTION.LOOK, bill: bills[0] }
      : { tone: 'warning', text: 'Still on the Lot', action: ACTION.REMOVE, optionId: onLot[0].id }
  }
  return on ? { tone: 'warning', text: `Off the Lot, but ${on}`, action: ACTION.LOOK, bill: bills[0] } : { tone: 'default', text: 'Not on the Lot', action: ACTION.NONE }
}

/** The name the Plan gives to an Option the builder sent only by its code. */
function nameOf(item, place) {
  if (item.name || !item.option) return item.name
  const options = place?.plan?.options ?? []
  return matchOption(item.option, options).option?.description ?? options.find((option) => sameCode(item.option.code, option.code))?.description ?? ''
}

/** The house an order is for. `key` goes in the address of the page. */
export function houseOf(order, place = null) {
  const street = text(order.address).split(',')[0]
  const named = Boolean(text(order.lot))
  if (order.lotId !== null) {
    return {
      key: `lot-${order.lotId}`, title: `Lot ${order.lotNumber ?? lotKey(order.lot)}`, place: placeName(order), hasLot: true,
      lotId: order.lotId, address: order.address, facts: [place && `Phase ${place.phase.name}`, place?.plan && `Plan ${place.plan.code}`].filter(Boolean),
    }
  }
  const builder = order.valtrimBuilderName ?? order.builderName ?? ''
  if (named) {
    return { key: words(`${order.accountNumber} ${order.subdivision} ${lotKey(order.lot)}`).toLowerCase().replaceAll(' ', '-'), title: lotName(order), place: placeName(order), hasLot: false, lotId: null, address: order.address, facts: [] }
  }
  return {
    key: street ? words(order.address).toLowerCase().replaceAll(' ', '-') : `order-${order.orderId}`, title: street || `Order ${order.orderId}`,
    place: [text(order.address).split(',')[1]?.trim(), builder].filter(Boolean).join(', '), hasLot: false, lotId: null, address: order.address, facts: [], onlyAddress: Boolean(street),
  }
}

const HEADLINES = { WARRANTY: 'Warranty visit', ANNOUNCED: 'Back charge announced', EXTRA: 'Extra', BACK_CHARGE: 'Back charge' }

const notSaid = (value, verb) => (words(value) === words(verb) ? '' : value)

/** What happened, in the words the page says it with. */
function headlineOf(entry, order, kind) {
  // "Warranty visit: Warranty Task - Doors" says it twice.
  const task = kind === 'WARRANTY' || ((kind === 'BACK_CHARGE' || kind === 'ANNOUNCED') && entry.kind === 'ORDER')
    ? cleanTask(order.taskName).replace(/^warranty task\s*-\s*/iu, '').replace(/^.*back\s*charge.*$/iu, '') : cleanTask(order.taskName)
  if (entry.kind === 'RECEIPT' && !task) return { verb: `Received: order ${order.orderId}`, task: '' }
  if (entry.kind === 'RECEIPT') return { verb: 'Received', task }
  if (entry.kind === 'CANCELLATION') return { verb: 'Order cancelled', task }
  if (entry.kind === 'DATE') {
    const to = entry.dates && dayRange(entry.dates.start, entry.dates.end)
    return { verb: to ? `Moved to ${to}` : 'New date', task, was: entry.movedFrom ? `It was ${dayRange(entry.movedFrom.start, entry.movedFrom.end)}.` : '' }
  }
  if (entry.kind === 'CHANGE') return { verb: 'Order changed', task }
  if (entry.kind === 'NOTHING') return { verb: 'Sent again', task, was: 'Nothing in it is different.' }
  return { verb: HEADLINES[kind] ?? 'Ordered', task }
}

/**
 * { houses: Map(key → { ...house, orders, events, options }), events, counts }. An event is one thing the builder did:
 * { id, at, orderId, messageId, house, kind, verb, task, poNumber, total, detail, items, state, views }.
 * `activity` is what valtrim.spconnect_activity returns; `toDo` gives each order its next step.
 */
export function buildActivity({ orders, activity, jobs = [], toDo = null }) {
  const messagesOf = groupBy(activity?.messages ?? [], (message) => Number(message.order_id))
  const approvalOf = new Map((activity?.messages ?? []).filter((message) => message.approved_at).map((message) => [message.id, message]))
  const billedOf = groupBy(activity?.billed ?? [], (row) => Number(row.lot_id))
  const houses = new Map()
  const told = orders.map((order) => {
    const place = placeOf(order, jobs)
    const found = houseOf(order, place)
    if (!houses.has(found.key)) houses.set(found.key, { ...found, builderId: order.builderId, jobPlace: place, orders: [], events: [], options: [] })
    const house = houses.get(found.key)
    house.orders.push(order)
    return { order, house, ...tellOrder(messagesOf.get(order.orderId) ?? []) }
  })

  // What each house has ordered at the end of it all, whatever order it came on.
  const current = new Map([...houses.keys()].map((key) => [key, new Map()]))
  for (const { house, inForce } of told) {
    for (const item of toItems(inForce, SIGN.ADDED)) if (item.option) current.get(house.key).set(item.key, item)
  }

  const events = []
  for (const { order, house, story } of told) {
    const lines = messagesOf.get(order.orderId)?.find((message) => message.kind === 'ORDER')?.lines ?? []
    const kind = workKind(order, lines)
    const place = house.jobPlace
    const billed = billedOf.get(house.lotId) ?? []
    const steps = (toDo?.byOrder.get(order.orderId) ?? []).filter((step) => step.key !== 'options' && step.key !== 'billing')
    // What is left to do is told once, next to what the builder asked for.
    const last = story.findLast((entry) => entry.kind !== 'RECEIPT') ?? story.at(-1)
    for (const entry of story) {
      const items = entry.items.map((item) => {
        const name = nameOf(item, place)
        if (!item.option) return { ...item, name, state: QUIET }
        const now = current.get(house.key).get(item.key)
        if (item.sign === SIGN.CANCELLED) return { ...item, name, state: stateOfCancelled(item, place, billed, Boolean(now)) }
        return { ...item, name, state: now ? stateOfOrdered(now, place, billed) : { tone: 'default', text: 'Cancelled later', action: ACTION.NONE } }
      })
      const options = items.filter((item) => item.option)
      const special = entry.kind === 'ORDER' && kind !== 'PO'
      const { verb, task, was = '' } = headlineOf(entry, order, kind)
      const step = entry === last && steps.length > 0 ? nextStep(order, steps, lines) : null
      const approval = approvalOf.get(entry.messageIds.at(-1))
      const event = {
        id: `${order.orderId}|${entry.id}`, at: entry.at, orderId: order.orderId, messageIds: entry.messageIds, house, kind: entry.kind, verb, task,
        poNumber: order.poNumber, total: entry.kind === 'RECEIPT' ? (order.hasOriginal ? order.orderTotal : null) : entry.kind === 'DATE' ? null : entry.total,
        detail: [was, entry.detail, special && notSaid(whatItSays(lines), verb)].filter(Boolean).join(' '),
        // The work itself is a row only next to its Options, so the amounts add up.
        items: special || (entry.kind === 'ORDER' && options.length === 0) ? options : items.map((item) => (item.option ? item : { ...item, name: entry.kind === 'ORDER' ? 'Contract work' : item.name, sign: entry.kind === 'ORDER' ? SIGN.WORK : item.sign })),
        dates: entry.kind === 'ORDER' ? entry.dates : null,
        state: approval ? { tone: 'default', text: `Approved ${formatMomentDay(approval.approved_at, { style: 'monthDay' })}${approval.approved_by ? ` by ${approval.approved_by}` : ''}` } : step ?? QUIET,
        approved: Boolean(approval),
      }
      event.views = viewsOf(event, kind)
      events.push(event)
      house.events.push(event)
    }
  }

  const byTime = (left, right) => text(right.at).localeCompare(text(left.at)) || right.messageIds[0] - left.messageIds[0]
  events.sort(byTime)
  for (const house of houses.values()) {
    house.events.sort(byTime)
    house.options = optionsOf(house, current.get(house.key), billedOf.get(house.lotId) ?? [])
    house.hasBilledOptions = (billedOf.get(house.lotId) ?? []).length > 0
  }
  return { houses, events, counts: Object.fromEntries(ACTIVITY_VIEWS.map(({ value }) => [value, groupByDay(events, value).reduce((sum, day) => sum + day.houses.length, 0)])) }
}

const matters = (state) => state.tone === 'warning' || state.tone === 'error'

function viewsOf(event, kind) {
  const views = new Set(['all'])
  const signs = new Set(event.items.filter((item) => item.option).map((item) => item.sign))
  if (signs.has(SIGN.ADDED)) views.add('added')
  if (signs.has(SIGN.CANCELLED) || event.kind === 'CANCELLATION' || event.items.some((item) => item.sign === SIGN.CANCELLED)) views.add('cancelled')
  if (event.kind === 'DATE' || event.kind === 'NOTHING' || event.items.some((item) => item.sign === SIGN.CHANGED)
    || (event.kind === 'CHANGE' && !views.has('cancelled') && !views.has('added'))) views.add('changed')
  if (kind === 'EXTRA' || kind === 'BACK_CHARGE' || kind === 'ANNOUNCED') views.add('extras')
  if (event.kind === 'RECEIPT') views.add('received')
  if (event.items.some((item) => item.option && matters(item.state))) views.add('differs')
  if (!event.house.hasLot) views.add('nolot')
  return views
}

const ITEM_IN_VIEW = {
  added: (item) => item.option && item.sign === SIGN.ADDED,
  cancelled: (item) => item.sign === SIGN.CANCELLED,
  changed: (item) => item.sign === SIGN.CHANGED,
  differs: (item) => item.option && matters(item.state),
}

/** The day of a moment where the reader is: "2026-12-29". */
function dayOf(moment) {
  const date = new Date(moment)
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

/**
 * [{ day, houses: [{ house, events }] }], the newest day first: what happened to one house in a day is read together.
 * In a view of Options, each event keeps only the rows the view is about.
 */
export function groupByDay(events, view = 'all') {
  const keep = ITEM_IN_VIEW[view]
  const days = new Map()
  for (const event of events) {
    if (!event.views.has(view)) continue
    const day = dayOf(event.at)
    if (!days.has(day)) days.set(day, new Map())
    const houses = days.get(day)
    if (!houses.has(event.house.key)) houses.set(event.house.key, { house: event.house, events: [] })
    houses.get(event.house.key).events.push(keep ? { ...event, items: event.items.filter(keep) } : event)
  }
  return [...days].sort(([left], [right]) => right.localeCompare(left)).map(([day, houses]) => ({
    day,
    houses: [...houses.values()].sort((left, right) => Number(right.house.hasLot) - Number(left.house.hasLot)
      || left.house.place.localeCompare(right.house.place) || left.house.title.localeCompare(right.house.title, 'en', { numeric: true })),
  }))
}

/** builder: 'all', 'none' or an id. The words are looked for in all the page says about the event. */
export function filterActivity(events, { search = '', builder = 'all' } = {}) {
  const wanted = search.trim().toLowerCase().split(/\s+/u).filter(Boolean)
  return events.filter(({ house, ...event }) => {
    if (builder === 'none' && house.builderId !== null) return false
    if (builder !== 'all' && builder !== 'none' && house.builderId !== Number(builder)) return false
    if (wanted.length === 0) return true
    const order = house.orders.find((candidate) => candidate.orderId === event.orderId)
    const said = [
      house.title, house.place, house.address, ...house.facts, order?.jobCode && `Job ${order.jobCode}`, order?.valtrimBuilderName, order?.builderName, order?.subdivision,
      event.orderId, event.poNumber, event.verb, event.task, event.detail, ...event.items.flatMap((item) => [item.option?.code, item.name]),
    ].filter(Boolean).join(' ').toLowerCase()
    return wanted.every((word) => said.includes(word))
  })
}

/**
 * The Options of a house, both sides: [{ key, code, name, builder: { sign, at, total } | null, state }]. An Option of
 * the Lot that Hyphen never named is there too: it was ordered another way, or before the connection.
 */
function optionsOf(house, current, billed) {
  const rows = new Map()
  // Oldest first, so the last thing said about an Option wins.
  for (const event of [...house.events].reverse()) {
    for (const item of event.items) {
      if (!item.option) continue
      const now = current.get(item.key)
      rows.set(item.key, {
        key: item.key, code: item.option.code, coded: item.option.coded, name: item.name, quantity: now?.quantity ?? item.quantity, locations: [...new Set(now?.locations ?? item.locations)],
        builder: { cancelled: !now, at: event.at, total: now?.total ?? item.total, orderId: event.orderId }, state: item.state,
      })
    }
  }
  const place = house.jobPlace
  const named = [...rows.values()]
  const onlyHere = (place?.plan?.options ?? [])
    .filter((option) => hasOption(place, option.id) && !named.some((row) => sameCode(row.code, option.code)))
    .map((option) => {
      const bills = billed.filter((row) => upper(row.code) === upper(option.code))
      return {
        key: `lot|${option.id}`, code: option.code, name: option.description ?? '', quantity: detailOf(place.lot.optionDetails, option.id).quantity, locations: [], builder: null,
        state: { tone: 'default', text: bills.length > 0 ? `On the Lot, billed on ${withShortPackageNumbers(bills[0].number)}` : 'On the Lot' },
      }
    })
  const rank = (row) => (matters(row.state) ? 0 : row.builder ? 1 : 2)
  return [...named, ...onlyHere].sort((left, right) => rank(left) - rank(right) || left.code.localeCompare(right.code))
}

/** "2, was 1" and "$90.00, was $80.00", for an Option that changed. */
export function describeChangeOf(item) {
  if (!item.from) return ''
  return [
    item.from.name && `was ${item.from.name}`, item.from.quantity !== item.quantity && `was ${item.from.quantity}`,
    cents(item.from.total) !== cents(item.total) && `was ${formatMoney(item.from.total)}`,
  ].filter(Boolean).join(', ')
}

/** "Tuesday, Dec 29", or with "Today" and "Yesterday". */
export function dayTitle(day, today) {
  if (day === today) return 'Today'
  const yesterday = new Date(`${today}T12:00:00`)
  yesterday.setDate(yesterday.getDate() - 1)
  if (day === dayOf(yesterday)) return 'Yesterday'
  return `${new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' })}, ${formatDay(day, { style: 'monthDay' })}`
}

/**
 * The Jobs and Lots a house with only an address may be, the likely Job first: one that already has a Lot on the same
 * street, or the only one whose community gives the street its name (Oakmont, 12 Oakmont Heights Drive). It is only
 * chosen beforehand: a person says which Lot. { jobs, suggested }.
 */
export function placesForAddress(address, builderId, jobs) {
  const street = (value) => words(text(value).split(',')[0]).replace(/^[0-9]+ /u, '')
  const mine = jobs.filter((job) => job.isActive !== false && (builderId === null || Number(job.builderId) === builderId))
  const lotsOf = (job) => (job.sequenceSheet?.phases ?? []).flatMap((phase) => (phase.lots ?? []).filter((lot) => !lot.isUtilityBuilding).map((lot) => ({ ...lot, phaseId: phase.id, phaseName: phase.name })))
  const list = (mine.length > 0 ? mine : jobs).map((job) => ({ job, lots: lotsOf(job) })).filter(({ lots }) => lots.length > 0)
  const wanted = street(address)
  const sameStreet = wanted && list.find(({ lots }) => lots.some((lot) => street(lot.address?.text) === wanted))
  const named = list.filter(({ job }) => {
    const [first = ''] = words(job.community).split(' ')
    return first.length >= 4 && wanted.split(' ').includes(first)
  })
  return { jobs: list, suggested: sameStreet?.job ?? (named.length === 1 ? named[0].job : null) }
}
