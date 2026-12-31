// Every Option a builder added, cancelled or has otherwise than Valtrim, from Hyphen and from KB Home, in one list and
// in the same words, each with what approving it saves. Pure: no I/O (tests/option-review.test.mjs).
//
// Hyphen says what changed, order by order (hyphenApprovals.js decides that part). KB Home only gives the order as it
// is today, so its Options are compared with the Lot, and with the older versions of the order to know what it took back.

import { withShortPackageNumbers } from '../../draw-invoice/utils/packageNumber.js'
import { ACTION, SIGN } from '../../hyphen-orders/services/hyphenActivity.js'
import { changesLot, withPrices } from '../../hyphen-orders/services/hyphenApprovals.js'
import { codeStem, priceFor } from '../../hyphen-orders/services/hyphenCodedOptions.js'
import { jobDrawInvoicePath, jobPlansOptionsPath } from '../../jobs/utils/jobRoutes.js'
import { detailOf } from '../../sequence-sheets/utils/optionDetails.js'
import { formatMoney } from '../../../utils/format.js'

export const SOURCE = { HYPHEN: 'HYPHEN', KB: 'KB' }
export const SOURCE_LABEL = { HYPHEN: 'Hyphen', KB: 'KB Home' }

/** SAME: the order brings nothing to change, and it still waits to be approved. */
export const TYPE = { NEW: 'NEW', CANCELLED: 'CANCELLED', DIFFERENT: 'DIFFERENT', SAME: 'SAME' }

export const VIEWS = [
  { key: 'all', label: 'To approve', help: 'Everything the builders added, cancelled or have different, Lot by Lot. Tick what you approve and it is saved in the Sequence Sheet.' },
  { key: 'new', label: 'New', type: TYPE.NEW, help: 'Options the builder ordered and the Lot does not have. A negative amount is a credit.' },
  { key: 'cancelled', label: 'Cancelled', type: TYPE.CANCELLED, help: 'Options the builder had ordered and took back.' },
  { key: 'different', label: 'Different', type: TYPE.DIFFERENT, help: 'Options where the builder and Valtrim do not say the same: another price, another quantity, or only one of them has it.' },
  { key: 'nolot', label: 'Without a Lot', help: 'Options that arrived for a house Valtrim does not know yet. They can be approved here once the house has its Lot.' },
  { key: 'seen', label: 'Left as they are', help: 'Still different, and somebody already decided to leave them. They ask again if the builder changes them.' },
]

const SAVES = new Set([ACTION.ADD, ACTION.SET, ACTION.CREATE, ACTION.REMOVE])
// KB Home rounds to the dollar.
const ROUNDING = 1
const text = (value) => String(value ?? '').trim()
const upper = (value) => text(value).toUpperCase()
const cents = (value) => Math.round(Number(value ?? 0) * 100)
const round = (value) => Math.round(value * 100) / 100
const byNumber = new Intl.Collator('en', { numeric: true })
const sameCode = (code, other) => upper(other) === upper(code) || upper(other).startsWith(`${upper(code)}-`)
const onLot = (place, option) => (place.lot.optionIds ?? []).some((id) => String(id) === String(option.id))

/** { lot id: { job, phase, lot, plan } } */
function placesOf(jobs) {
  const places = new Map()
  for (const job of jobs) {
    const plans = new Map((job.sequenceSheet?.plans ?? []).map((plan) => [plan.id, plan]))
    for (const phase of job.sequenceSheet?.phases ?? []) {
      for (const lot of phase.lots ?? []) places.set(Number(lot.id), { job, phase, lot, plan: plans.get(lot.planId) ?? null })
    }
  }
  return places
}

const whereOf = ({ job, phase, lot, plan }) => ({
  jobId: job.id, jobCode: text(job.code), community: text(job.community), builderId: job.builderId, builderName: text(job.builder),
  lotId: Number(lot.id), lotNumber: text(lot.lotNumber), phase: text(phase.name), plan: text(plan?.code),
})

/** What the Lot pays today for an Option: { quantity, amount }, or null when the Lot does not have it. */
function valtrimSide(place, option) {
  if (!option) return null
  const { quantity } = detailOf(place.lot.optionDetails, option.id)
  const price = priceFor(place, option)
  return { quantity, amount: typeof price === 'number' ? round(price * quantity) : null }
}

/** What approving it changes in the money of the Lot. */
function deltaOf(type, builder, valtrim) {
  if (type === TYPE.SAME) return 0
  if (type === TYPE.CANCELLED) return valtrim?.amount ? -valtrim.amount : 0
  return round((builder?.amount ?? 0) - (valtrim?.amount ?? 0))
}

/** The money that enters or leaves the Lot when it is saved, at the prices of Valtrim: the others are asked later. */
function movesOf({ action, optionId, quantity }, place, builder, valtrim) {
  if (!SAVES.has(action)) return 0
  if (action === ACTION.REMOVE) return -(valtrim?.amount ?? 0)
  if (action === ACTION.CREATE) return builder?.amount ?? 0
  const option = (place.plan?.options ?? []).find((candidate) => String(candidate.id) === String(optionId))
  if (action === ACTION.SET) return round((priceFor(place, option) ?? 0) * quantity - (valtrim?.amount ?? 0))
  return round((option?.price ?? 0) * quantity)
}

function typeOfItem(item, exact, other) {
  if (item.sign === SIGN.CANCELLED) return TYPE.CANCELLED
  if (item.save.action === ACTION.NONE) return TYPE.SAME
  return exact || other ? TYPE.DIFFERENT : TYPE.NEW
}

function hyphenRow(item, place) {
  const options = (place.plan?.options ?? []).filter((option) => onLot(place, option))
  const exact = options.find((option) => sameCode(item.code, option.code))
  // Another finish of the same thing: "DOOR-FIN001" where the builder says "DOOR-FIN002".
  const stem = /[A-Z]/u.test(codeStem(item.code)) ? codeStem(item.code) : ''
  const other = !exact && stem && item.save.action === ACTION.LOOK && item.sign !== SIGN.CANCELLED
    ? options.find((option) => codeStem(option.code) === stem) : null
  const type = typeOfItem(item, exact, other)
  const cancelled = type === TYPE.CANCELLED
  const amount = round(item.save.price * Math.max(1, item.save.quantity))
  const builder = cancelled ? null : { quantity: item.save.quantity, amount }
  const valtrim = valtrimSide(place, exact ?? other)
  return {
    id: item.id, source: SOURCE.HYPHEN, type, seen: null, ...whereOf(place), house: item.row.house, orders: [],
    code: item.code, name: item.name, detail: item.note, builder, valtrim: valtrim && { ...valtrim, code: other?.code ?? null }, was: cancelled ? amount : null,
    delta: deltaOf(type, builder, valtrim), moves: movesOf(item.save, place, builder, valtrim), effect: item.save.action === ACTION.NONE ? `${item.effect}. Nothing to change` : item.effect, tone: item.tone, action: item.save.action, saves: SAVES.has(item.save.action), prices: item.save.prices ?? null, billedOn: item.save.billedOn ?? null,
    clear: item.clear, link: item.link ?? null, item,
  }
}

function hyphenRows({ approvals, activity, places }) {
  if (!approvals || !activity) return []
  const mine = approvals.items.filter((item) => item.section === 'options')
  const elsewhere = new Set(approvals.items.filter((item) => item.section !== 'options').flatMap((item) => item.orderIds))
  const rows = []
  for (const item of mine) {
    const place = places.get(Number(item.save.lotId))
    // With nothing to choose, it goes with the rest of its Lot.
    if (!place || item.tick === null) continue
    const row = hyphenRow(item, place)
    // Its order waits for something that is not an Option: Hyphen Orders has it.
    if (row.type !== TYPE.SAME || !item.orderIds.every((id) => elsewhere.has(id))) rows.push(row)
  }
  const waiting = new Set(mine.map((item) => item.id))
  // Still different, and its order was already approved.
  for (const house of activity.houses.values()) {
    const place = house.hasLot && places.get(Number(house.lotId))
    if (!place) continue
    for (const option of house.options) {
      const id = `option|${house.key}|${option.key}`
      if (!option.builder || waiting.has(id) || !['warning', 'error'].includes(option.state.tone)) continue
      const approval = house.events.find((event) => event.orderId === option.builder.orderId && event.approved)
      if (!approval) continue
      const { cancelled, total } = option.builder
      const row = hyphenRow({
        id, sign: cancelled ? SIGN.CANCELLED : SIGN.ADDED, code: option.code, name: option.name, note: option.locations.join(', '), effect: option.state.text,
        tone: 'default', clear: false, row: { house: house.key }, save: { action: ACTION.LOOK, quantity: option.quantity, price: total / Math.max(1, option.quantity) },
      }, place)
      rows.push({ ...row, seen: approval.state.text, item: null })
    }
  }
  return rows
}

/** What a person saw of both sides. Anything else in it, and the Option asks again. */
export const saidOf = (type, builder, valtrim) => [
  type, ...[builder, valtrim].flatMap((side) => (side ? [side.quantity, side.amount === null ? 'none' : cents(side.amount)] : ['-', '-'])),
].join('|')

const packageLink = (place, bill) => ({
  to: jobDrawInvoicePath(place.job.builderId, place.job.id, bill.phase_id, bill.package_id), label: `Open ${withShortPackageNumbers(bill.number)}`,
})

/** Both prices of one unit when KB Home pays another one, beyond its rounding: { valtrim, builder }, or null. */
const kbPrices = (price, builder) => (Math.abs(price * builder.quantity - builder.amount) > ROUNDING
  ? { valtrim: price, builder: round(builder.amount / Math.max(1, builder.quantity)) } : null)

/** What approving an Option of KB Home saves: { action, option, effect, tone, clear, link, prices }. */
function kbDecision({ type, code, name, builder, valtrim, place, entry }) {
  const plans = { to: jobPlansOptionsPath(place.job.builderId, place.job.id), label: 'Open Plans & Options' }
  const look = (effect, link = null, tone = 'warning') => ({ action: ACTION.LOOK, option: null, effect, tone, clear: false, link })
  const options = (place.plan?.options ?? []).filter((option) => upper(option.code) === code)
  const mine = options.find((option) => onLot(place, option)) ?? null
  const bill = entry.billed.find((unit) => unit.code === code) ?? null
  const billed = entry.optionsPackage ?? entry.billed[0] ?? null

  if (type === TYPE.CANCELLED || (type === TYPE.DIFFERENT && !builder)) {
    if (bill) return look(`Already billed on ${withShortPackageNumbers(bill.number)}. It stays as it is`, packageLink(place, bill), 'error')
    if (!mine) return look('It stays as it is')
    return { action: ACTION.REMOVE, option: mine, effect: 'Take off the Lot. It is not billed yet', tone: 'default', clear: type === TYPE.CANCELLED, link: null }
  }
  if (type === TYPE.NEW) {
    if (billed) return look(`The Options of this Lot are already billed on ${withShortPackageNumbers(billed.number)}. It stays as it is`, packageLink(place, billed))
    const active = options.filter((option) => option.isActive !== false)
    const named = active.filter((option) => upper(option.description) === upper(name))
    const option = active.length === 1 ? active[0] : named.length === 1 ? named[0] : null
    if (!option) {
      if (options.length > 0) return look(active.length > 1 ? `Plan ${place.plan.code} has this Option ${active.length} times. It stays as it is` : 'The Option is not active in its Plan. It stays as it is', plans)
      if (!place.plan) return look('The Lot has no Plan. It stays as it is')
      return { action: ACTION.CREATE, option: null, effect: `Add to Plan ${place.plan.code} and to the Lot`, tone: 'default', clear: false, link: null }
    }
    if (typeof option.price !== 'number') return look('The Option has no price in its Plan. It stays as it is', plans)
    const prices = kbPrices(option.price, builder)
    return prices
      ? { action: ACTION.ADD, option, effect: `Add to the Lot. Its Plan has it for ${formatMoney(option.price)}: you choose the price`, tone: 'warning', clear: false, link: plans, prices }
      : { action: ACTION.ADD, option, effect: 'Add to the Lot', tone: 'default', clear: true, link: null }
  }
  if (!valtrim || valtrim.amount === null) return look('It has no price in Valtrim. It stays as it is', plans)
  const units = Number(builder.quantity)
  if (bill && units !== valtrim.quantity) return look(`${valtrim.quantity} already billed on ${withShortPackageNumbers(bill.number)}. It stays as it is`, packageLink(place, bill), 'error')
  const prices = kbPrices(round(valtrim.amount / Math.max(1, valtrim.quantity)), builder)
  if (mine && units !== valtrim.quantity && Number.isInteger(units) && units >= 1 && units <= 99) {
    return { action: ACTION.SET, option: mine, effect: `Change to ${units}: the Lot has ${valtrim.quantity}${prices ? '. You choose the price' : ''}`, tone: prices ? 'warning' : 'default', clear: !prices, link: null, prices }
  }
  if (mine && prices) return { action: ACTION.PRICE, option: mine, effect: `${bill ? `Billed on ${withShortPackageNumbers(bill.number)}. ` : ''}You choose the price`, tone: 'warning', clear: false, link: bill && packageLink(place, bill), prices, billedOn: bill && withShortPackageNumbers(bill.number) }
  return look('It stays as it is', plans)
}

const KB_TYPE = { ONLY_KB: TYPE.NEW, ONLY_VALTRIM: TYPE.DIFFERENT, DIFFERENT: TYPE.DIFFERENT, NO_PRICE: TYPE.DIFFERENT }

/** The Options of a Lot that are not the same at KB Home: [{ type, code, name, builder, valtrim, before }]. */
function kbDifferences(entry, place) {
  const before = new Map(entry.before.map((option) => [option.code, option]))
  if (entry.state === 'GONE') {
    // The Lot is asked here: with no order left, KB Home is compared with nothing.
    return (place.plan?.options ?? []).filter((option) => onLot(place, option) && before.has(upper(option.code)))
      .map((option) => ({ type: TYPE.CANCELLED, code: upper(option.code), name: option.description, builder: null, valtrim: valtrimSide(place, option), before: before.get(upper(option.code)) }))
  }
  return entry.options.flatMap((option) => {
    const valtrim = option.valtrimQuantity === null ? null : { quantity: Number(option.valtrimQuantity), amount: option.valtrim === null ? null : Number(option.valtrim) }
    const builder = option.kbQuantity === null ? null : { quantity: Number(option.kbQuantity), amount: Number(option.kb) }
    const found = { code: option.code, name: option.name, builder, valtrim, before: before.get(option.code) ?? null }
    if (!builder && valtrim && found.before) return [{ ...found, type: TYPE.CANCELLED }]
    // Sent again in negative, on another order of the Lot: nothing is left of it.
    if (option.state === 'DIFFERENT' && builder.amount === 0 && entry.orders.length > 1) return [{ ...found, type: TYPE.CANCELLED, builder: null }]
    return KB_TYPE[option.state] ? [{ ...found, type: KB_TYPE[option.state] }] : []
  })
}

function kbDetail({ type, builder, valtrim, before }) {
  if (type === TYPE.CANCELLED) return before?.orderGone ? `KB Home took back order ${before.orderNumber}` : before ? 'No longer in the order' : 'Sent back for the same amount'
  if (type === TYPE.DIFFERENT && !builder) return 'Not in the KB Home order'
  const units = [builder && builder.quantity !== 1 && `${builder.quantity} units`, valtrim && builder && valtrim.quantity !== builder.quantity && `${valtrim.quantity} on the Lot`]
  return units.filter(Boolean).join(', ')
}

function kbRows({ kb, places }) {
  const rows = []
  for (const entry of kb ?? []) {
    const place = places.get(Number(entry.lotId))
    if (!place) continue
    const seen = new Map(entry.seen.map((decision) => [decision.code, decision]))
    for (const found of kbDifferences(entry, place)) {
      const { type, code, name, builder, valtrim, before } = found
      const { action, option, effect, tone, clear, link, prices = null, billedOn = null } = kbDecision({ ...found, place, entry })
      const said = saidOf(type, builder, valtrim)
      const decision = seen.get(code)?.said === said ? seen.get(code) : null
      const units = builder?.quantity ?? valtrim?.quantity ?? 1
      rows.push({
        id: `kb|${entry.division}|${entry.communityId}|${entry.lotKey}|${code}`, source: SOURCE.KB, type, ...whereOf(place), house: null, orders: entry.orders,
        seen: decision && { at: decision.at, by: decision.by }, code, name, detail: kbDetail(found), builder, valtrim, was: type === TYPE.CANCELLED ? (before?.amount ?? null) : null,
        delta: deltaOf(type, builder, valtrim), moves: movesOf({ action, optionId: option?.id, quantity: units }, place, builder, valtrim), effect, tone, action, saves: SAVES.has(action), clear, link, prices, billedOn, item: null,
        target: { division: entry.division, communityId: entry.communityId, lotKey: entry.lotKey, code, said },
        save: {
          action, jobId: place.job.id, phaseId: place.phase.id, lotId: place.lot.id, planId: place.plan?.id ?? null, optionId: option?.id ?? null, code, name, quantity: units,
          // Setting how many keeps the places the Lot already names.
          locations: action === ACTION.SET ? detailOf(place.lot.optionDetails, option.id).locations.slice(0, units) : [],
          price: builder ? round(builder.amount / Math.max(1, units)) : 0,
          prices,
        },
      })
    }
  }
  return rows
}

/** The Options Hyphen sent for a house with no Lot in Valtrim: [{ key, title, place, options, amount }]. */
function withoutLot(activity) {
  if (!activity) return []
  return [...activity.houses.values()].flatMap((house) => {
    const options = house.options.filter((option) => option.builder && !option.builder.cancelled)
    if (house.hasLot || options.length === 0 || house.events.every((event) => event.approved)) return []
    return [{
      key: house.key, title: house.title, place: house.place, address: house.address,
      options: options.map((option) => ({ key: option.key, code: option.code, name: option.name, quantity: option.quantity, amount: option.builder.total })),
      amount: round(options.reduce((sum, option) => sum + option.builder.total, 0)),
    }]
  }).sort((left, right) => byNumber.compare(left.place, right.place) || byNumber.compare(left.title, right.title))
}

/**
 * { rows, houses, notRead }. A row is one Option of one Lot: { id, source, type, seen, job…, lot…, code, name, detail,
 * builder, valtrim, was, delta, moves, effect, tone, action, saves, clear, link }; `builder` and `valtrim` are { quantity, amount }
 * or null when that side does not have it. `prices` ({ valtrim, builder }, of one unit): it has to be asked which one stays. `houses` have Options and no Lot. `notRead`: Lots of KB Home whose PDF is
 * missing, so nothing can be said of them.
 */
export function buildOptionReview({ approvals = null, activity = null, kb = null, jobs = [] }) {
  const places = placesOf(jobs)
  return {
    rows: [...hyphenRows({ approvals, activity, places }), ...kbRows({ kb, places })],
    houses: withoutLot(activity),
    notRead: (kb ?? []).filter((entry) => entry.state === 'PENDING').length,
  }
}

const fitsWords = (said, search) => {
  const words = search.toLowerCase().split(/\s+/u).filter(Boolean)
  const all = said.filter(Boolean).join(' ').toLowerCase()
  return words.every((word) => all.includes(word))
}

/** `view`: a key of VIEWS. `source` and `job`: '' is all of them. */
export function filterRows(rows, { view = 'all', source = '', job = '', search = '' }) {
  const type = VIEWS.find(({ key }) => key === view)?.type
  return rows.filter((row) => Boolean(row.seen) === (view === 'seen') && (!type || row.type === type) && (!source || row.source === source)
    && (!job || String(row.jobId) === job)
    && fitsWords([`job ${row.jobCode}`, row.community, row.builderName, `lot ${row.lotNumber}`, row.phase, row.plan, row.code, row.name, ...row.orders], search))
}

export const filterHouses = (houses, { source = '', search = '' }) => (source === SOURCE.KB ? [] : houses.filter((house) => (
  fitsWords([house.title, house.place, house.address, ...house.options.flatMap(({ code, name }) => [code, name])], search)
)))

const ORDER = [TYPE.CANCELLED, TYPE.NEW, TYPE.DIFFERENT, TYPE.SAME]

/** [{ key, jobCode, community, builderName, source, rows, lots: [{ key, lotNumber, phase, plan, source, house, orders, rows }] }] */
export function groupRows(rows) {
  const jobs = new Map()
  for (const row of rows) {
    const jobKey = String(row.jobId)
    if (!jobs.has(jobKey)) jobs.set(jobKey, { key: jobKey, jobCode: row.jobCode, community: row.community, builderName: row.builderName, source: row.source, rows: [], lots: new Map() })
    const job = jobs.get(jobKey)
    job.rows.push(row)
    const lotKey = `${row.source}|${row.lotId}`
    if (!job.lots.has(lotKey)) job.lots.set(lotKey, { key: lotKey, lotNumber: row.lotNumber, phase: row.phase, plan: row.plan, source: row.source, house: row.house, orders: row.orders, rows: [] })
    job.lots.get(lotKey).rows.push(row)
  }
  return [...jobs.values()].map((job) => ({
    ...job, lots: [...job.lots.values()].sort((left, right) => byNumber.compare(left.lotNumber, right.lotNumber))
      .map((lot) => ({ ...lot, rows: lot.rows.sort((left, right) => ORDER.indexOf(left.type) - ORDER.indexOf(right.type) || byNumber.compare(left.code, right.code)) })),
  })).sort((left, right) => byNumber.compare(left.jobCode, right.jobCode))
}

/** The money approving these moves in the Lots. */
export const savedMoney = (rows) => round(rows.reduce((sum, row) => sum + row.moves, 0))

/** What to ask before approving these rows: [{ id, place, code, name, quantity, builder, prices, billedOn }]. */
export const priceQuestions = (rows) => rows.filter((row) => row.prices).map((row) => ({
  id: row.id, place: `${row.community}, Lot ${row.lotNumber}, Plan ${row.plan}`, code: row.code, name: row.name, quantity: row.builder.quantity,
  builder: row.source === SOURCE.KB ? SOURCE_LABEL.KB : row.builderName || 'the builder', prices: row.prices, billedOn: row.billedOn,
}))

/**
 * The approved rows of KB Home, with the price chosen for each: { save, seen }. `save` goes to useSaveLotOptions. `seen` is
 * kept as a decision: what changes nothing, and what stays at the price of Valtrim, so it does not ask again.
 */
export function kbApproval(rows, picked) {
  const priced = rows.map((row) => ({ row, item: withPrices([{ id: row.id, ...toSaveItem(row) }], picked)[0] }))
  const seen = priced.filter(({ item }) => !changesLot(item)).map(({ row }) => row.target)
  for (const { row, item } of priced) {
    if (!row.prices || !row.saves || item.save.takePrice) continue
    // Saved with the price of Valtrim: from now on it is a known difference.
    seen.push({ ...row.target, said: saidOf(TYPE.DIFFERENT, row.builder, { quantity: row.save.quantity, amount: round(row.prices.valtrim * row.save.quantity) }) })
  }
  return { save: priced.filter(({ item }) => changesLot(item)).map(({ item }) => item), seen }
}

/** A row of KB Home as useSaveLotOptions takes it. */
export const toSaveItem = (row) => ({ code: row.code, save: row.save, group: { title: row.community }, row: { key: `lot-${row.lotId}`, title: `Lot ${row.lotNumber}` } })
