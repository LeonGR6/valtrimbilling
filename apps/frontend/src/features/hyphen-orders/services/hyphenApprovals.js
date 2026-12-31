// What arrived from Hyphen and waits for a person, in a few sections, each thing with what approving it saves. Pure:
// no I/O (tests/hyphen-approvals.test.mjs). `useHyphenApproval` is what saves.
//
// One item is one tick. An order leaves the list when all its items were approved, so nothing goes away unseen: what
// was left unticked is still here the next time.

import { extraScope } from '../../change-orders/utils/hyphenExtras.js'
import { jobDrawInvoicePath, jobPlansOptionsPath, jobSequenceSheetPath } from '../../jobs/utils/jobRoutes.js'
import { communityName } from '../../jobs/utils/hyphenCommunities.js'
import { withShortPackageNumbers } from '../../draw-invoice/utils/packageNumber.js'
import { formatDay, formatMoney, formatMomentDay } from '../../../utils/format.js'
import { ACTION, SIGN, placesForAddress } from './hyphenActivity.js'
import { changesFor, describeChange } from './hyphenChanges.js'
import { groupSheets, isBuildingOrder, lotKey, toLotForm, withOptions } from './hyphenSheetProposal.js'
import { cleanTask, dayRange, daysLate, lotName, placeName, whatItSays, workKind } from './hyphenToDo.js'
import { eventOfTask } from './hyphenTask.js'

export const SECTIONS = [
  { key: 'options', label: 'Options', help: 'What the builders added to a Lot, changed or cancelled. Approving saves it in the Sequence Sheet.' },
  { key: 'extras', label: 'Extras', help: 'Extras and back charges with their PO. Approving saves them as approved Extras / COs.' },
  { key: 'dates', label: 'Dates', help: 'Dates the builders moved. Approving moves the event on the Calendar.' },
  { key: 'warranty', label: 'Warranty', help: 'Visits the builders ask for, and back charges they announce. Approving keeps them as seen.' },
  { key: 'orders', label: 'Orders and receipts', help: 'Contract orders and what the builders received. Approving only marks an order as seen, unless its line says something else.' },
]

/** What the builder did with an order, in the words the page uses. */
export const ORDER_STATE = {
  ORDERED: { label: 'Ordered', color: 'primary', help: 'The builder asks for the work. It has not confirmed that it is done.' },
  RECEIVED: { label: 'Received', color: 'success', help: 'The builder confirmed in Hyphen that the work is done.' },
  CANCELLED: { label: 'Cancelled', color: 'error', help: 'The builder took the order back.' },
}

const SEEN = 'Approve only marks it as seen'

const text = (value) => String(value ?? '').trim()
const shortDay = (day) => formatDay(day, { style: 'monthDay' })
const byNumber = (left, right) => left.localeCompare(right, 'en', { numeric: true })
const jobGroup = (code, community) => ({ key: `job-${code}`, title: community, place: `Job ${code}` })
const EFFECT = {
  [ACTION.ADD]: () => 'Add to the Lot',
  [ACTION.SET]: (row) => `Change to ${row.quantity}: ${row.state.text}`,
  [ACTION.REMOVE]: () => 'Take off the Lot. It is not billed yet',
  [ACTION.CREATE]: (row, plan) => `Add to Plan ${plan.code} and to the Lot`,
  [ACTION.PRICE]: (row) => row.state.text,
  [ACTION.LOOK]: (row) => `${row.state.text}. It stays as it is`,
  [ACTION.NONE]: (row) => row.state.text,
}
const SAVES = new Set([ACTION.ADD, ACTION.SET, ACTION.CREATE])

/** What approving the order's change also marks as seen for the area it touches: [{ kind, key }]. */
const seenBy = (changes, orderIds) => changes.filter((change) => orderIds.includes(change.orderId))

function optionItems({ activity, waiting, claim, changes }) {
  const items = []
  for (const house of activity.houses.values()) {
    const place = house.jobPlace
    if (!house.hasLot || !place) continue
    const events = house.events.filter((event) => waiting.has(event.orderId))
    const ordersOf = new Map()
    for (const event of events) {
      for (const item of event.items) if (item.option) ordersOf.set(item.key, [...new Set([...(ordersOf.get(item.key) ?? []), event.orderId])])
    }
    const rows = house.options.filter((row) => ordersOf.has(row.key))
    if (!rows.some((row) => row.state.action !== ACTION.NONE || row.builder.cancelled)) continue
    const alreadyBilled = house.hasBilledOptions
    const mine = []
    for (const row of rows) {
      // An Option added after the Options of the Lot were billed would never be charged: a person decides that one.
      const blocked = alreadyBilled && SAVES.has(row.state.action)
      const action = blocked ? ACTION.LOOK : row.state.action
      const state = blocked ? { ...row.state, text: `${row.state.text}, and its Options are already billed` } : row.state
      const { bill } = row.state
      // Which price stays is asked when it is approved.
      const prices = blocked ? null : row.state.prices ?? null
      const orderIds = ordersOf.get(row.key)
      claim(orderIds)
      mine.push({
        id: `option|${house.key}|${row.key}`, section: 'options', kind: 'option', orderIds, changes: seenBy(changes, orderIds),
        group: jobGroup(place.job.code, place.job.community),
        row: { key: house.key, title: house.title, facts: house.facts, house: house.key },
        sign: row.builder.cancelled ? SIGN.CANCELLED : [ACTION.SET, ACTION.PRICE].includes(action) ? SIGN.CHANGED : SIGN.ADDED,
        code: row.code, name: row.name, note: [row.quantity !== 1 && `${row.quantity} units`, row.locations.join(', '), row.builder.cancelled && `cancelled ${formatMomentDay(row.builder.at, { style: 'monthDay' })}`].filter(Boolean).join('; '),
        amount: row.builder.cancelled ? (row.builder.total === 0 ? null : -row.builder.total) : row.builder.total,
        effect: `${EFFECT[action]({ ...row, state }, place.plan)}${prices ? '. You choose the price' : ''}`, tone: action === ACTION.LOOK || action === ACTION.PRICE ? state.tone : 'default',
        // With nothing to save there is nothing to choose: it is approved with the rest of its Lot.
        tick: action === ACTION.NONE ? null : action !== ACTION.LOOK && action !== ACTION.CREATE && !prices,
        ...(bill && { link: { to: jobDrawInvoicePath(place.job.builderId, place.job.id, bill.phase_id, bill.package_id), label: `Open ${withShortPackageNumbers(bill.number)}` } }),
        save: { action, jobId: place.job.id, phaseId: place.phase.id, lotId: place.lot.id, lotNumber: house.title, planId: place.plan?.id ?? null, optionId: row.state.optionId ?? null, code: row.code, name: row.name, quantity: row.quantity, locations: row.locations, price: row.builder.total / Math.max(1, row.quantity), prices, billedOn: prices && bill ? withShortPackageNumbers(bill.number) : null },
      })
    }
    // An order that asks for no change at all is still seen and approved.
    const chosen = new Set(mine.filter((item) => item.tick !== null).flatMap((item) => item.orderIds))
    const idle = mine.filter((item) => item.tick === null && !item.orderIds.some((id) => chosen.has(id)))
    const gone = new Set(idle.filter((item) => item.sign === SIGN.CANCELLED).flatMap((item) => item.orderIds))
    // One that took something back is approved by what it took back.
    for (const item of mine) items.push(idle.includes(item) && (item.sign === SIGN.CANCELLED || !item.orderIds.some((id) => gone.has(id))) ? { ...item, tick: true } : item)
  }
  return items
}

function extraItems({ extras, byId, waiting, claim }) {
  if (!extras) return []
  const items = []
  const base = (order, id) => {
    claim([order.orderId])
    return {
      id, section: 'extras', orderIds: [order.orderId], changes: [], sign: Number(order.total) < 0 ? SIGN.CANCELLED : SIGN.ADDED, strike: false,
      group: jobGroup(order.jobCode, order.community),
      row: { key: `${order.jobId}|${order.lot}`, title: order.lot ? `Lot ${order.lot}` : `PO ${order.poNumber}`, facts: [] },
      code: '', name: order.scope ?? extraScope(order).scope, amount: order.total, tick: true, tone: 'default',
    }
  }
  for (const order of extras.ready) {
    if (!byId.has(order.orderId)) continue
    items.push({
      ...base(order, `extra|${order.orderId}`), kind: 'extra', note: [`PO ${order.poNumber}`, !order.hasReason && 'the builder gives no reason'].filter(Boolean).join(', '),
      effect: order.withoutPo ? `Add the PO to ${order.withoutPo.number} and approve it` : order.kind === 'BACK_CHARGE' ? 'New back charge, approved' : 'New Extra / CO, approved',
      save: { order }, skip: 'Not an Extra',
    })
  }
  for (const { order, changeOrder } of extras.finished) {
    if (!byId.has(order.orderId)) continue
    const place = changeOrder.lots ? `Lot ${changeOrder.lots}` : changeOrder.number
    items.push({
      ...base(order, `finished|${order.orderId}|${changeOrder.id}`), kind: 'finished', amount: changeOrder.amount, sign: SIGN.ADDED,
      group: jobGroup(changeOrder.jobCode, changeOrder.community), row: { key: place, title: place, facts: [] },
      name: `${changeOrder.number}, already received by the builder`, note: `PO ${order.poNumber}`, effect: `Approve ${changeOrder.number}`,
      save: { changeOrderId: changeOrder.id, number: changeOrder.number }, link: { to: `/change-orders/${changeOrder.id}`, label: `Open ${changeOrder.number}` },
    })
  }
  for (const { order, changeOrder, amount, reason } of extras.different) {
    if (!waiting.has(order.orderId)) continue
    items.push({
      ...base(order, `different|${order.orderId}|${changeOrder.id}`), kind: 'seen', tick: false, tone: 'error', note: `PO ${order.poNumber}`,
      name: reason === 'cancelled' ? `The builder cancelled this PO and ${changeOrder.number} is still open` : `${changeOrder.number} is for ${formatMoney(amount)}`,
      effect: `${changeOrder.number} stays as it is`, link: { to: `/change-orders/${changeOrder.id}`, label: `Open ${changeOrder.number}` },
    })
  }
  return items
}

const REASON = {
  past: 'Our date already passed',
  confirmed: 'The superintendent confirmed our date',
}

function dateItems({ dates, orders, changes, today, claim, byId, waiting, follows }) {
  const items = []
  for (const group of dates) {
    const { draft } = group
    for (const item of group.items) {
      const orderIds = orders.filter((order) => order.status === 'OPEN' && String(order.jobId) === String(draft.jobId) && waiting.has(order.orderId)
        && order.startDate >= item.to && order.startDate <= item.until && eventOfTask(order.taskName) === item.eventType).map((order) => order.orderId)
      claim(orderIds)
      items.push({
        id: `date|${item.key}`, section: 'dates', kind: 'date', orderIds, changes: [],
        group: jobGroup(draft.jobCode, draft.community),
        row: { key: String(group.activityId), title: `Lots ${draft.lotStart} to ${draft.lotEnd}`, facts: [draft.phase, draft.building].filter(Boolean) },
        sign: SIGN.CHANGED, code: item.eventType, name: `${shortDay(item.from)} to ${shortDay(item.to)}`, amount: null,
        note: item.reason === 'partial' ? `${item.coveredCount} of its ${item.lotCount} Lots have an order` : REASON[item.reason] ?? '',
        after: follows(group, item).map((change) => `${change.label} moves too, ${shortDay(change.from)} to ${shortDay(change.to)}`).join('. '),
        // What Hyphen should not decide alone is ticked on its own.
        effect: 'Move the event', tone: item.reason ? 'warning' : 'default', tick: !item.reason, save: { group, item }, skip: 'Keep our date',
      })
    }
  }
  for (const change of changesFor('calendar', changes, today)) {
    // An Option taken back does not change the date of the work: it is told with the Options.
    if (!byId.has(change.orderId) || (!change.cancelled && change.cancelledOptions.length > 0)) continue
    claim([change.orderId])
    items.push({
      id: `calendar|${change.key}`, section: 'dates', kind: 'seen', orderIds: [change.orderId], changes: [change],
      group: jobGroup(change.jobCode, change.community), row: { key: `lot-${change.lotNumber}`, title: `Lot ${change.lotNumber}`, facts: [] },
      sign: change.cancelled ? SIGN.CANCELLED : SIGN.CHANGED, strike: false, code: change.eventType, name: describeChange(change, formatMoney), amount: null, note: '',
      effect: `Still on ${change.dates.map(shortDay).join(' and ')}. It stays as it is`, tone: 'warning', tick: false, link: { to: '/calendar', label: 'Open the Calendar' },
    })
  }
  return items
}

function orderGroup(order) {
  if (order.jobId !== null) return jobGroup(order.jobCode, order.jobCommunity)
  const builder = order.valtrimBuilderName ?? order.builderName ?? ''
  if (text(order.subdivision)) return { key: `${order.accountNumber}|${order.subdivision}`, title: placeName(order), place: builder }
  return { key: 'address', title: 'Houses with only an address', place: 'Choose the Lot once and it is remembered' }
}

/** Some builders start every PO with the code of its community ("77_001"): the Job its other orders have. */
function jobOfPo(order, orders) {
  const prefix = (value) => text(value).match(/^([0-9]+)_/u)?.[1] ?? null
  const mine = prefix(order.poNumber)
  if (!mine) return null
  const found = new Set(orders.filter((other) => other.accountNumber === order.accountNumber && other.jobId !== null && prefix(other.poNumber) === mine).map((other) => other.jobId))
  return found.size === 1 ? [...found][0] : null
}

/** "SB1023" is Building 23 for the builders that order by building: its Utility row in the Sheet, or null. */
function utilityOf(order, jobs) {
  const number = text(order.lot).match(/^SB10?0*([0-9]+)$/iu)?.[1]
  const job = jobs.find((candidate) => Number(candidate.id) === order.jobId)
  if (!number || !job) return null
  return (job.sequenceSheet?.phases ?? []).flatMap((phase) => phase.lots ?? [])
    .find((lot) => lot.isUtilityBuilding && text(lot.utilityName).toUpperCase().replace(/^B0*/u, '') === number) ?? null
}

/** Which of these Lots a Job has in its Sequence Sheet: { inSheet, missing }, both by number. */
export function lotsInSheet(job, lots) {
  const known = new Set((job?.sequenceSheet?.phases ?? []).flatMap((phase) => (phase.lots ?? []).filter((lot) => !lot.isUtilityBuilding).map((lot) => lotKey(lot.lotNumber))))
  const keys = [...new Set(lots.map(lotKey))].sort(byNumber)
  return { inSheet: keys.filter((key) => known.has(key)), missing: keys.filter((key) => !known.has(key)) }
}

/**
 * If the Lot of an order is in the Sequence Sheet, and what approving does: { sheet: { in, label }, address, effect, blocked }.
 * `blocked` cannot be approved yet: it would leave the list without its Lot.
 */
function sheetOf(order, house, jobs) {
  const lot = house.jobPlace?.lot
  if (lot) {
    const address = lot.address?.text
      ? { in: true, label: `Address ${lot.address.source === 'HYPHEN' ? 'saved from Hyphen' : 'written by hand'}: ${lot.address.text.split(',')[0]}` } : { in: false, label: 'No address yet' }
    return { sheet: { in: true, label: 'In the Sequence Sheet' }, address, effect: SEEN }
  }
  if (!text(order.lot)) return { sheet: { in: false, label: 'The builder did not say the Lot' }, effect: SEEN }
  if (isBuildingOrder(order) || /^SB[0-9]/iu.test(text(order.lot))) {
    const utility = utilityOf(order, jobs)
    return {
      sheet: utility ? { in: true, label: `In the Sequence Sheet as ${utility.utilityName}` } : { in: false, label: 'A whole building, not a Lot' },
      effect: utility ? SEEN : 'No Lot is added. Approve only marks it as seen',
    }
  }
  if (order.linkStatus === 'SEVERAL_LOTS') return { sheet: { in: true, label: 'More than once in the Sequence Sheet' }, effect: SEEN }
  const job = jobs.find((candidate) => Number(candidate.id) === order.jobId)
  return {
    sheet: { in: false, label: 'Not in the Sequence Sheet' }, blocked: true,
    effect: job && (job.sequenceSheet?.plans ?? []).length === 0 ? `It can be added when Job ${order.jobCode} has its Plans and prices` : 'Add it in the Sequence Sheet',
    link: job && ((job.sequenceSheet?.plans ?? []).length === 0
      ? { to: jobPlansOptionsPath(job.builderId, job.id), label: 'Open Plans & Options' } : { to: jobSequenceSheetPath(job.builderId, job.id), label: 'Open the Sequence Sheet' }),
  }
}

/** "03LIN (3)" → "3", "0002" → "2", "1-3193 (1-3193 G)" → "1-3193": the Plan as a person says it. */
function planOf(value) {
  const [, code, inside] = text(value).match(/^([^(]*)(?:\(([^)]*)\))?/u)
  const short = text(inside).replace(/^plan\s+/iu, '')
  return (/^[0-9]+$/u.test(short) ? short : text(code)).replace(/^0+(?=[0-9]+$)/u, '')
}

/** What a person reads of an order in its table: { orderId, house, poNumber, task, lot, plan, street, city, total }. */
function lineOf(order, house, elevation) {
  const place = house.jobPlace
  const [street = '', city = ''] = text(order.address || place?.lot?.address?.text).split(',').map(text)
  // "See Start" and "**N/A" are how Hyphen says that there is none.
  const letter = /^[0-9A-Z]{1,3}$/iu.test(text(elevation)) ? text(elevation).toUpperCase() : ''
  return {
    orderId: order.orderId, house: house.key, poNumber: order.poNumber ?? '', task: cleanTask(order.taskName),
    lot: house.onlyAddress ? '' : text(house.title).replace(/^Lot /u, ''),
    // The Plan of its Lot in Valtrim already carries the elevation ("1G").
    plan: place?.plan?.code ?? [planOf(order.plan), letter && `Elev. ${letter}`].filter(Boolean).join(', '),
    street, city, total: order.hasOriginal ? order.orderTotal : null,
  }
}

/** Ordered, Received or Cancelled, with its day: { state, when, late }. */
function stateOf(order, house, today, isContract) {
  const state = order.status === 'CANCELLED' ? 'CANCELLED' : order.status === 'COMPLETE' ? 'RECEIVED' : 'ORDERED'
  const [last] = house.events.filter((event) => event.orderId === order.orderId)
  const work = dayRange(order.startDate, order.endDate)
  const late = order.status === 'OPEN' && isContract ? daysLate(order, today) : 0
  return { state, when: state === 'ORDERED' ? work && `For ${work}` : last ? formatMomentDay(last.at, { style: 'monthDay' }) : '', late, onlyReceipt: !order.hasOriginal }
}

const streetOf = (address) => text(address).split(',')[0].toUpperCase().replace(/^[0-9]+\s+/u, '')

function orderItems({ orders, activity, waiting, claimed, linesOf, jobs, changes, today, sheetOrders }) {
  const items = []
  const houseOf = new Map([...activity.houses.values()].flatMap((house) => house.orders.map((order) => [order.orderId, house])))
  const elevations = new Map(sheetOrders.map((order) => [order.orderId, order.elevation]))
  const lineFor = (order) => {
    const house = houseOf.get(order.orderId)
    return { ...lineOf(order, house, elevations.get(order.orderId)), ...stateOf(order, house, today, workKind(order, linesOf(order.orderId)) === 'PO') }
  }
  const inOrder = (mine) => mine.map(lineFor).sort((left, right) => byNumber(left.lot, right.lot) || byNumber(left.poNumber, right.poNumber))
  const billing = new Map(changesFor('billing', changes, today).map((change) => [change.orderId, change]))
  const communities = new Map()
  const addresses = new Map()
  for (const order of orders) {
    if (!waiting.has(order.orderId) || claimed.has(order.orderId)) continue
    const lines = linesOf(order.orderId)
    const kind = workKind(order, lines)
    const house = houseOf.get(order.orderId)
    const group = orderGroup(order)
    const row = { key: house.key, title: house.title, facts: house.facts, house: house.key }
    const base = { orderIds: [order.orderId], changes: seenBy(changes, [order.orderId]), group, row, sign: null, code: '', amount: order.hasOriginal ? order.orderTotal : null, note: order.poNumber ? `PO ${order.poNumber}` : '', tone: 'default', tick: true, kind: 'seen' }

    if (kind === 'WARRANTY' || kind === 'ANNOUNCED') {
      const late = order.status === 'OPEN' ? daysLate(order, today) : 0
      items.push({
        ...base, id: `order|${order.orderId}`, section: 'warranty', amount: null, name: whatItSays(lines) || cleanTask(order.taskName),
        note: [kind === 'ANNOUNCED' ? 'Back charge announced' : 'Visit', dayRange(order.startDate, order.endDate)].filter(Boolean).join(', '),
        effect: order.status === 'COMPLETE' ? 'Received by the builder' : late > 0 ? `${late} ${late === 1 ? 'day' : 'days'} late` : 'Send somebody', tone: late > 0 ? 'error' : 'default',
      })
      continue
    }
    if (order.linkStatus === 'NO_JOB') {
      communities.set(group.key, [...(communities.get(group.key) ?? []), order])
      continue
    }
    if (house.onlyAddress) {
      addresses.set(house.key, [...(addresses.get(house.key) ?? []), order])
      continue
    }
    const change = billing.get(order.orderId)
    const [last] = house.events.filter((event) => event.orderId === order.orderId)
    const place = sheetOf(order, house, jobs)
    const line = lineFor(order)
    const { state, late } = line
    items.push({
      ...base, id: `order|${order.orderId}`, section: 'orders', state, lines: [line], changed: Boolean(change), onlySeen: !change && place.effect === SEEN, row: { ...row, sheet: place.sheet, address: place.address },
      name: change ? describeChange(change, formatMoney) : cleanTask(order.taskName) || `Order ${order.orderId}`,
      note: [
        base.note, last && `${state === 'ORDERED' ? 'sent' : ORDER_STATE[state].label.toLowerCase()} ${formatMomentDay(last.at, { style: 'monthDay' })}`,
        state === 'ORDERED' && dayRange(order.startDate, order.endDate) && `for ${dayRange(order.startDate, order.endDate)}`,
        late > 0 && `${late} ${late === 1 ? 'day' : 'days'} past its date`, !order.hasOriginal && 'only the receipt came',
      ].filter(Boolean).join(', '),
      effect: change ? 'It is already billed. The Package stays as it is' : place.effect,
      tone: change || place.blocked || late > 0 ? 'warning' : 'default', tick: place.blocked ? null : !change,
      ...(place.link && { link: place.link }), ...(place.blocked && { skip: 'Do not add it' }),
      ...(change?.packages[0] && { link: { to: jobDrawInvoicePath(change.builderId, change.jobId, change.packages[0].phaseId, change.packages[0].id), label: `Open ${withShortPackageNumbers(change.packages[0].number)}` } }),
    })
  }

  for (const [key, mine] of communities) {
    const [order] = mine
    const name = communityName(order.subdivision)
    items.push({
      id: `job|${key}`, section: 'orders', kind: 'job', orderIds: mine.map((entry) => entry.orderId), changes: [], group: orderGroup(order),
      row: { key, title: `${mine.length} ${mine.length === 1 ? 'order' : 'orders'}`, facts: [] }, sign: null, code: '',
      name: `Lots ${[...new Set(mine.map((entry) => lotName(entry).replace(/^Lot /u, '')))].sort(byNumber).join(', ')}`, note: '',
      amount: mine.reduce((sum, entry) => sum + (entry.orderTotal ?? 0), 0), effect: 'Choose its Job', tone: 'warning', tick: false, needs: 'job', lines: inOrder(mine), lots: mine.map((entry) => entry.lot),
      suggested: { jobId: jobs.filter((job) => job.isActive !== false).find((job) => communityName(job.community) === name)?.id ?? null },
      save: { accountNumber: order.accountNumber, subdivision: order.subdivision, builderId: order.builderId, otherJobs: orders.some((other) => other.accountNumber === order.accountNumber && other.jobId !== null) },
      link: { to: '/jobs', label: 'Create the Job' },
    })
  }
  for (const [key, mine] of addresses) {
    const [order] = mine
    const { suggested } = placesForAddress(order.address, order.builderId, jobs)
    items.push({
      id: `address|${key}`, section: 'orders', kind: 'lot', orderIds: mine.map((entry) => entry.orderId), changes: [], group: orderGroup(order),
      row: { key, title: text(order.address).split(',')[0], facts: [text(order.address).split(',')[1]?.trim()].filter(Boolean), house: key }, sign: null, code: '',
      name: mine.length > 1 ? `${mine.length} orders` : '1 order', note: [...new Set(mine.map((entry) => entry.poNumber).filter(Boolean))].map((po) => `PO ${po}`).join(', '),
      amount: null, state: 'RECEIVED', effect: 'Choose its Lot. Approve saves this address on it', tone: 'default', tick: false, needs: 'lot', lines: inOrder(mine), suggested: { jobId: suggested?.id ?? jobOfPo(order, orders) },
      save: { address: order.address, builderId: order.builderId, street: streetOf(order.address) }, skip: 'Approve without a Lot',
    })
  }
  return items
}

/**
 * { sections: [{ key, label, help, groups: [{ key, title, place, rows: [{ key, title, facts, house, items }] }], count }],
 * items, newLots, messageIdsOf }. An item: { id, kind, orderIds, sign, code, name, note, amount, effect, tone, tick, clear,
 * needs, link, skip, save }. `tick` is how it starts: false, or null when there is nothing to choose. `clear`: it asks for no
 * decision, so ticking its whole Job ticks it; what is not clear is ticked one by one. `needs`: 'job' or 'lot', to choose
 * before it can be approved. `lines`: the orders of an item of Orders and receipts, one row of its table each. `follows(group, item)` are the events that move with a date. `newLots` are the communities (groupSheets) with Lots to add to their Sheet.
 */
export function buildApprovals({ orders, activity, sent, sheetOrders = [], extras = null, changes = [], dates = [], jobs = [], today, follows = () => [] }) {
  const messagesOf = new Map()
  for (const message of sent?.messages ?? []) messagesOf.set(Number(message.order_id), [...(messagesOf.get(Number(message.order_id)) ?? []), message])
  const messageIdsOf = (orderId) => (messagesOf.get(orderId) ?? []).filter((message) => !message.approved_at).map((message) => message.id)
  const waiting = new Set(orders.filter((order) => messageIdsOf(order.orderId).length > 0).map((order) => order.orderId))
  const byId = new Map(orders.map((order) => [order.orderId, order]))
  const claimed = new Set()
  const claim = (ids) => ids.forEach((id) => claimed.add(id))
  const linesOf = (orderId) => (messagesOf.get(orderId) ?? []).find((message) => message.kind === 'ORDER')?.lines ?? []

  const newLots = (jobs.length > 0 ? groupSheets(sheetOrders, jobs).ready : [])
    .filter(({ proposal }) => proposal.lots.some((lot) => lot.isNew && lot.orders.some((order) => waiting.has(order.orderId))))
  for (const { proposal } of newLots) claim(proposal.lots.filter((lot) => lot.isNew).flatMap((lot) => lot.orders.map((order) => order.orderId)))

  const found = [
    ...optionItems({ activity, waiting, claim, changes }),
    ...extraItems({ extras, byId, waiting, claim }),
    ...dateItems({ dates, orders, changes, today, claim, byId, waiting, follows }),
  ]
  found.push(...orderItems({ orders, activity, waiting, claimed, linesOf, jobs, changes, today, sheetOrders }))
  // Nothing comes ticked: a person ticks what they approve. `clear` is what the tick of a whole Job takes.
  const items = found.map((item) => ({ ...item, tick: item.tick === null ? null : false, clear: item.tick === true }))

  const sections = SECTIONS.map((section) => {
    const groups = new Map()
    for (const item of items.filter((candidate) => candidate.section === section.key)) {
      const group = groups.get(item.group.key) ?? { ...item.group, rows: new Map() }
      groups.set(item.group.key, group)
      const row = group.rows.get(item.row.key) ?? { ...item.row, items: [] }
      group.rows.set(item.row.key, row)
      row.items.push(item)
    }
    const list = [...groups.values()].map((group) => ({ ...group, rows: [...group.rows.values()].sort((left, right) => byNumber(left.title, right.title)) }))
      .sort((left, right) => Number(right.rows.some((row) => row.items.some((item) => item.needs === 'job'))) - Number(left.rows.some((row) => row.items.some((item) => item.needs === 'job')))
        || Number(left.key === 'address') - Number(right.key === 'address') || text(left.title).localeCompare(text(right.title)))
    return { ...section, groups: list, count: list.reduce((sum, group) => sum + group.rows.length, 0) + (section.key === 'orders' ? newLots.length : 0) }
  })
  return { sections, items, newLots, messageIdsOf }
}

/** What a person chose for an item that needs a Job or a Lot, or what is suggested. */
export const choiceOf = (item, choices) => choices[item.id] ?? { jobId: item.suggested?.jobId ?? null, lot: null }
export const isReady = (item, choices) => !item.needs || Boolean(choiceOf(item, choices)[item.needs === 'job' ? 'jobId' : 'lot'])

/** The orders with nothing left to approve once these items are: the ones that leave the list. */
export function finishedOrders(items, approvedIds) {
  const left = new Set(items.filter((item) => item.tick !== null && !approvedIds.has(item.id)).flatMap((item) => item.orderIds))
  return [...new Set(items.filter((item) => approvedIds.has(item.id) && item.kind !== 'job').flatMap((item) => item.orderIds))].filter((id) => !left.has(id))
}

/** What to do with the price of an Option when both sides do not say the same. */
export const PRICE = { VALTRIM: 'VALTRIM', BUILDER: 'BUILDER' }

/** The items with the price each person chose: { item id: PRICE.… }. The builder's is saved on the Lot and its Plan (`takePrice`). */
export const withPrices = (items, picked) => items.map((item) => (
  item.save?.prices ? { ...item, save: { ...item.save, takePrice: picked[item.id] === PRICE.BUILDER } } : item
))

/** Whether approving it changes something in the Lot. Keeping the price of Valtrim changes nothing. */
export const changesLot = ({ save }) => SAVES.has(save.action) || save.action === ACTION.REMOVE || Boolean(save.takePrice)

const codes = (rows) => (rows.length > 3 ? `${rows.length} Options` : rows.map((item) => item.code).join(', '))
const DONE = [
  [[ACTION.ADD, ACTION.CREATE], 'added to the Sequence Sheet'], [[ACTION.SET], 'changed in the Sequence Sheet'], [[ACTION.REMOVE], 'taken off the Sequence Sheet'],
]

/** What was saved, one sentence per Lot: "OAKMONT, Lot 5: ABC-01 taken off the Sequence Sheet." */
export function describeOptionChanges(items) {
  const lots = new Map()
  for (const item of items) lots.set(item.row.key, [...(lots.get(item.row.key) ?? []), item])
  return [...lots.values()].map((mine) => {
    const said = DONE.map(([actions, words]) => [mine.filter((item) => actions.includes(item.save.action)), words]).filter(([rows]) => rows.length > 0)
      .map(([rows, words]) => `${codes(rows)} ${words}`)
    return `${mine[0].group.title}, ${mine[0].row.title}: ${said.join('; ')}.`
  })
}

/** What was only marked as seen: one sentence per Lot, or per community when it is many of them. */
export function describeSeen(items) {
  const groups = new Map()
  for (const item of items) {
    const rows = groups.get(item.group.key) ?? new Map()
    groups.set(item.group.key, rows.set(item.row.key, item))
  }
  return [...groups.values()].flatMap((rows) => {
    const [first] = rows.values()
    if (rows.size > 3) return [`${first.group.title}: ${rows.size} approved, marked as seen.`]
    return [...rows.values()].map((item) => `${item.group.title}, ${item.row.title}: approved, marked as seen.`)
  })
}

/** The Phases with the approved Options added, changed or taken off: [{ phase, form }]. `edits` are `save` of the items. */
export function optionForms(phases, edits) {
  const byLot = new Map()
  for (const edit of edits) byLot.set(String(edit.lotId), [...(byLot.get(String(edit.lotId)) ?? []), edit])
  return phases.filter((phase) => phase.lots.some((lot) => byLot.has(String(lot.id)))).map((phase) => ({
    phase,
    form: {
      phaseName: phase.name,
      building: phase.building ?? '',
      lots: phase.lots.map((lot) => {
        const mine = byLot.get(String(lot.id)) ?? []
        const gone = new Set(mine.filter((edit) => edit.action === ACTION.REMOVE).map((edit) => String(edit.optionId)))
        const form = withOptions(toLotForm(lot), mine.filter((edit) => SAVES.has(edit.action)))
        return {
          ...form, optionIds: form.optionIds.filter((id) => !gone.has(String(id))),
          optionDetails: Object.fromEntries(Object.entries(form.optionDetails).filter(([id]) => !gone.has(id))),
        }
      }),
    },
  }))
}
