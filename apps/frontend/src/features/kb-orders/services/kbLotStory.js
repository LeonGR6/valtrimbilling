// What a Lot says at a glance: the state of each Draw, the answer in one sentence, and its orders put under the Draw
// they pay. Pure: no I/O (tests/kb-lot-story.test.mjs).

import { formatMoney } from '../../../utils/format.js'
import { describeOption, oddOptions } from './kbHouse.js'
import { hidesOptions, LOT_STATUS } from './kbOrderRecord.js'

// KB Home rounds each order to the dollar.
const ROUNDING = 1

/** SAME, DIFFERENT, NONE (KB Home has no order yet) or UNKNOWN (nothing in Valtrim to compare with). */
export function drawState(draw) {
  if (!draw.orders || draw.kb === null) return 'NONE'
  if (draw.expected === null) return 'UNKNOWN'
  return Math.abs(draw.kb - draw.expected) > ROUNDING ? 'DIFFERENT' : 'SAME'
}

const list = (words) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0] ?? '')
const drawsIn = (lot, state) => (lot.draws ?? []).filter((draw) => drawState(draw) === state)
const named = (draws) => `${draws.length > 1 ? 'Draws' : 'Draw'} ${list(draws.map((draw) => String(draw.draw)))}`

/** Where to look, in a few words, for a row of the list. */
export function lotReason(lot) {
  if (hidesOptions(lot)) return 'The total matches, its Options do not'
  const different = drawsIn(lot, 'DIFFERENT')
  if (lot.status === 'DIFFERENT' && different.length > 0) {
    return different.length === 1 && different[0].options ? `${named(different)}, the one with the Options` : named(different)
  }
  if (lot.status === 'WAITING') return `${named(drawsIn(lot, 'NONE'))} not ordered yet`
  if (lot.status === 'MATCHES') return 'Every Draw matches'
  return LOT_STATUS[lot.status]?.label ?? ''
}

/** "Option 2000402: KB Home $686.00, Valtrim $699.00", for each part of the money that is not the same. */
export const describeMoney = (item) => `${item.code === 'Base house' ? '' : 'Option '}${describeOption(item)}`

/** The answer of the Lot: { tone, title, detail: [sentences] }. `pdf` is what the PDFs say, when they are here. */
export function lotVerdict(lot, { pdf = null, orders = [] } = {}) {
  if (!lot) return { tone: 'info', title: 'Not compared', detail: ['This community has no Valtrim Job. Choose one in Communities to compare its Lots.'] }
  const { status } = lot
  if (hidesOptions(lot)) {
    return { tone: 'warning', title: 'The total matches, but its Options do not', detail: lot.moneyDifferences.map((item) => `${describeMoney(item)}.`) }
  }
  if (status === 'DIFFERENT') {
    const different = drawsIn(lot, 'DIFFERENT')
    const off = lot.difference ?? 0
    const title = Math.abs(off) > ROUNDING
      ? `KB Home ordered ${formatMoney(Math.abs(off))} ${off < 0 ? 'less' : 'more'} than Valtrim expects`
      : 'The Draws do not match, though the total does'
    const odd = pdf?.state === 'READY'
      ? [...(pdf.base?.state === 'DIFFERENT' ? [{ ...pdf.base, code: 'Base house' }] : []), ...oddOptions(pdf.options)]
      : []
    if (odd.length > 0) return { tone: 'error', title, detail: odd.map((item) => `${describeMoney(item)}.`) }
    const carrier = different.some((draw) => draw.options)
    return {
      tone: 'error', title,
      detail: [`It is in ${named(different)}${different.length === 1 && carrier ? ', the one with the Options' : ''}.${
        carrier && pdf?.state !== 'READY' ? ' Open the PDF of its order to compare each Option.' : ''}`],
    }
  }
  if (status === 'WAITING') {
    const left = drawsIn(lot, 'NONE')
    const back = orders.filter((order) => order.goneAt && order.type === 'Work Order' && left.some((draw) => draw.draw === order.drawNumber))
    if (back.length > 0) {
      const draws = left.filter((draw) => back.some((order) => order.drawNumber === draw.draw))
      return {
        tone: 'warning', title: `KB Home took back the order of ${named(draws)}`,
        detail: [`${back.map((order) => formatMoney(order.amount)).join(' and ')}, and no new order has come yet. The other Draws are right.`],
      }
    }
    const amount = left.reduce((sum, draw) => sum + (draw.expected ?? 0), 0)
    return { tone: 'info', title: 'What KB Home ordered is right', detail: [`${named(left)} ${left.length > 1 ? 'have' : 'has'} no order yet: ${formatMoney(amount)} to come.`] }
  }
  if (status === 'MATCHES') return { tone: 'success', title: 'KB Home matches Valtrim', detail: [`Every Draw is ordered, ${formatMoney(lot.kb)} in all.`] }
  const { label, color, help } = LOT_STATUS[status]
  return { tone: color === 'default' ? 'info' : color, title: label, detail: [help] }
}

/** The orders of a Lot: each Draw with the ones that pay it, and the others (extras, cancelled, of no known Draw). */
export function lotLedger(lot, orders) {
  const draws = (lot?.draws ?? []).map((draw) => ({
    ...draw, state: drawState(draw),
    paidBy: orders.filter((order) => order.type === 'Work Order' && !order.goneAt && order.drawNumber === draw.draw),
  }))
  const placed = new Set(draws.flatMap((draw) => draw.paidBy.map((order) => order.orderNumber)))
  return { draws, others: orders.filter((order) => !placed.has(order.orderNumber)) }
}

const FOLD_FROM = 4
/** The Options under their Draw: the ones that are not right always show; many that are the same are folded. */
export function foldOptions(options) {
  if (options.length < FOLD_FROM) return { shown: options, folded: [] }
  const odd = new Set(oddOptions(options))
  const folded = options.filter((option) => !odd.has(option))
  return folded.length > 1 ? { shown: options.filter((option) => odd.has(option)), folded } : { shown: options, folded: [] }
}
