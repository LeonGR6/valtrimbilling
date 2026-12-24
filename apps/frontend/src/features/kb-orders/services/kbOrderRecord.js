import { formatDay, formatMoment, formatMoney } from '../../../utils/format.js'

// How KB Orders reads: words for each status, what changed in an order, and the filters of the lists.

export const ATTENTION = {
  NEW: { label: 'New', color: 'primary', help: 'KB Home added this order since the community was last read.' },
  CHANGED: { label: 'Changed', color: 'warning', help: 'KB Home changed this order after it was first read.' },
  GONE: { label: 'Gone', color: 'error', help: 'This order is no longer in the KB Home list. KB Home may have cancelled it.' },
}

const REVIEWED = { label: 'Reviewed', color: 'success', help: 'Someone already looked at what happened with this order.' }
const NO_CHANGES = { label: 'No changes', color: 'default', help: 'This order is as it was the first time the community was read.' }

/** What an order shows: what waits for review, that a rule or a person took care of it, or that nothing happened. */
export function orderState(order) {
  if (order.attention && order.rule) {
    return { label: 'By rule', color: 'default', help: `${ATTENTION[order.attention].label}, and it needs no review: “${order.rule}”` }
  }
  return ATTENTION[order.attention] ?? (order.reviewedAt ? REVIEWED : NO_CHANGES)
}

export const LOT_STATUS = {
  DIFFERENT: { label: 'Different', color: 'error', help: 'KB Home has a Draw for another amount than Valtrim expects.' },
  UNKNOWN_ORDER: { label: 'Unknown order', color: 'warning', help: 'KB Home has a Work Order that is none of the Draws Valtrim knows.' },
  SEVERAL_LOTS: { label: 'Repeated Lot', color: 'warning', help: 'The Job has this Lot number more than once, so it cannot be compared.' },
  NO_PRICE: { label: 'No price', color: 'warning', help: 'The Lot has no price, or the Job no billing setup, to compare with.' },
  WAITING: { label: 'Waiting', color: 'info', help: 'What KB Home ordered is right. Some Draw has no order yet.' },
  MATCHES: { label: 'Matches', color: 'success', help: 'Every Draw is ordered for the amount Valtrim expects.' },
  NOT_ORDERED: { label: 'Not ordered', color: 'default', help: 'KB Home has no Work Order for this Lot yet.' },
  NO_LOT: { label: 'Not in Valtrim', color: 'default', help: 'KB Home has orders for this Lot, and the Valtrim Job does not have it.' },
}

const PROBLEMS = ['DIFFERENT', 'UNKNOWN_ORDER', 'SEVERAL_LOTS', 'NO_PRICE']

/** The total is right, and what it is made of is not: only the PDF tells it. */
export const hidesOptions = (lot) => ['MATCHES', 'WAITING'].includes(lot.status) && lot.moneyDifferences?.length > 0
export const isProblem = (lot) => PROBLEMS.includes(lot.status) || hidesOptions(lot)

export const LOT_VIEWS = [
  { value: 'problems', label: 'Differences', fits: (lot) => isProblem(lot) && !lot.checkedAt && !lot.rule },
  { value: 'waiting', label: 'Waiting', fits: (lot) => lot.status === 'WAITING' && !hidesOptions(lot) },
  { value: 'matches', label: 'Match', fits: (lot) => lot.status === 'MATCHES' && !hidesOptions(lot) },
  { value: 'notOrdered', label: 'Not ordered', fits: (lot) => lot.status === 'NOT_ORDERED' },
  { value: 'noLot', label: 'Not in Valtrim', fits: (lot) => lot.status === 'NO_LOT' },
  { value: 'all', label: 'All', fits: () => true },
]

const lotOrder = (a, b) => (a.jobCode ?? '').localeCompare(b.jobCode ?? '', 'en', { numeric: true })
  || a.lotKey.localeCompare(b.lotKey, 'en', { numeric: true })
const newestFirst = (a, b) => (b.lastSent ?? '').localeCompare(a.lastSent ?? '') || lotOrder(a, b)

/** The Lots of a view that hold every word of the search. Lots Valtrim lacks come newest first. */
export function filterLots(lots, { view, search = '' }) {
  const { fits } = LOT_VIEWS.find(({ value }) => value === view) ?? LOT_VIEWS[0]
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  return lots
    .filter((lot) => {
      if (!fits(lot)) return false
      const text = [lot.community, lot.jobCode, lot.jobCommunity, `lot ${lot.lotKey}`, lot.plan, lot.address, lot.phase]
        .filter(Boolean).join(' ').toLowerCase()
      return words.every((word) => text.includes(word))
    })
    .sort(view === 'noLot' ? newestFirst : lotOrder)
}

export const countLots = (lots) => Object.fromEntries(
  LOT_VIEWS.map(({ value, fits }) => [value, lots.filter(fits).length]),
)

/** What KB Home pays for the Options: the order of their Draw without the Draw's part of the Plan price. */
export function kbOptionsAmount(lot) {
  const draw = lot.draws.find(({ options }) => options)
  if (!draw || draw.kb === null || lot.options === null) return null
  return Math.round((draw.kb - (draw.expected - lot.options)) * 100) / 100
}

const FIELD_LABELS = {
  community: 'Community', lot: 'Lot', address: 'Address', description: 'Description', type: 'Type', amount: 'Amount',
  dateSent: 'Date sent', paySequence: 'Pay Seq',
}

const listOf = (words) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0] ?? '')

const TYPE_NAMES = { 'Work Order': 'Work Orders', 'Field PO': 'Field POs', 'Customer Service': 'Customer Service orders' }
const EVENT_NAMES = { NEW: 'new', CHANGED: 'changed', GONE: 'gone' }

/** A rule in words, written by the app from what the rule really does, never by the AI: { does, where }. */
export function describeKbRule(rule, overview) {
  const community = overview?.communities.find(({ id, division }) => id === rule.communityId && division === rule.division)
  const division = overview?.divisions.find(({ code }) => code === rule.division)
  const place = rule.communityId ? community?.name ?? `Community ${rule.communityId}` : division?.name ?? rule.division ?? 'Every community'
  const where = rule.lots.length ? `${place} · ${rule.lots.length === 1 ? 'Lot' : 'Lots'} ${rule.lots.join(', ')}` : place

  if (rule.kind === 'ACCEPT_DIFFERENCE') {
    const side = { KB_LOWER: ' when KB Home pays less', KB_HIGHER: ' when KB Home pays more' }[rule.direction] ?? ''
    return { does: `Accept a difference of up to ${formatMoney(rule.maxDifference)}${side}`, where }
  }
  if (rule.kind === 'DRAW') return { does: `Pay Seq ${rule.paySequence} is Draw ${rule.drawNumber}`, where }

  const orders = rule.types.length ? listOf(rule.types.map((type) => TYPE_NAMES[type])) : 'orders'
  const which = [
    rule.contains && `with “${rule.contains}” in the description`,
    rule.minAmount !== null && `of ${formatMoney(rule.minAmount)} or more`,
    rule.maxAmount !== null && `of ${formatMoney(rule.maxAmount)} or less`,
  ].filter(Boolean).join(', ')
  if (rule.kind === 'NOTE') return { does: `Show “${rule.note}” next to the ${orders}${which && ` ${which}`} to review`, where }

  const only = rule.onlyFields.length
    ? `. The changed ones, only when nothing but the ${listOf(rule.onlyFields.map((field) => FIELD_LABELS[field].toLowerCase()))} changed` : ''
  return { does: `Do not ask to review ${listOf(rule.events.map((event) => EVENT_NAMES[event]))} ${orders}${which && ` ${which}`}${only}`, where }
}

/** What a rule would do right now, from the count of its preview. */
export function describeRuleEffect({ rule, count }) {
  const things = rule.kind === 'ACCEPT_DIFFERENCE' ? (count === 1 ? 'Lot' : 'Lots') : (count === 1 ? 'order' : 'orders')
  if (!count) return `Right now it fits no ${rule.kind === 'ACCEPT_DIFFERENCE' ? 'Lot' : 'order'}. It will work for the ones to come.`
  return `Right now it fits ${count} ${things}.`
}

/** What each value of the KB Home list is called, in the order it is shown. */
export const LAYOUT_FIELDS = {
  orderNumber: 'Order number', community: 'Community', lot: 'Lot', address: 'Address', description: 'Description', amount: 'Amount',
  type: 'Type', dateSent: 'Date sent', paySequence: 'Pay Seq', tract: 'Tract', dateViewed: 'Date viewed', currentSequence: 'Current sequence',
}

/** "Amount $1,042.00 → $1,055.00 · Lot 024 → 025", or what happened to the whole order. */
export function describeKbChange({ kind, fields = {} }) {
  const show = (name, value) => {
    if (value === null || value === undefined || value === '') return 'none'
    if (name === 'amount') return formatMoney(Number(value))
    return name === 'dateSent' ? formatDay(value) : String(value)
  }
  // The number of a community says nothing to a person; the order already shows its name.
  const parts = Object.entries(fields).map(([name, { from, to }]) => (name === 'community'
    ? 'Moved to another community'
    : `${FIELD_LABELS[name] ?? name} ${show(name, from)} → ${show(name, to)}`))
  if (kind === 'GONE') return 'No longer in the KB Home list'
  return [kind === 'BACK' ? 'Back in the KB Home list' : null, ...parts].filter(Boolean).join(' · ')
}

/** The line under each division: when it was last read, or why it could not be. */
export function describeRun(run) {
  if (!run) return 'Never read'
  if (run.status === 'RUNNING') return `Reading… ${run.read} read${run.left ? `, ${run.left} left` : ''}`
  const found = [[run.new, 'new'], [run.changed, 'changed'], [run.gone, 'gone']].filter(([count]) => count > 0)
    .map(([count, word]) => `${count} ${word}`)
  if (run.status === 'SUCCESS' && !found.length) found.push('nothing new')
  const communities = `${run.read} ${run.read === 1 ? 'community' : 'communities'}`
  return `${run.status === 'FAILED' ? 'Stopped' : 'Last read'} ${formatMoment(run.finishedAt)}: ${[communities, ...found].join(', ')}`
}

// The schedule does not try these again by itself (private.kb_portal_schedule_due).
const NEEDS_A_PERSON = ['LOGIN_FAILED', 'WRONG_DIVISION', 'NOT_SET_UP', 'PORTAL_CHANGED', 'NOT_ALLOWED']

/** `automatic`: whether there are automatic reads to talk about. */
export function runProblem(run, { automatic = true } = {}) {
  if (run?.status !== 'FAILED') return null
  return automatic && NEEDS_A_PERSON.includes(run.errorCode)
    ? `${run.error} Automatic reads of this division are stopped until a read by hand works.`
    : run.error
}

/**
 * What a read by hand does next, from the last run of its division:
 *   WAIT  it is still going · NEXT  a part finished and communities are left · DONE  nothing else to do.
 * A part that read nothing is not followed by another one, so it can never go round forever.
 */
export function nextReadStep(run, runId) {
  if (!run || run.id !== runId) return 'DONE'
  if (run.status === 'RUNNING') return 'WAIT'
  return run.status === 'SUCCESS' && run.left > 0 && run.read + run.failed > 0 ? 'NEXT' : 'DONE'
}

/** The last read of each division that finished between two looks at the overview. */
export const finishedReads = (before, after) => after.divisions
  .filter(({ code, lastRun }) => {
    if (!lastRun || lastRun.status === 'RUNNING') return false
    const known = before?.divisions.find((division) => division.code === code)?.lastRun
    return known?.id !== lastRun.id || known.status === 'RUNNING'
  })
  .map(({ lastRun }) => lastRun)
