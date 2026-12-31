// What the Hyphen orders ask a person to do, and where it is done. Pure: no I/O (tests/hyphen-to-do.test.mjs).
//
// The work itself lives in other screens (Sequence Sheets, Extras / COs, Calendar, Jobs, Packages). This puts it
// together: one group per kind of work, one row per decision, and for each order the answer its panel opens with.
// Nothing here decides or saves.

import { extraKind, extraScope } from '../../change-orders/utils/hyphenExtras.js'
import { jobDrawInvoicePath, jobPlansOptionsPath, jobSequenceSheetPath } from '../../jobs/utils/jobRoutes.js'
import { formatDay, formatMoney } from '../../../utils/format.js'
import { describeCoded, needsAPerson } from './hyphenCodedOptions.js'
import { changesFor, describeChange } from './hyphenChanges.js'
import { eventOfTask } from './hyphenTask.js'
import { attentionOf, describeSheetWork, groupSheets, isBuildingOrder, lotKey, lotWork, optionsToWrite } from './hyphenSheetProposal.js'

export const AREAS = [
  { value: 'all', label: 'All' },
  { value: 'field', label: 'Visits and late work' },
  { value: 'money', label: 'Extras and billing' },
  { value: 'houses', label: 'Jobs and Lots' },
  { value: 'dates', label: 'Dates' },
]

export const PATHS = {
  sheets: '/hyphen-orders?view=options',
  extras: '/hyphen-orders?view=extras',
  dates: '/hyphen-orders?view=dates',
  jobs: '/jobs',
}

// In the order a person should go through them. `say`: the help inside the panel of one order. `seen`: nothing else
// closes it, so a person marks it.
const GROUPS = {
  billing: { area: 'money', tone: 'error', title: 'Changed by the builder after it was billed', help: 'Open the Package and decide whether it changes.' },
  scheduled: { area: 'dates', tone: 'error', title: 'Changed or cancelled, and still scheduled', help: 'Check the event before anybody goes.', action: 'Open the Calendar', to: PATHS.dates },
  warranty: { area: 'field', tone: 'warning', title: 'Warranty visits', help: 'Send somebody. There is nothing to bill.', seen: true },
  announced: { area: 'field', tone: 'warning', title: 'Back charges announced', help: 'The builder plans to charge us and gives no amount yet. Answer now if you do not agree.', say: 'It gives no amount yet. Answer now if you do not agree.', seen: true },
  late: { area: 'field', tone: 'warning', title: 'Past their date and not received', help: 'If the work is done, complete it in SupplyPro. If it is not, agree a new date with the builder.', seen: true },
  account: { area: 'houses', tone: 'warning', title: 'Hyphen accounts without a Builder', help: 'Open one and choose its Valtrim Builder. It is asked once per account.', say: 'Choose it below. It is asked once per account.' },
  job: { area: 'houses', tone: 'warning', title: 'Communities without a Job', help: 'The Job form comes started. If the Job already exists, open an order and choose it.', say: 'Create its Job, or choose it below if it already exists.', action: 'Create the Job', to: PATHS.jobs },
  prices: { area: 'houses', tone: 'info', title: 'Jobs without a price list', help: 'Their Lots can be filled in once the Plans have prices.' },
  sheet: { area: 'houses', tone: 'info', title: 'Lots and Options ready to confirm', help: 'They are filled in. Check them and confirm once.', say: 'Check it and confirm.', action: 'Check and confirm', to: PATHS.sheets },
  options: { area: 'houses', tone: 'warning', title: 'Options to fix on the Lot', help: 'These cannot be filled in alone: check the price or the Plan, then correct the Lot.' },
  check: { area: 'houses', tone: 'warning', title: 'Lots to look at', help: 'Hyphen and the Sequence Sheet do not say the same. Nothing is changed for you.', seen: true },
  extras: { area: 'money', tone: 'info', title: 'Extras and back charges ready to confirm', help: 'Each one comes filled in with its PO, Lot and amount.', say: 'It comes filled in with its PO, Lot and amount.', action: 'Check and confirm', to: PATHS.extras },
  different: { area: 'money', tone: 'error', title: 'Extras / COs that do not match their PO', help: 'Open the Extra / CO and correct it, or ask the builder.' },
  approve: { area: 'money', tone: 'info', title: 'Work already received, still not approved here', help: 'The Extra / CO cannot be billed until it is approved.' },
  dates: { area: 'dates', tone: 'info', title: 'Dates the builder wants to move', help: 'The new dates are worked out. Nothing moves until you confirm.', action: 'Check the dates', to: PATHS.dates },
  review: { area: 'field', tone: 'warning', title: 'Orders Valtrim could not fully read', help: 'Open them and check what came.', say: 'Check below what came.', seen: true },
}

const text = (value) => String(value ?? '').trim()
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`
const upperFirst = (value) => value.charAt(0).toUpperCase() + value.slice(1)

/** "Finish Carpentry [account _ PO _ code]" → "Finish Carpentry". */
export const cleanTask = (value) => text(value).split(' [')[0]

/** The community as people say it: "2040P - Oakmont @ Sample" → "Oakmont @ Sample". A Job's own name wins. */
export function placeName(order) {
  return order.jobCommunity ?? (text(order.subdivision).replace(/^[0-9]+[A-Z]*\s*-\s*/u, '') || 'Unknown community')
}

export const lotName = (order) => (text(order.lot) ? `Lot ${order.lotNumber ?? lotKey(order.lot)}` : `Order ${order.orderId}`)

/** Whole days since the last day of the order; 0 when it has not passed. */
export function daysLate(order, today) {
  const end = order.endDate ?? order.startDate
  if (!end || end >= today) return 0
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${end}T00:00:00Z`)) / 86_400_000)
}

/** RECEIPT or CHANGE (its order never came, only its receipt or a change to it), WARRANTY, ANNOUNCED (a back charge with no amount), EXTRA, BACK_CHARGE or PO. */
export function workKind(order, lines = []) {
  if (!order.hasOriginal) return order.status === 'COMPLETE' ? 'RECEIPT' : 'CHANGE'
  const said = lines.map((line) => text(line.description))
  if ((order.orderTotal ?? 0) === 0) {
    if ([order.taskName, ...said].some((value) => /\bback\s*charge/iu.test(text(value)))) return 'ANNOUNCED'
    if (order.orderType === 'ExtraPO') return 'WARRANTY'
    return 'PO'
  }
  return extraKind({ hasOriginal: true, total: order.orderTotal, type: order.orderType, lines: said }) ?? 'PO'
}

export const WORK_LABELS = {
  RECEIPT: 'Receipt only', CHANGE: 'Change only', WARRANTY: 'Warranty', ANNOUNCED: 'Back charge notice', EXTRA: 'Extra', BACK_CHARGE: 'Back charge', PO: 'Purchase order',
}

/** What the builder wrote, in one sentence. */
export function whatItSays(lines) {
  const { scope } = extraScope({ lines: lines.map((line) => line.description), notes: [] })
  return scope
}

/**
 * { groups: [{ key, area, tone, title, help, action, to, rows }], byOrder: Map(orderId → [step]), total, quiet }.
 * A row: { id, orderIds, title, place, detail, amount, date, late, to, action }. `quiet` are the open orders that
 * ask for nothing. `extras` is what groupHyphenExtras returns, `changes` toOrderChange rows, `dates` proposeHyphenDates
 * groups and `communities` toHyphenCommunity rows; each one may be missing while it loads or when it failed.
 */
export function buildToDo({ orders, sheetOrders = [], extras = null, changes = [], dates = [], communities = [], jobs = [], today }) {
  const rows = Object.fromEntries(Object.keys(GROUPS).map((key) => [key, []]))
  const byId = new Map(orders.map((order) => [order.orderId, order]))
  const linesOf = new Map(sheetOrders.map((order) => [order.orderId, order.lines]))
  const add = (key, row) => rows[key].push({ late: 0, amount: null, date: null, detail: '', to: null, ...row })
  const about = (order) => ({ id: `${order.orderId}`, orderIds: [order.orderId], title: lotName(order), place: placeName(order), date: order.startDate })

  const changeOf = new Map(changes.map((change) => [change.orderId, change]))
  const toldAsChange = new Set(['calendar', 'billing'].flatMap((area) => changesFor(area, changes, today)).map((change) => change.orderId))

  const accounts = new Map()
  for (const order of orders) {
    const lines = linesOf.get(order.orderId) ?? []
    const kind = workKind(order, lines)
    const unseen = order.pendingMessages > 0
    const late = daysLate(order, today)

    if (order.accountNumber && order.builderId === null) accounts.set(order.accountNumber, [...(accounts.get(order.accountNumber) ?? []), order])
    // A change whose order never came: there is nothing wrong to read, so its change is what is told.
    const onlyChanged = kind === 'CHANGE' && order.reviewReasons.length < 2 ? changeOf.get(order.orderId) : null
    if (unseen && order.needsReview && !(onlyChanged && toldAsChange.has(order.orderId))) {
      add('review', { ...about(order), detail: onlyChanged ? describeChange(onlyChanged, formatMoney) : order.reviewReasons.join(' ') })
    }
    if (unseen && kind === 'ANNOUNCED' && order.status !== 'CANCELLED') add('announced', { ...about(order), detail: whatItSays(lines) || cleanTask(order.taskName) })
    if (order.status !== 'OPEN') continue
    if (kind === 'WARRANTY') {
      if (unseen) add('warranty', { ...about(order), detail: whatItSays(lines) || cleanTask(order.taskName), late })
    } else if (unseen && late > 0 && kind !== 'ANNOUNCED' && kind !== 'CHANGE') {
      add('late', { ...about(order), detail: cleanTask(order.taskName), amount: order.orderTotal, late })
    }
    if (order.linkStatus === 'SEVERAL_LOTS') {
      add('check', { ...about(order), detail: `Job ${order.jobCode} has this Lot more than once.`, to: sheetPath(jobs, order.jobId) })
    }
  }

  for (const [account, mine] of accounts) {
    add('account', {
      id: account, orderIds: mine.map((order) => order.orderId), title: mine[0].builderName ?? `Account ${account}`, place: `Account ${account}`,
      detail: plural(mine.length, 'order'),
    })
  }

  for (const community of communities) {
    const mine = orders.filter((order) => order.accountNumber === community.accountNumber && order.subdivision === community.subdivision
      && order.jobId === null && (order.orderTotal ?? 0) !== 0)
    add('job', {
      id: community.key, orderIds: mine.map((order) => order.orderId), title: placeName({ subdivision: community.subdivision }), place: mine[0]?.valtrimBuilderName ?? community.hyphenBuilder,
      detail: `${plural(community.orderCount, 'order')} for ${plural(community.lotCount, 'Lot')}`,
      amount: mine.reduce((sum, order) => sum + (order.orderTotal ?? 0), 0), date: community.firstDate,
    })
  }

  if (jobs.length > 0) {
    addHouses({ add, about, byId, sheetOrders, jobs })
  }

  if (extras) {
    for (const item of extras.ready) {
      const order = byId.get(item.orderId)
      if (order) add('extras', { ...about(order), detail: item.scope, amount: item.total, date: null })
    }
    for (const { order: item, changeOrder, amount, reason } of extras.different) {
      const order = byId.get(item.orderId)
      if (!order) continue
      add('different', {
        ...about(order), id: `${item.orderId}|${changeOrder.id}`, to: `/change-orders/${changeOrder.id}`, action: `Open ${changeOrder.number}`, amount: item.total, date: null,
        detail: reason === 'cancelled'
          ? `The builder cancelled PO ${item.poNumber} and ${changeOrder.number} is still open.`
          : `${changeOrder.number} is for ${formatMoney(amount)} and the PO for ${formatMoney(item.total)}.`,
      })
    }
    for (const { order: item, changeOrder } of extras.finished) {
      const order = byId.get(item.orderId)
      if (!order) continue
      add('approve', {
        ...about(order), id: `${item.orderId}|${changeOrder.id}`, to: `/change-orders/${changeOrder.id}`, action: `Open ${changeOrder.number}`,
        amount: changeOrder.amount, date: null, detail: `The builder received the work and ${changeOrder.number} is waiting for approval.`,
        // Only the receipt came for many of these: the Extra / CO knows the Lot.
        ...(!order.lot && { title: changeOrder.lots ? `Lot ${changeOrder.lots}` : changeOrder.number, place: changeOrder.community }),
      })
    }
  }

  for (const [key, area] of [['scheduled', 'calendar'], ['billing', 'billing']]) {
    for (const change of changesFor(area, changes, today)) {
      const [entry] = change.packages
      add(key, {
        id: change.key, orderIds: [change.orderId], title: `Lot ${change.lotNumber}`, place: change.community, amount: change.total,
        date: key === 'scheduled' ? change.dates[0] : null, detail: describeChange(change, formatMoney),
        ...(key === 'billing' && entry && {
          to: jobDrawInvoicePath(change.builderId, change.jobId, entry.phaseId, entry.id), action: `Open ${entry.number}`,
        }),
      })
    }
  }

  // An Option the builder took back and the Lot still has, when nothing above tells about it.
  for (const change of changes) {
    const left = (change.cancelledOptions ?? []).filter((option) => option.onLot)
    if (left.length === 0 || change.seen.length > 0 || toldAsChange.has(change.orderId)) continue
    add('options', {
      id: `cancelled|${change.key}`, orderIds: [change.orderId], title: `Lot ${change.lotNumber}`, place: change.community, detail: describeChange(change, formatMoney),
      to: jobSequenceSheetPath(change.builderId, change.jobId, change.phaseId), action: 'Open the Sequence Sheet',
    })
  }

  for (const { draft, items } of dates) {
    const inPhase = lotIdsOf(jobs, draft)
    for (const item of items) {
      add('dates', {
        id: item.key, title: `${item.eventType}, Lots ${draft.lotStart} to ${draft.lotEnd}`, place: draft.community, date: item.to,
        // The orders the Calendar worked the date out from: the ones at $0 do not count.
        orderIds: orders.filter((order) => order.status === 'OPEN' && order.startDate === item.to && inPhase.has(order.lotId)
          && (order.orderTotal ?? 0) !== 0 && eventOfTask(order.taskName) === item.eventType).map((order) => order.orderId),
        detail: [
          `From ${formatDay(item.from, { style: 'monthDay' })} to ${formatDay(item.to, { style: 'monthDay' })}.`,
          item.reason === 'partial' && `Only ${item.coveredCount} of its ${item.lotCount} Lots ${item.coveredCount === 1 ? 'has' : 'have'} an order.`,
          item.reason === 'confirmed' && 'Our date is confirmed.', item.reason === 'past' && 'Our date already passed.',
        ].filter(Boolean).join(' '),
      })
    }
  }

  const groups = Object.entries(GROUPS)
    .map(([key, group]) => ({
      key, ...group,
      rows: rows[key].sort((left, right) => right.late - left.late || text(left.date).localeCompare(text(right.date))
        || left.place.localeCompare(right.place) || left.title.localeCompare(right.title, 'en', { numeric: true })),
    }))
    .filter((group) => group.rows.length > 0)

  const byOrder = new Map()
  for (const { rows: groupRows, ...group } of groups) {
    for (const row of groupRows) {
      for (const orderId of row.orderIds) {
        byOrder.set(orderId, [...(byOrder.get(orderId) ?? []), { ...group, detail: row.detail, late: row.late, to: row.to ?? group.to ?? null, action: row.action ?? group.action ?? null }])
      }
    }
  }
  return {
    groups, byOrder,
    total: groups.reduce((sum, group) => sum + group.rows.length, 0),
    quiet: orders.filter((order) => order.status === 'OPEN' && !byOrder.has(order.orderId)),
  }
}

function sheetPath(jobs, jobId, phaseId = null) {
  const job = jobs.find((candidate) => Number(candidate.id) === jobId)
  return job ? jobSequenceSheetPath(job.builderId, job.id, phaseId) : null
}

function lotIdsOf(jobs, draft) {
  const job = jobs.find((candidate) => String(candidate.id) === String(draft.jobId))
  const phase = job?.sequenceSheet?.phases?.find((candidate) => String(candidate.id) === String(draft.phaseId))
  return new Set((phase?.lots ?? []).map((lot) => Number(lot.id)))
}

/** What the Sequence Sheets need: what Hyphen fills in, what is only told, and the Options written in the lines. */
function addHouses({ add, about, byId, sheetOrders, jobs }) {
  const { ready, check, waiting } = groupSheets(sheetOrders, jobs)
  const idsOf = (lots) => lots.flatMap((lot) => lot.orders.map((order) => order.orderId)).filter((id) => byId.has(id))
  const firstDate = (ids) => ids.map((id) => byId.get(id).startDate).filter(Boolean).sort()[0] ?? null

  for (const { key, job, proposal } of ready) {
    const lots = proposal.lots.filter((lot) => lotWork(lot) !== 'DONE')
    const ids = idsOf(lots)
    add('sheet', { id: key, orderIds: ids, title: `Job ${job.code}`, place: job.community, detail: describeSheetWork(lots), date: firstDate(ids) })
  }
  for (const { key, job, proposal } of [...ready, ...check]) {
    for (const lot of proposal.lots) {
      // The Options written in the lines are told below, on their own.
      const notes = attentionOf({ ...lot, options: { ...lot.options, rows: lot.options.rows.filter((row) => !row.coded) } })
      const ids = idsOf([lot]).filter((id) => byId.get(id).pendingMessages > 0)
      if (notes.length === 0 || ids.length === 0) continue
      add('check', {
        id: `${key}|${lot.key}`, orderIds: ids, title: `Lot ${lot.lotNumber}`, place: job.community, detail: notes.join(' '),
        to: jobSequenceSheetPath(job.builderId, job.id, lot.phaseId), action: 'Open the Sequence Sheet',
      })
    }
  }
  for (const { key, job, proposal } of waiting) {
    if (!job) continue // Told once, as a community without a Job.
    add('prices', {
      id: key, orderIds: idsOf(proposal.lots), title: `Job ${job.code}`, place: job.community, detail: plural(proposal.lots.length, 'Lot'),
      to: jobPlansOptionsPath(job.builderId, job.id), action: 'Open Plans & Options',
    })
  }

  // What the confirmation above does not solve: a price, an Option the Plan does not have, or a Lot already billed.
  for (const { job, proposal } of [...ready, ...check]) {
    for (const lot of proposal.lots) {
      const written = new Set(optionsToWrite(lot).map((row) => row.key))
      const odd = lot.options.rows.filter((row) => row.coded && needsAPerson(row.coded) && !written.has(row.key)).map((row) => row.coded)
      const ids = [...new Set(odd.map((row) => row.orderId))].filter((id) => byId.has(id))
      if (ids.length === 0) continue
      add('options', {
        ...about(byId.get(ids[0])), id: `options|${job.id}|${lot.key}`, orderIds: ids, date: firstDate(ids),
        amount: odd.reduce((sum, row) => sum + row.total, 0),
        detail: [...odd.map((row) => `${row.description}: ${lowerFirst(describeCoded(row, formatMoney))}.`), lot.optionsBilled && 'This Lot already has Options billed.']
          .filter(Boolean).join(' '),
        to: jobSequenceSheetPath(job.builderId, job.id, lot.phaseId), action: 'Open the Sequence Sheet',
      })
    }
  }
}

const lowerFirst = (value) => (/^[A-Z][a-z]/u.test(value) ? value.charAt(0).toLowerCase() + value.slice(1) : value)

/** "Jan 25 to Jan 27", "Dec 21", or ''. */
export function dayRange(start, end) {
  const [from, to] = [start, end].map((day) => formatDay(day, { style: 'monthDay' }))
  return from && to && from !== to ? `${from} to ${to}` : from || to
}

/** The answer an order opens with: { tone, title, detail }. `steps` are its entries of `byOrder`. */
export function orderVerdict(order, steps = [], lines = []) {
  const kind = workKind(order, lines)
  const [first] = steps
  if (first) {
    const named = {
      billing: 'This order changed after it was billed', scheduled: order.status === 'CANCELLED' ? 'Cancelled, and still on the Calendar' : 'Changed, and still on the Calendar',
      warranty: first.late > 0 ? `The builder asked for this visit ${plural(first.late, 'day')} ago` : 'The builder asks for a warranty visit',
      announced: 'The builder plans to back charge us', late: `${plural(first.late, 'day')} past its date and not received`,
      account: 'This Hyphen account has no Valtrim Builder', job: 'This community has no Job in Valtrim', prices: 'Its Job has no price list yet',
      sheet: 'Filled in, ready to confirm', options: 'Options to fix on the Lot', check: 'Hyphen and the Sequence Sheet do not say the same',
      extras: (order.orderTotal ?? 0) < 0 ? 'Back charge ready to confirm' : 'Extra ready to confirm', different: 'It does not match its Extra / CO',
      approve: 'Received, and its Extra / CO is not approved', dates: 'The builder wants another date', review: 'Valtrim could not read all of it',
    }[first.key]
    return {
      tone: first.tone, title: named,
      // The table under it already tells about each Option.
      detail: [first.key === 'options' ? null : first.detail, first.say ?? first.help].filter(Boolean),
    }
  }
  if (order.status === 'CANCELLED') return { tone: 'info', title: 'The builder cancelled this order', detail: ['Nothing of it is scheduled or billed here.'] }
  if (kind === 'RECEIPT') {
    return { tone: 'success', title: 'The builder received this work', detail: ['Its order was sent before Valtrim was connected to Hyphen, so only the receipt is here.'] }
  }
  if (kind === 'CHANGE') {
    return { tone: 'info', title: 'The builder changed this order', detail: ['The order was sent before Valtrim was connected to Hyphen, so only its change is here.'] }
  }
  if (order.status === 'COMPLETE') return { tone: 'success', title: 'The builder received this work', detail: ['There is nothing left to do here.'] }
  if (isBuildingOrder(order)) return { tone: 'info', title: 'This order is for a whole building', detail: ['It is not tied to one Lot. Nothing is compared with Valtrim.'] }
  const when = dayRange(order.startDate, order.endDate)
  if (kind === 'WARRANTY') return { tone: 'info', title: 'This visit was marked as handled', detail: ['It closes when the builder receives it.'] }
  if (order.linkStatus !== 'LINKED') {
    return { tone: 'info', title: 'Not compared with Valtrim', detail: [`${order.jobCode ? `Job ${order.jobCode} does not have this Lot.` : 'Its community has no Job.'} Choose the Job below if it exists.`] }
  }
  return { tone: 'success', title: 'Nothing to do', detail: [when ? `The builder expects it ${when}.` : 'The builder gave no date.'] }
}

const ORDER_VIEWS = {
  open: (order) => order.status === 'OPEN', todo: (order, byOrder) => byOrder.has(order.orderId), complete: (order) => order.status === 'COMPLETE',
  cancelled: (order) => order.status === 'CANCELLED', all: () => true,
}
export const ORDER_VIEW_LABELS = [
  { value: 'open', label: 'Open' }, { value: 'todo', label: 'With something to do' }, { value: 'complete', label: 'Received' },
  { value: 'cancelled', label: 'Cancelled' }, { value: 'all', label: 'All' },
]
export const inOrderView = (view, order, byOrder) => ORDER_VIEWS[view](order, byOrder)

/** The next step of an order in a few words, for the list. */
export function nextStep(order, steps = [], lines = []) {
  const [first] = steps
  if (first) return { tone: first.tone, text: first.key === 'late' || (first.key === 'warranty' && first.late > 0) ? `${plural(first.late, 'day')} late` : orderVerdict(order, steps, lines).title }
  if (order.status === 'CANCELLED') return { tone: 'default', text: 'Cancelled' }
  if (order.status === 'COMPLETE') return { tone: 'default', text: 'Received by the builder' }
  return { tone: 'default', text: upperFirst(orderVerdict(order, steps, lines).title) }
}

/** The other orders of the same house, the newest first. */
export function sameHouse(order, orders) {
  if (!text(order.lot)) return []
  return orders.filter((other) => other.orderId !== order.orderId && (order.lotId !== null
    ? other.lotId === order.lotId
    : other.accountNumber === order.accountNumber && other.subdivision === order.subdivision && lotKey(other.lot) === lotKey(order.lot)))
    .sort((left, right) => text(right.startDate).localeCompare(text(left.startDate)))
}

/** What the panel still has to show: the notes and lines its answer, or each other, do not say already. */
export function whatIsLeft(notes, lines, verdict) {
  const flat = (value) => text(value).replace(/^_+/u, '').replace(/\s+/gu, ' ')
  const said = verdict.detail.map(flat)
  const written = lines.map((line) => flat(line.description))
  return {
    notes: (notes ?? []).filter((note) => flat(note) && !written.includes(flat(note)) && !said.some((value) => value.endsWith(flat(note)))),
    lines: lines.length === 1 && Number(lines[0].total ?? 0) === 0 && said.includes(written[0]) ? [] : lines,
  }
}
