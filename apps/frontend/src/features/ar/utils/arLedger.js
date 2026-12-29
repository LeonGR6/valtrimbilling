// What every Lot, Phase and Job is worth, what was received and what is missing, added up from valtrim.ar_facts().
//
// A Lot is made of parts: each Draw, its Options, Hardware, Utility, a price difference, Retention and the Extras /
// COs on it. A part has sources: the Packages it was billed in, and what is still to be billed (packageId null).
// Everything is in cents here.
//
// The money of an invoice comes from two places that can tell about the same payment: QuickBooks and the checks. It is
// counted once (invoiceMoney). A payment that names no Lots is spread over the lines of its invoice.
//
// What is missing of a part is in one of three places: still to bill, on an unpaid invoice, or a difference (money
// came, but not all of it, or too much). An Extra / CO marked as DIFFERENCE adds nothing to what is owed: its money
// goes against the differences of its Lot or Phase.

export const toCents = (value) => Math.round(Number(value ?? 0) * 100)
export const toDollars = (cents) => cents / 100

const KIND_ORDER = ['DRAW', 'OPTIONS', 'HARDWARE', 'UTILITY', 'PRICE', 'CHANGE_ORDER', 'INVOICE', 'PHASE', 'RETENTION']
const EVENT_ORDER = ['EXT', 'DM', 'HW']

/** `total` cents shared by `weights` (cents, signed), exact to the cent. The weights themselves when they add up to it. */
export function shareOut(total, weights) {
  const sum = weights.reduce((all, weight) => all + weight, 0)
  if (sum === total) return [...weights]
  const base = sum === 0 ? weights.map(() => 1) : weights
  const baseSum = sum === 0 ? weights.length : sum
  let given = 0
  let seen = 0
  return base.map((weight) => {
    seen += weight
    const upTo = Math.round((total * seen) / baseSum)
    const share = upTo - given
    given = upTo
    return share
  })
}

/**
 * What was received of one invoice. `paid`: what QuickBooks says today. `checks`: what each applied check gives to it,
 * in the order they were applied, with what QuickBooks said was paid before. A check stays counted on its own until
 * QuickBooks catches up with it; one that was already in QuickBooks never adds to it.
 */
export function invoiceMoney(paid, checks) {
  const own = checks.filter((check) => !check.inQuickbooks)
  let after = 0
  let most = Math.max(paid, checks.reduce((sum, check) => sum + check.amount, 0))
  for (let index = own.length - 1; index >= 0; index -= 1) {
    after += own[index].amount
    most = Math.max(most, own[index].paidBefore + after)
  }
  return most
}

export function partLabel({ kind, draw, event, changeOrderNumber, invoiceNumber }) {
  const on = event ? ` ${event}` : ''
  switch (kind) {
    case 'DRAW': return `Draw ${draw}`
    case 'OPTIONS': return 'Options'
    case 'HARDWARE': return `Hardware${on}`
    case 'UTILITY': return `Utility${on}`
    case 'PRICE': return 'Price difference'
    case 'RETENTION': return 'Retention'
    case 'CHANGE_ORDER': return changeOrderNumber ?? 'Extra / CO'
    case 'INVOICE': return `Invoice ${invoiceNumber ?? ''} extra line`.replace('  ', ' ')
    default: return 'On the Phase, no Lot'
  }
}

export function partKey({ jobId, phaseId, lotId, kind, draw, event, changeOrderId, packageId }) {
  const place = lotId ? `L${lotId}` : phaseId ? `P${phaseId}` : `J${jobId}`
  return [
    place, kind, kind === 'DRAW' ? draw : '', kind === 'HARDWARE' || kind === 'UTILITY' ? event ?? '' : '',
    kind === 'CHANGE_ORDER' ? changeOrderId : '', kind === 'INVOICE' ? packageId : '',
  ].join('|')
}

const compareParts = (a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
  || (a.draw ?? 0) - (b.draw ?? 0)
  || EVENT_ORDER.indexOf(a.event) - EVENT_ORDER.indexOf(b.event)
  || (a.changeOrderId ?? 0) - (b.changeOrderId ?? 0)

const naturalOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare

const NO_MONEY = { expected: 0, received: 0, removed: 0, left: 0, toBill: 0, open: 0, difference: 0 }
export function addMoney(rows) {
  const total = { ...NO_MONEY }
  for (const row of rows) for (const field of Object.keys(total)) total[field] += row[field]
  return total
}

function partState(part) {
  if (part.difference < 0 && !part.settles) return 'OVER'
  if (part.settles) return part.received > 0 ? 'PAID' : 'WAITING'
  if (part.left === 0) return part.removed !== 0 ? 'REMOVED' : 'PAID'
  if (part.received !== 0) return 'SHORT'
  if (part.open > 0) return 'INVOICED'
  return part.sources.some((source) => source.packageId) ? 'IN_PACKAGE' : 'TO_BILL'
}

/** The state of a Lot, a Phase or a Job from its totals: the first thing somebody has to look at. */
export function moneyState(money) {
  if (money.expected === 0 && money.received === 0) return 'EMPTY'
  if (money.difference > 0) return 'SHORT'
  if (money.difference < 0) return 'OVER'
  if (money.left === 0) return 'PAID'
  if (money.received === 0) return money.open > 0 ? 'INVOICED' : 'TO_BILL'
  return 'IN_PROGRESS'
}

export function buildLedger(facts) {
  const lots = new Map(facts.lots.map((lot) => [lot.id, { ...lot, options: [] }]))
  const orders = new Map(facts.changeOrders.map((order) => [order.id, { ...order, parts: [] }]))
  const packages = new Map(facts.packages.map((item) => [item.id, { ...item, sources: [], checks: [] }]))
  for (const option of facts.options) lots.get(option.lotId)?.options.push({ ...option, amount: toCents(option.amount) })

  const parts = new Map()
  const partOf = (target) => {
    const lot = target.lotId ? lots.get(target.lotId) : null
    // A Lot moved to another Phase takes its money with it.
    const place = { jobId: lot?.jobId ?? target.jobId, phaseId: lot?.phaseId ?? target.phaseId ?? null, lotId: lot ? lot.id : null }
    const key = partKey({ ...target, ...place })
    let part = parts.get(key)
    if (!part) {
      const order = target.kind === 'CHANGE_ORDER' ? orders.get(target.changeOrderId) : null
      part = {
        key, ...place, kind: target.kind,
        draw: target.kind === 'DRAW' ? target.draw : null,
        event: target.kind === 'HARDWARE' || target.kind === 'UTILITY' ? target.event ?? null : null,
        changeOrderId: order?.id ?? null, packageId: target.kind === 'INVOICE' ? target.packageId : null,
        settles: order?.treatment === 'DIFFERENCE' || target.kind === 'PHASE',
        // What an Extra / CO that pays a difference is for. It is not owed on top of the Draws.
        covers: 0, sources: [], adjustments: [], money: [],
      }
      part.label = partLabel({ ...part, changeOrderNumber: order?.number, invoiceNumber: packages.get(part.packageId)?.invoiceNumber })
      parts.set(key, part)
      order?.parts.push(part)
    }
    return part
  }
  const addSource = (part, packageId, amount) => {
    const known = packages.get(packageId) ? packageId : null
    let source = part.sources.find((item) => item.packageId === known)
    if (!source) {
      source = { part, packageId: known, amount: 0, received: 0 }
      part.sources.push(source)
      if (known) packages.get(known).sources.push(source)
    }
    source.amount += amount
    return source
  }

  // What is owed ---------------------------------------------------------------------------------------------
  const held = new Map()
  const hold = (row) => {
    if (!row.retention || !row.lotId) return
    held.set(row.lotId, (held.get(row.lotId) ?? 0) + toCents(row.retention))
  }
  for (const row of facts.unbilled) {
    if (!lots.has(row.lotId)) continue
    addSource(partOf(row), null, toCents(row.amount))
    hold(row)
  }
  const orderPackage = new Map()
  for (const row of facts.billed) {
    if (row.kind === 'CHANGE_ORDER') {
      orderPackage.set(row.changeOrderLine, row.packageId)
      continue
    }
    const jobId = packages.get(row.packageId)?.jobId
    addSource(partOf({ ...row, jobId }), row.packageId, toCents(row.amount))
    if (row.kind === 'RETENTION') held.set(row.lotId, (held.get(row.lotId) ?? 0) - toCents(row.amount))
    hold(row)
  }
  for (const [lotId, amount] of held) if (lotId && amount !== 0) addSource(partOf({ lotId, kind: 'RETENTION' }), null, amount)
  for (const order of orders.values()) {
    order.amount = 0
    for (const line of order.lines) {
      const amount = toCents(line.amount)
      const part = partOf({ jobId: order.jobId, phaseId: order.phaseId, lotId: line.lotId, kind: 'CHANGE_ORDER', changeOrderId: order.id })
      addSource(part, orderPackage.get(line.id) ?? null, amount)
      if (part.settles) part.covers += amount
      order.amount += amount
    }
  }
  for (const item of packages.values()) {
    item.net = toCents(item.net)
    item.total = item.invoiced && item.total != null ? toCents(item.total) : item.net
    item.balance = item.invoiced && item.balance != null ? toCents(item.balance) : null
    item.isOut = Boolean(item.invoiced) || item.workflow !== 'DRAFT'
    if (item.total !== item.net) {
      // A line written by hand on the invoice, or an amount changed in QuickBooks.
      addSource(partOf({ jobId: item.jobId, phaseId: item.phaseId, kind: 'INVOICE', packageId: item.id }), item.id, item.total - item.net)
    }
  }

  // What was received ----------------------------------------------------------------------------------------
  const receive = (source, amount, entry) => {
    if (amount === 0) return
    source.received += amount
    source.part.money.push({ ...entry, amount })
  }
  const entryOf = (line) => ({ via: 'CHECK', checkId: line.checkId, checkNumber: line.checkNumber, receivedOn: line.receivedOn })
  for (const row of facts.allocations) {
    const line = { ...row, amount: toCents(row.amount), paidBefore: toCents(row.paidBefore) }
    const named = packages.get(line.packageId)
    if (line.kind === 'INVOICE') {
      // The invoice was cancelled after it was paid: its money stays on the Phase.
      if (named) named.checks.push({ line, source: null })
      else receive(addSource(partOf({ ...line, kind: 'PHASE' }), null, 0), line.amount, entryOf(line))
      continue
    }
    const targets = line.kind === 'CHANGE_ORDER' && !line.lotId && orders.get(line.changeOrderId)?.parts.length
      ? orders.get(line.changeOrderId).parts : [partOf(line)]
    const sources = targets.flatMap((part) => {
      const onPackage = part.sources.find((source) => source.packageId && source.packageId === named?.id)
        ?? part.sources.find((source) => source.packageId) ?? part.sources[0]
      return [onPackage ?? addSource(part, null, 0)]
    })
    const shares = shareOut(line.amount, sources.map((source) => source.amount))
    sources.forEach((source, index) => {
      const share = { ...line, amount: shares[index] }
      if (source.packageId) packages.get(source.packageId).checks.push({ line: share, source })
      else receive(source, share.amount, entryOf(share))
    })
  }
  for (const item of packages.values()) {
    const closed = item.workflow === 'PAID_CLOSED' && item.balance === null
    const paid = item.balance !== null ? item.total - item.balance : closed ? item.total : 0
    const byCheck = new Map()
    for (const { line } of item.checks) {
      const known = byCheck.get(line.checkId) ?? { inQuickbooks: Boolean(line.inQuickbooks), paidBefore: line.paidBefore, amount: 0 }
      known.amount += line.amount
      byCheck.set(line.checkId, known)
    }
    item.received = invoiceMoney(paid, [...byCheck.values()])
    let rest = item.received
    for (const { line, source } of item.checks) {
      if (!source) continue
      receive(source, line.amount, entryOf(line))
      rest -= line.amount
    }
    if (rest !== 0) {
      const open = item.sources.map((source) => source.amount - source.received)
      const shares = shareOut(rest, open)
      const whole = item.checks.filter(({ source }) => !source).map(({ line }) => line)
      const entry = {
        via: paid > 0 ? (closed ? 'CLOSED' : 'QUICKBOOKS') : 'CHECK', packageId: item.id,
        checkId: whole.at(-1)?.checkId, checkNumber: whole.map((line) => line.checkNumber).join(', ') || undefined,
        // Nobody said which Lots this money is for.
        spread: rest !== open.reduce((sum, amount) => sum + amount, 0),
      }
      item.sources.forEach((source, index) => receive(source, shares[index], entry))
    }
    item.left = item.total - item.received
  }
  for (const row of facts.adjustments) {
    const part = partOf(row)
    part.adjustments.push({ ...row, amount: toCents(row.amount) })
  }

  // Adding up ------------------------------------------------------------------------------------------------
  for (const part of parts.values()) {
    part.expected = part.settles ? 0 : part.sources.reduce((sum, source) => sum + source.amount, 0)
    part.received = part.sources.reduce((sum, source) => sum + source.received, 0)
    part.removed = part.adjustments.reduce((sum, item) => sum + item.amount, 0)
    part.left = part.expected - part.received - part.removed
    part.toBill = 0
    part.open = 0
    if (!part.settles) {
      for (const source of part.sources) {
        if (source.received !== 0) continue
        if (packages.get(source.packageId)?.isOut) part.open += source.amount
        else part.toBill += source.amount
      }
    }
    part.difference = part.left - part.toBill - part.open
    part.state = partState(part)
  }

  const byLot = new Map()
  const byPhase = new Map()
  const byJob = new Map()
  const push = (map, id, part) => (map.has(id) ? map.get(id).push(part) : map.set(id, [part]))
  for (const part of [...parts.values()].sort(compareParts)) {
    if (part.lotId) push(byLot, part.lotId, part)
    else if (part.phaseId) push(byPhase, part.phaseId, part)
    else push(byJob, part.jobId, part)
  }
  const withMoney = (row, own) => {
    const money = addMoney(own)
    return { ...row, ...money, state: moneyState(money) }
  }
  const lotRows = facts.lots.map((lot) => withMoney({ ...lots.get(lot.id), parts: byLot.get(lot.id) ?? [] }, byLot.get(lot.id) ?? []))
  const lotsOf = new Map()
  for (const lot of lotRows) push(lotsOf, lot.phaseId, lot)
  const phaseRows = facts.phases.map((phase) => {
    const own = (lotsOf.get(phase.id) ?? []).sort((a, b) => naturalOrder(a.number, b.number))
    const loose = byPhase.get(phase.id) ?? []
    return withMoney({ ...phase, lots: own, parts: loose }, [...own, ...loose])
  })
  const phasesOf = new Map()
  for (const phase of phaseRows) push(phasesOf, phase.jobId, phase)
  const jobRows = facts.jobs.map((job) => {
    const own = (phasesOf.get(job.id) ?? []).sort((a, b) => naturalOrder(a.code, b.code) || naturalOrder(a.building ?? '', b.building ?? ''))
    const loose = byJob.get(job.id) ?? []
    return withMoney({ ...job, phases: own, parts: loose }, [...own, ...loose])
  })

  return {
    jobs: jobRows,
    jobById: new Map(jobRows.map((job) => [job.id, job])),
    phaseById: new Map(phaseRows.map((phase) => [phase.id, phase])),
    lotById: new Map(lotRows.map((lot) => [lot.id, lot])),
    packageById: packages,
    orderById: orders,
    parts,
  }
}

/** The parts of a Lot or a Phase whose money came short or over, as valtrim.remove_ar_differences takes them. */
export function differenceItems(row) {
  const parts = [...(row.parts ?? []), ...(row.lots ?? []).flatMap((lot) => lot.parts)]
  return parts.filter((part) => part.difference !== 0).map((part) => ({
    jobId: part.jobId, phaseId: part.phaseId, lotId: part.lotId, kind: part.kind, drawNumber: part.draw, eventType: part.event,
    packageId: part.packageId, changeOrderId: part.changeOrderId, amount: toDollars(part.difference),
  }))
}

/**
 * The Extras / COs that look like the payment of a difference: approved as extra work, not paid, and for exactly what
 * their Lots (or a Phase, when they name no Lot) came short. Answers Map(change order id → { phaseId }).
 */
export function differenceOrders(ledger, jobId) {
  const found = new Map()
  const job = ledger.jobById.get(jobId)
  if (!job) return found
  for (const order of ledger.orderById.values()) {
    if (order.jobId !== jobId || order.treatment === 'DIFFERENCE' || order.amount <= 0) continue
    if (order.parts.some((part) => part.received !== 0)) continue
    const onLots = order.parts.filter((part) => part.lotId)
    if (onLots.length === order.parts.length) {
      if (onLots.every((part) => ledger.lotById.get(part.lotId).difference === part.expected)) found.set(order.id, { phaseId: order.phaseId ?? null })
    } else if (onLots.length === 0) {
      const same = job.phases.filter((phase) => phase.difference === order.amount && (!order.phaseId || order.phaseId === phase.id))
      if (same.length === 1) found.set(order.id, { phaseId: same[0].id })
    }
  }
  return found
}
