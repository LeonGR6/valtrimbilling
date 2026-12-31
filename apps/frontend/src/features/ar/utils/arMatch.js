// What a check pays: from every line the AI read on it to an invoice, an Extra / CO, or the Draws and Options of Lots.
//
// The AI only says what is printed. Here each line looks, in this order, for the invoice it names; the Extra / CO, KB
// Home order or Hyphen order it names; the Lots it names; and, last, an amount that only one thing has. Every
// proposal says why (`reason`) and how good it is: SURE (it names it and the amount is right) or CHECK (somebody has
// to look). What nobody can tell stays UNASSIGNED. A person applies the check.

import { shareOut, toCents, toDollars } from './arLedger.js'

const plainKey = (value) => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
const lotKey = (value) => plainKey(String(value ?? '').replace(/^\s*(lots?|units?|homesites?)\b/i, '')).replace(/^0+(?=\d)/, '')
const words = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\bbros\b/g, 'brothers').trim()
const usd = (cents) => `$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** The numbers written in a line that can be the one of an invoice or an order, longest first. */
const numbersIn = (text) => [...new Set(String(text ?? '').match(/[A-Za-z]{0,4}-?\d[\d-]{3,}/g) ?? [])].map(plainKey).sort((a, b) => b.length - a.length)

/** Every number of a reading to look for with valtrim.ar_find_references. */
export function referenceNumbers(reading) {
  const numbers = (reading?.lines ?? []).flatMap((line) => [line.order, line.changeOrder, line.invoice, ...numbersIn(line.text)])
  return [...new Set([...numbers, ...numbersIn(reading?.memo)].map(plainKey).filter((key) => key.length >= 3))].slice(0, 1000)
}

/** The Jobs a line says by their number: its own ("1300"), or one written after "Job" in the line or the memo. */
function jobsByCode(jobs, line, memo) {
  const written = [line.text, memo].flatMap((text) => [...String(text ?? '').matchAll(/\b(?:job|project|proj)\b[\s.:#]*(?:no\.?\s*)?([\w-]+)/gi)].map((match) => match[1]))
  for (const code of [line.job, ...written].map(plainKey).filter(Boolean)) {
    const found = jobs.filter((job) => plainKey(job.code) === code)
    if (found.length > 0) return found
  }
  return []
}

export function builderOptions(ledger) {
  const builders = new Map(ledger.jobs.map((job) => [job.builderId, job.builder]))
  return [...builders].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
}

/** The Builder of a check: the one of the invoices, Jobs and orders it names, else the one whose name is on it. */
export function guessBuilder(ledger, reading, references = []) {
  const count = new Map()
  const vote = (jobId) => {
    const builderId = ledger.jobById.get(jobId)?.builderId
    if (builderId) count.set(builderId, (count.get(builderId) ?? 0) + 1)
  }
  const invoices = invoiceIndex(ledger)
  const lines = reading?.lines?.length > 0 ? reading.lines : [{ text: '' }]
  for (const line of lines) {
    invoices.get(plainKey(line.invoice))?.forEach((item) => vote(item.jobId))
    jobsByCode(ledger.jobs, line, reading?.memo).forEach((job) => vote(job.id))
  }
  references.forEach((item) => vote(item.jobId))
  const [best, second] = [...count].sort((a, b) => b[1] - a[1])
  if (best && best[1] !== second?.[1]) return best[0]
  const payer = words(reading?.payer)
  const noise = new Set(['homes', 'home', 'inc', 'llc', 'corp', 'corporation', 'company', 'co', 'the', 'of', 'group', 'builders', 'communities', 'california', 'southern', 'lp'])
  const main = (name) => words(name).split(' ').filter((word) => !noise.has(word))
  const named = builderOptions(ledger).filter(({ name }) => main(name).length > 0 && main(name).every((word) => payer.split(' ').includes(word)))
  if (named.length === 1) return named[0].id
  // Nobody known is on it, but one invoice is for exactly this money.
  const total = toCents(reading?.amount)
  const same = total > 0 ? [...ledger.packageById.values()].filter((item) => item.invoiced && item.total === total) : []
  return same.length === 1 ? ledger.jobById.get(same[0].jobId)?.builderId ?? null : null
}

function invoiceIndex(ledger, builderId = null) {
  const index = new Map()
  const add = (key, item) => key && index.set(key, [...(index.get(key) ?? []), item])
  for (const item of ledger.packageById.values()) {
    if (builderId && ledger.jobById.get(item.jobId)?.builderId !== builderId) continue
    if (item.invoiced) add(plainKey(item.invoiceNumber), item)
    add(plainKey(item.number), item)
  }
  return index
}

const targetOf = (part, packageId) => ({
  kind: part.kind, jobId: part.jobId, phaseId: part.phaseId, lotId: part.lotId, draw: part.draw, event: part.event,
  changeOrderId: part.changeOrderId, packageId: packageId ?? part.sources.find((source) => source.packageId)?.packageId ?? null,
})

/** `amount` cents shared by parts, by what each one still has open. Nothing for the ones that get zero. */
function giveTo(parts, amount, open) {
  const shares = shareOut(amount, parts.map(open))
  return parts.map((part, index) => ({ ...targetOf(part), amount: shares[index] })).filter((line) => line.amount !== 0)
}

const groupOf = (part) => `${part.kind}|${part.draw ?? ''}|${part.event ?? ''}|${part.changeOrderId ?? ''}`
const GROUP_LIMIT = 10
// Builders and Valtrim round the percentages of a Draw in another way.
const ROUNDING = 100
// How far the price of Valtrim can be from what is paid and still be the same work, as part of the amount.
const CLOSE = 0.15

/** "20 Example Lane" and "20 EXAMPLE LN" are the same house: its number and the first word of its street. */
const addressKeys = (text) => [...words(text).matchAll(/\b(\d{1,6}) (?:(?:n|s|e|w|north|south|east|west) )?([a-z]{3,})/g)].map((match) => `${match[1]} ${match[2]}`)

/**
 * Which parts an amount pays: the Draws, Options… that add up to it over all the Lots, or the closest ones.
 * Answers { parts, amounts: same|near|filled }.
 */
function chooseParts(parts, amount, open) {
  const payable = parts.filter((part) => open(part) > 0)
  if (payable.length === 0) return null
  const groups = new Map()
  for (const part of payable) groups.set(groupOf(part), [...(groups.get(groupOf(part)) ?? []), part])
  const list = [...groups.values()].slice(0, GROUP_LIMIT).map((group) => ({ group, sum: group.reduce((all, part) => all + open(part), 0) }))
  let exact = []
  let near = null
  for (let mask = 1; mask < 2 ** list.length; mask += 1) {
    const chosen = list.filter((_, index) => mask & (2 ** index))
    const off = Math.abs(chosen.reduce((all, { sum }) => all + sum, 0) - amount)
    const found = { parts: chosen.flatMap(({ group }) => group), off, size: chosen.length }
    if (off === 0) exact.push(found)
    else if (!near || off < near.off || (off === near.off && found.size < near.size)) near = found
  }
  if (exact.length > 0) {
    exact = exact.sort((a, b) => a.size - b.size)
    return { parts: exact[0].parts, amounts: exact.length === 1 || exact[0].size < exact[1].size ? 'same' : 'several' }
  }
  if (near.off <= amount * CLOSE) return { parts: near.parts, amounts: 'near', off: near.off }
  // In the order the Lot is billed, until the money ends.
  const filled = []
  let rest = amount
  for (const part of payable) {
    if (rest <= 0) break
    filled.push(part)
    rest -= open(part)
  }
  return { parts: filled, amounts: 'filled' }
}

const lotsText = (lots) => (lots.length === 1 ? `Lot ${lots[0].number}` : `${lots.length} Lots`)

export function proposeLines({ ledger, reading, references = [], builderId = null }) {
  const invoices = invoiceIndex(ledger, builderId)
  const byKey = new Map()
  for (const item of references) if (!builderId || ledger.jobById.get(item.jobId)?.builderId === builderId) byKey.set(item.key, [...(byKey.get(item.key) ?? []), item])
  const jobs = ledger.jobs.filter((job) => !builderId || job.builderId === builderId)
  // What the lines before this one already took, so two lines never pay the same thing.
  const taken = new Map()
  const open = (part) => part.left - (taken.get(part.key) ?? 0)
  const openInvoice = (item) => item.left - (taken.get(`I${item.id}`) ?? 0)
  const take = (lines) => {
    for (const line of lines) {
      if (line.kind === 'UNASSIGNED') continue
      const item = ledger.packageById.get(line.packageId)
      if (item) taken.set(`I${item.id}`, (taken.get(`I${item.id}`) ?? 0) + line.amount)
      if (line.partKey) taken.set(line.partKey, (taken.get(line.partKey) ?? 0) + line.amount)
      else if (item) for (const source of item.sources) taken.set(source.part.key, (taken.get(source.part.key) ?? 0) + (source.amount - source.received))
    }
  }
  const spread = (parts, amount) => {
    const shares = shareOut(amount, parts.map(open))
    return parts.map((part, index) => ({ ...targetOf(part), partKey: part.key, amount: shares[index] })).filter((line) => line.amount !== 0)
  }
  const answer = (lines, level, reason) => {
    take(lines)
    return lines.map((line) => ({ ...line, level, reason }))
  }

  const toInvoice = (item, amount, lots) => {
    const number = item.invoiceNumber ?? item.number
    const partsOf = item.sources.map((source) => source.part).filter((part) => lots.some((lot) => lot.id === part.lotId))
    if (partsOf.length > 0) {
      const chosen = chooseParts(partsOf, amount, open)
      if (chosen) {
        return answer(spread(chosen.parts, amount).map((line) => ({ ...line, packageId: item.id })), chosen.amounts === 'same' ? 'SURE' : 'CHECK',
          `Invoice ${number}, ${lotsText(lots)}${chosen.amounts === 'same' ? '' : ': the amount is not what those Lots owe'}`)
      }
    }
    const off = amount - openInvoice(item)
    const target = { kind: 'INVOICE', jobId: item.jobId, phaseId: item.phaseId ?? null, packageId: item.id, amount }
    if (amount < 0) return answer([target], 'CHECK', `Invoice ${number}: ${usd(amount)} taken off`)
    if (off === 0) return answer([target], 'SURE', `Invoice ${number}, paid in full`)
    if (openInvoice(item) <= 0) return answer([target], 'CHECK', `Invoice ${number} was already paid`)
    return answer([target], 'CHECK', `Invoice ${number}: ${usd(off)} ${off < 0 ? 'less' : 'more'} than it owes`)
  }

  const toOrder = (order, amount, lots) => {
    const named = order.parts.filter((part) => lots.some((lot) => lot.id === part.lotId))
    const parts = named.length > 0 ? named : order.parts
    const owed = order.parts.reduce((sum, part) => sum + (part.settles ? part.covers - part.received : part.left), 0)
    if (parts.length === 0) return null
    const target = named.length > 0
      ? spread(named, amount)
      : [{ kind: 'CHANGE_ORDER', jobId: order.jobId, phaseId: order.phaseId ?? null, changeOrderId: order.id, packageId: order.parts[0].sources[0]?.packageId ?? null, partKey: order.parts[0].key, amount }]
    if (amount < 0) return answer(target, 'CHECK', `${order.number}: ${usd(amount)} taken off`)
    return answer(target, amount === owed ? 'SURE' : 'CHECK', `${order.number}${amount === owed ? ', paid in full' : `: ${usd(amount - owed)} ${amount < owed ? 'less' : 'more'} than it owes`}`)
  }

  const toLots = (lots, amount, { draw = null, option = null, why = null } = {}) => {
    const all = lots.flatMap((lot) => lot.parts).filter((part) => !part.settles)
    const job = ledger.jobById.get(lots[0].jobId)
    let parts = all
    if (amount < 0) {
      // Money taken off: from what this check pays of those Lots, else from what they already paid.
      const asked = all.filter((part) => (option ? part.kind === 'OPTIONS' : !draw || part.draw === draw))
      const paidBy = (list, paid) => ({ list: list.filter((part) => paid(part) > 0), paid })
      const inCheck = (part) => taken.get(part.key) ?? 0
      const from = [paidBy(asked, inCheck), paidBy(all, inCheck), paidBy(asked, (part) => part.received)].find(({ list }) => list.length > 0)
      if (!from) return null
      const shares = shareOut(amount, from.list.map(from.paid))
      return answer(from.list.map((part, index) => ({ ...targetOf(part), partKey: part.key, amount: shares[index] })).filter((line) => line.amount !== 0),
        'CHECK', `${lotsText(lots)}, ${[...new Set(from.list.map((part) => part.label))].join(' + ')}: ${usd(amount)} taken off`)
    }
    if (option) parts = all.filter((part) => part.kind === 'OPTIONS')
    else if (draw) parts = all.filter((part) => (part.kind === 'DRAW' && part.draw === draw) || (part.kind === 'OPTIONS' && draw === job?.optionsDraw) || part.kind === 'HARDWARE')
    let chosen = null
    if (option) {
      // One Option of the Lot, not all of them.
      const same = lots.flatMap((lot) => lot.options.filter((item) => plainKey(item.code) === plainKey(option)))
      if (same.length > 0 && same.reduce((sum, item) => sum + item.amount, 0) === amount) {
        chosen = { parts: parts.filter((part) => open(part) > 0), amounts: 'same' }
      }
    }
    if (!chosen?.parts.length) {
      const named = chooseParts(parts, amount, open)
      // "Draw 1 + options": what adds up over the whole Lot is better than what comes close in that Draw.
      const whole = named?.amounts === 'same' ? null : chooseParts(all, amount, open)
      const paid = draw && !named && whole?.amounts !== 'same' ? parts.filter((part) => part.kind === 'DRAW') : []
      if (paid.length > 0) return answer(spread(paid, amount), 'CHECK', `${lotsText(lots)}: Draw ${draw} was already paid`)
      chosen = whole && (whole.amounts === 'same' || !named) ? whole : named
    }
    if (!chosen) {
      const paid = all.filter((part) => part.received !== 0)
      return paid.length === 0 ? null : answer([{ ...targetOf(paid.at(-1)), partKey: paid.at(-1).key, amount }], 'CHECK', `${lotsText(lots)} has nothing left to pay`)
    }
    if (chosen.amounts === 'filled' && lots.length === 1 && amount > all.reduce((sum, part) => sum + Math.max(open(part), 0), 0)) {
      // Some Builders name a building by its first Lot, and pay all of it.
      const phase = ledger.jobs.flatMap((item) => item.phases).find((item) => item.id === lots[0].phaseId)
      const lines = byPhase(amount, phase)
      if (lines) return lines.map((line) => ({ ...line, reason: `${line.reason}. It only names Lot ${lots[0].number}` }))
      return answer([{ kind: 'PHASE', jobId: phase.jobId, phaseId: phase.id, amount }], 'CHECK', `Phase ${phase.code}: it names Lot ${lots[0].number}, but it is more than that Lot owes`)
    }
    const names = [...new Set(chosen.parts.map((part) => part.label))].join(' + ')
    const from = why ? `${why}: ` : ''
    const text = {
      same: 'the amount is the same', several: 'other parts have the same amount', near: `${usd(chosen.off ?? 0)} off`,
      filled: 'the amount fits no Draw, so it was filled in order',
    }[chosen.amounts]
    return answer(spread(chosen.parts, amount), chosen.amounts === 'same' ? 'SURE' : 'CHECK', `${from}${lotsText(lots)}, ${names}: ${text}`)
  }

  const jobsNamed = (line) => {
    const byCode = jobsByCode(jobs, line, reading?.memo)
    if (byCode.length > 0) return byCode
    const text = ` ${words([line.community, line.job, line.text, reading?.memo].filter(Boolean).join(' '))} `
    const named = jobs.filter((job) => words(job.community).length >= 4 && text.includes(` ${words(job.community)} `))
    const longest = Math.max(0, ...named.map((job) => job.community.length))
    return named.filter((job) => job.community.length === longest)
  }
  const byAddress = new Map()
  for (const lot of jobs.flatMap((job) => job.phases).flatMap((phase) => phase.lots)) {
    const [key] = addressKeys(lot.address)
    if (key) byAddress.set(key, [...(byAddress.get(key) ?? []), lot])
  }
  const lotsAt = (line) => {
    const found = new Set(addressKeys(line.text).flatMap((key) => (byAddress.get(key)?.length === 1 ? byAddress.get(key) : [])))
    return found.size === 1 ? [...found] : []
  }
  const lotsNamed = (line, jobList) => {
    const wanted = new Set(line.lots.map(lotKey))
    if (wanted.size === 0) return []
    const perJob = jobList.map((job) => {
      let phases = job.phases
      if (line.phase) {
        const same = phases.filter((phase) => plainKey(phase.code) === plainKey(line.phase.replace(/^\s*phase\b/i, '')))
        if (same.length > 0) phases = same
      }
      return phases.flatMap((phase) => phase.lots).filter((lot) => wanted.has(lotKey(lot.number)))
    }).filter((lots) => lots.length >= wanted.size)
    // A Lot number that two Phases or two Jobs have names none of them.
    return perJob.length === 1 && perJob[0].length === wanted.size ? perJob[0] : []
  }

  const proposeOne = (line) => {
    const amount = toCents(line.amount)
    const jobList = jobsNamed(line)
    const keys = [line.invoice, line.order, line.changeOrder].map(plainKey).filter(Boolean)
    const allKeys = [...new Set([...keys, ...numbersIn(line.text)])]
    const invoice = allKeys.map((key) => invoices.get(key)).find((found) => found?.length === 1)?.[0]
    if (invoice) return toInvoice(invoice, amount, lotsNamed(line, [ledger.jobById.get(invoice.jobId)]))
    for (const key of allKeys) {
      const found = byKey.get(key) ?? []
      const orderIds = [...new Set(found.map((item) => item.changeOrderId).filter(Boolean))]
      if (orderIds.length === 1 && ledger.orderById.has(orderIds[0])) {
        const order = ledger.orderById.get(orderIds[0])
        const lines = toOrder(order, amount, lotsNamed(line, [ledger.jobById.get(order.jobId)]))
        if (lines) return lines
      }
      const lotIds = [...new Set(found.map((item) => item.lotId).filter(Boolean))]
      if (lotIds.length === 1) {
        const item = found.find(({ lotId }) => lotId)
        const lines = toLots([ledger.lotById.get(item.lotId)], amount, { draw: item.draw ?? line.draw, why: `${item.source === 'KB' ? 'KB Home' : 'Hyphen'} order ${key}` })
        if (lines) return lines
      }
    }
    const lots = lotsNamed(line, jobList.length > 0 ? jobList : jobs)
    if (lots.length > 0) {
      const lines = toLots(lots, amount, { draw: line.draw, option: line.option })
      // Without the name of the Job, a Lot number alone says little.
      if (lines) return jobList.length > 0 ? lines : lines.map((item) => ({ ...item, level: 'CHECK', reason: `${item.reason}. Only Job ${ledger.jobById.get(lots[0].jobId).code} has it` }))
    }
    const house = lotsAt(line)
    if (house.length > 0) {
      const lines = toLots(house, amount, { draw: line.draw, option: line.option, why: house[0].address })
      if (lines) return lines
    }
    if (jobList.length === 1 && line.phase && amount > 0) {
      const phases = jobList[0].phases.filter((phase) => plainKey(phase.code) === plainKey(line.phase.replace(/^\s*phase\b/i, '')))
      if (phases.length > 0) {
        const chosen = chooseParts(phases.flatMap((phase) => phase.lots).flatMap((lot) => lot.parts)
          .filter((part) => !part.settles && (!line.draw || part.draw === line.draw || part.kind === 'OPTIONS')), amount, open)
        if (chosen?.amounts === 'same') return answer(spread(chosen.parts, amount), 'CHECK', `Phase ${phases[0].code}, ${[...new Set(chosen.parts.map((part) => part.label))].join(' + ')}: the amount is the same`)
        if (phases.length === 1) return answer([{ kind: 'PHASE', jobId: phases[0].jobId, phaseId: phases[0].id, amount }], 'CHECK', `Phase ${phases[0].code}: it names no Lot`)
      }
    }
    return null
  }

  const openInvoices = () => [...ledger.packageById.values()]
    .filter((item) => item.invoiced && openInvoice(item) > 0 && builderId && ledger.jobById.get(item.jobId)?.builderId === builderId)
  // The only invoice, invoices, or Draw of a Phase with this amount.
  const byAmount = (amount) => {
    const invoicesLeft = openInvoices()
    const same = invoicesLeft.filter((item) => openInvoice(item) === amount)
    if (same.length === 1) return toInvoice(same[0], amount, []).map((line) => ({ ...line, level: 'CHECK', reason: `Only invoice ${same[0].invoiceNumber} owes this amount` }))
    if (same.length > 1 || amount <= 0) return null
    const several = invoicesThatAddUp(invoicesLeft.map((item) => ({ item, amount: openInvoice(item) })), amount)
    if (several) return several.flatMap(({ item, amount: owed }) => toInvoice(item, owed, []).map((line) => ({ ...line, level: 'CHECK', reason: `Invoices that add up to the amount: ${item.invoiceNumber}` })))
    return byPhase(amount) ?? paidInvoice(amount)
  }
  // Draws and Options of a whole Phase that add up to the amount, when only one Phase and one way does. For a Phase the
  // check names (`only`), also the ones that come closest: the Builder can pay it at another price.
  const byPhase = (amount, only = null) => {
    if (!builderId) return null
    const exact = []
    const near = []
    const apart = []
    for (const job of jobs) {
      for (const phase of job.phases.filter((item) => !only || item.id === only.id)) {
        const groups = new Map()
        for (const part of phase.lots.flatMap((lot) => lot.parts)) if (!part.settles && open(part) > 0 && !['RETENTION', 'CHANGE_ORDER'].includes(part.kind)) groups.set(groupOf(part), [...(groups.get(groupOf(part)) ?? []), part])
        const list = [...groups.values()].slice(0, GROUP_LIMIT).map((parts) => ({ parts, sum: parts.reduce((sum, part) => sum + open(part), 0) }))
        for (let mask = 1; mask < 2 ** list.length; mask += 1) {
          const chosen = list.filter((_, index) => mask & (2 ** index))
          const off = amount - chosen.reduce((sum, item) => sum + item.sum, 0)
          const found = { job, phase, off, parts: chosen.flatMap(({ parts }) => parts) }
          if (off === 0) exact.push(found)
          else if (Math.abs(off) <= ROUNDING && amount >= 100 * ROUNDING) near.push(found)
          else if (only) apart.push(found)
        }
      }
    }
    let list = exact.length > 0 ? exact : near
    if (list.length === 0) {
      const [best, second] = apart.sort((a, b) => Math.abs(a.off) - Math.abs(b.off))
      // Only when nothing else comes nearly as close: at least twice as far.
      if (best && Math.abs(best.off) <= amount * CLOSE && (!second || Math.abs(second.off) >= 2 * Math.abs(best.off))) list = [best]
    }
    if (list.length !== 1) return null
    const [{ job, phase, parts, off }] = list
    const names = [...new Set(parts.map((part) => part.label))].join(' + ')
    if (Math.abs(off) > ROUNDING) return answer(spread(parts, amount), 'CHECK', `${names} of Phase ${phase.code} of Job ${job.code} is the closest, and the check pays ${usd(off)} ${off < 0 ? 'less' : 'more'}`)
    return answer(spread(parts, amount), 'CHECK', off === 0
      ? `Only ${names} of Phase ${phase.code} of Job ${job.code} adds up to this amount`
      : `${names} of Phase ${phase.code} of Job ${job.code} is ${usd(off)} ${off < 0 ? 'more' : 'less'}: it can be the rounding`)
  }
  // A check that is received late: QuickBooks already has its payment.
  const paidInvoice = (amount) => {
    const same = [...ledger.packageById.values()].filter((item) => item.invoiced && item.total === amount && item.left <= 0 && !taken.has(`I${item.id}`)
      && builderId && ledger.jobById.get(item.jobId)?.builderId === builderId)
    if (same.length !== 1) return null
    return toInvoice(same[0], amount, []).map((line) => ({ ...line, reason: `Invoice ${same[0].invoiceNumber} is for this amount and was already paid` }))
  }

  const printed = (reading?.lines ?? []).filter((line) => toCents(line.amount) !== 0)
  const total = toCents(reading?.amount)
  if (printed.length === 0) {
    if (total <= 0) return []
    const memoLine = { text: reading.memo ?? '', lots: [], amount: reading.amount }
    return finish(proposeOne(memoLine) ?? byAmount(total) ?? [{ kind: 'UNASSIGNED', amount: total, level: 'NONE', reason: 'The check does not say what it pays' }], reading.memo ?? '')
  }
  // The ones that name something go first: what they leave open is what an amount alone can point to.
  // Deductions go last: they come off what the other lines pay.
  const found = printed.map((line) => (line.amount > 0 ? proposeOne(line) : null))
  printed.forEach((line, index) => { if (line.amount < 0) found[index] = proposeOne(line) })
  if (total > 0 && found.every((lines) => lines === null)) {
    // Nothing it names is in Valtrim, but the check as a whole can be one invoice.
    const whole = openInvoices().filter((item) => openInvoice(item) === total)
    const lines = whole.length === 1
      ? toInvoice(whole[0], total, []).map((line) => ({ ...line, level: 'CHECK', reason: `The whole check is what invoice ${whole[0].invoiceNumber} owes` }))
      : whole.length === 0 && paidInvoice(total)
    if (lines) return finish(lines, `${printed.length} lines on the check`)
  }
  return printed.flatMap((line, index) => finish(
    found[index] ?? byAmount(toCents(line.amount)) ?? [{ kind: 'UNASSIGNED', amount: toCents(line.amount), level: 'NONE', reason: line.amount < 0 ? 'Money taken off the check: choose what it comes off' : 'Nothing in Valtrim matches it' }],
    line.text,
  ))
}

const finish = (lines, printed) => lines.map((line) => ({
  kind: line.kind, jobId: line.jobId ?? null, phaseId: line.phaseId ?? null, lotId: line.lotId ?? null, draw: line.draw ?? null,
  event: line.event ?? null, packageId: line.packageId ?? null, changeOrderId: line.changeOrderId ?? null,
  amount: toDollars(line.amount), printed, level: line.level, reason: line.reason,
}))

/** The only group of 2 to 6 invoices that adds up to an amount; null when there is none, or more than one. */
export function invoicesThatAddUp(list, amount) {
  if (list.length > 24) return null
  const sorted = [...list].filter((entry) => entry.amount <= amount).sort((a, b) => b.amount - a.amount)
  const rest = sorted.map((_, index) => sorted.slice(index).reduce((sum, entry) => sum + entry.amount, 0))
  const found = []
  const look = (from, left, chosen) => {
    if (found.length > 1) return
    if (left === 0) {
      if (chosen.length > 1) found.push(chosen)
      return
    }
    if (chosen.length === 6) return
    for (let index = from; index < sorted.length && rest[index] >= left; index += 1) {
      if (sorted[index].amount <= left) look(index + 1, left - sorted[index].amount, [...chosen, sorted[index]])
    }
  }
  look(0, amount, [])
  return found.length === 1 ? found[0] : null
}

/** Lines for the parts a person chose, sharing `amount` (dollars) by what each still has open. */
export function linesForParts(parts, amount) {
  return finish(giveTo(parts, toCents(amount), (part) => Math.max(part.left, 0)).map((line) => ({ ...line, level: 'CHOSEN', reason: null })), '')
}
