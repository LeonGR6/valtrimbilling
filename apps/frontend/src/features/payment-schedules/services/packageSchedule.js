import { cleanNamePart, PACKAGE_DOCUMENT_BUCKET } from '../../release-templates/services/packageRelease.js'
import { formatMoney, normalizeCodeKey } from './paymentScheduleRecord.js'
import { formatAmount } from '../../../utils/format.js'

// Generating a Payment Schedule for a Package: which cell of the Job's schedules
// each Lot and draw of the Package is, and the names of the files and paths
// involved. Pure; the network lives in the repository and the PDF in its own
// module.

export { PACKAGE_DOCUMENT_BUCKET }

function toCents(value) {
  return Math.round(Number(value) * 100)
}

// What share of a Package line is paid: its net amount over its gross amount. The
// builder deducts Retention and OCIP / WRAP from the gross, and the Package already
// holds the result, so what a request asks for is the net, not the schedule's gross
// price. A line with no amounts (or no gross) is taken whole.
function netRatio(line) {
  const gross = Number(line.grossAmount)
  const net = Number(line.netAmount)
  return gross > 0 && Number.isFinite(net) ? net / gross : 1
}

/**
 * The Lot / draw lines of a Package, as the schedule is compared with. A Package
 * line is the amount of one draw of one Lot; hardware and options billed apart
 * are not part of the schedule. `netRatio` turns a gross amount of the line into
 * what is requested after Retention and OCIP / WRAP.
 */
export function packageScheduleLines(record) {
  return (record?.persistedDrawLines ?? []).map((line) => {
    const base = Number(line.baseDrawAmount) || 0
    const hardware = Number(line.hardwareAmount) || 0
    const ratio = netRatio(line)
    const acceptedCents = [...new Set([toCents(base), toCents(base + hardware)])]
    return {
      phase: line.phaseCode ?? '',
      lot: String(line.lotNumber ?? ''),
      draw: Number(line.drawIndex) + 1,
      label: line.utilityLabel ?? `Lot ${line.lotNumber}`,
      isUtilityBuilding: Boolean(line.isUtilityBuilding),
      packageAmount: base,
      netRatio: ratio,
      // The schedule prints the price of the draw. Where the hardware is billed
      // inside the draw, it is part of that price.
      acceptedCents,
      // The same amounts after Retention and OCIP / WRAP, for a schedule that already
      // prints the net.
      acceptedNetCents: acceptedCents.map((cents) => Math.round(cents * ratio)),
    }
  })
}

/**
 * The Utility a Package bills, one entry per Phase: a Package bills the Utility building
 * of a Phase by Calendar event (EXT, DM, HW), so one Phase may have several lines.
 * `billed` is what the Package bills of it, `price` the building's whole price.
 */
export function packageUtilityLines(record) {
  const phases = new Map()
  for (const line of record?.persistedUtilityLines ?? []) {
    const phase = line.phaseCode ?? ''
    const entry = phases.get(phase) ?? {
      phase,
      label: line.utilityLabel ?? 'Utility',
      events: [],
      billedCents: 0,
      priceCents: toCents(line.basePrice ?? 0),
    }
    entry.billedCents += toCents(line.utilityAmount ?? 0)
    if (line.eventType && !entry.events.includes(line.eventType)) entry.events.push(line.eventType)
    phases.set(phase, entry)
  }
  return [...phases.values()].map(({ billedCents, priceCents, ...entry }) => ({
    ...entry,
    billed: billedCents / 100,
    price: priceCents / 100,
  }))
}

// The Options that are the Utility: "UTILITY 5", "Utility Closet". A "Laundry Utility Sink" is not.
const UTILITY_OPTION = /^\s*utilit(y|ies)\b/i

/**
 * The Utility a Package bills as an Option of each Lot ("UTILITY 5" on Lots 6 to 11) instead of as a Utility
 * building: one entry per Phase and Lot, adding its units.
 */
export function packageUtilityOptionLines(record) {
  const lots = new Map()
  for (const line of record?.persistedOptionLines ?? []) {
    if (!UTILITY_OPTION.test(line.optionCode ?? '') && !UTILITY_OPTION.test(line.description ?? '')) continue
    const cents = toCents(line.price ?? 0)
    if (cents === 0) continue

    const phase = line.phaseCode ?? ''
    const lot = String(line.lotNumber ?? '')
    const key = `${normalizeCodeKey(phase)}|${normalizeCodeKey(lot)}`
    const entry = lots.get(key) ?? { phase, lot, names: [], billedCents: 0 }
    const name = line.description || line.optionCode
    if (!entry.names.includes(name)) entry.names.push(name)
    entry.billedCents += cents
    lots.set(key, entry)
  }
  return [...lots.values()].map(({ billedCents, ...entry }) => ({ ...entry, billed: billedCents / 100 }))
}

function byNewestConfirmation(left, right) {
  return Date.parse(right.confirmedAt ?? 0) - Date.parse(left.confirmedAt ?? 0)
}

/**
 * Finds the schedule cell of every line of the Package.
 *  - A cell matches by Phase, Lot and draw, comparing the normalized codes. A
 *    cell without a Phase matches the Lot and draw in any Phase.
 *  - When two schedules hold the same cell, the most recently confirmed wins.
 *
 * Returns `matches` (line, cell, template and whether the amounts agree),
 * `unmatched` lines, and `sources`: each schedule that has a match with the
 * cells to highlight, in order.
 *
 * `utilityLines` is the Utility billed per Phase and `utilityOptionLines` the one billed as an Option
 * of each Lot: `utilityOptions` are those found with their amount, `utilityOptionsUnmatched` the others.
 */
// A schedule that prints the net may differ by a cent from the Package: the builder
// rounds each deduction on its own.
const NET_TOLERANCE_CENTS = 1

/**
 * Whether a cell prints the gross price of the line or its net: `gross`, `net`, `both`
 * (the same number, when nothing is deducted) or null when it is neither.
 */
export function cellBasis(line, cell) {
  const cents = toCents(cell.amount)
  const gross = line.acceptedCents.includes(cents)
  // The rounding allowance only matters when something is deducted: without
  // deductions the net is the gross, to the cent.
  const tolerance = (line.netRatio ?? 1) === 1 ? 0 : NET_TOLERANCE_CENTS
  const net = (line.acceptedNetCents ?? line.acceptedCents).some(
    (accepted) => Math.abs(accepted - cents) <= tolerance,
  )
  if (gross && net) return 'both'
  return gross ? 'gross' : net ? 'net' : null
}

export function matchPackageToSchedules(lines, templates, utilityLines = [], utilityOptionLines = []) {
  const indexed = [...templates].sort(byNewestConfirmation).map((template) => {
    const exact = new Map()
    const anyPhase = new Map()
    for (const cell of template.mapping?.cells ?? []) {
      const lotDraw = `${normalizeCodeKey(cell.lot)}|${cell.draw}`
      if (cell.phase === null || cell.phase === '') {
        if (!anyPhase.has(lotDraw)) anyPhase.set(lotDraw, cell)
      } else {
        const key = `${normalizeCodeKey(cell.phase)}|${lotDraw}`
        if (!exact.has(key)) exact.set(key, cell)
      }
    }
    return { template, exact, anyPhase }
  })

  const matches = []
  const unmatched = []
  for (const line of lines) {
    const lotDraw = `${normalizeCodeKey(line.lot)}|${line.draw}`
    const phaseKey = `${normalizeCodeKey(line.phase)}|${lotDraw}`
    let found = null
    for (const entry of indexed) {
      const cell = entry.exact.get(phaseKey) ?? entry.anyPhase.get(lotDraw)
      if (cell) {
        found = { template: entry.template, cell }
        break
      }
    }

    if (!found) {
      unmatched.push(line)
    } else {
      const basis = cellBasis(line, found.cell)
      matches.push({
        line,
        cell: found.cell,
        template: found.template,
        // The schedule may print the gross price or the net: either one agrees.
        basis,
        amountsAgree: basis !== null,
      })
    }
  }

  // The Utility of a Phase: every Utility amount the schedule prints for that Phase is
  // highlighted, whatever part of it the Package bills (one Calendar event, or all).
  const utility = []
  const utilityUnmatched = []
  for (const line of utilityLines) {
    const phase = normalizeCodeKey(line.phase)
    let found = null
    for (const { template } of indexed) {
      const cells = (template.mapping?.utilityCells ?? [])
        .filter((cell) => phase !== '' && normalizeCodeKey(cell.phase ?? '') === phase)
      if (cells.length > 0) {
        found = { template, cells }
        break
      }
    }
    if (!found) {
      utilityUnmatched.push(line)
      continue
    }
    const printedCents = found.cells.reduce((total, cell) => total + toCents(cell.amount), 0)
    utility.push({
      line,
      template: found.template,
      cells: found.cells,
      printed: printedCents / 100,
      // Billing the whole building, or the part one or more events stand for.
      whole: toCents(line.billed) === printedCents,
    })
  }

  // The Utility billed as an Option of a Lot is the Utility amount of that same Lot, and only when
  // both say the same amount. A Job whose schedules print no Utility has nothing to compare with.
  const utilityOptions = []
  const utilityOptionsUnmatched = []
  const printsUtility = indexed.filter(({ template }) => (template.mapping?.utilityCells ?? []).length > 0)
  for (const line of printsUtility.length > 0 ? utilityOptionLines : []) {
    const phase = normalizeCodeKey(line.phase)
    const lot = normalizeCodeKey(line.lot)
    const candidates = printsUtility
      .map(({ template }) => {
        const ofLot = template.mapping.utilityCells.filter((cell) => normalizeCodeKey(cell.lot) === lot)
        const exact = ofLot.filter((cell) => normalizeCodeKey(cell.phase ?? '') === phase)
        // As in the draws, an amount with no Phase is of that Lot in any Phase.
        const cells = exact.length > 0 ? exact : ofLot.filter((cell) => !normalizeCodeKey(cell.phase ?? ''))
        return { template, cells, printedCents: cells.reduce((total, cell) => total + toCents(cell.amount), 0) }
      })
      .filter(({ cells }) => cells.length > 0)
    const found = candidates.find(({ printedCents }) => printedCents === toCents(line.billed))
    if (found) utilityOptions.push({ line, template: found.template, cells: found.cells })
    else {
      utilityOptionsUnmatched.push({
        ...line,
        printed: candidates.length > 0 ? candidates[0].printedCents / 100 : null,
      })
    }
  }

  const sources = indexed
    .map(({ template }) => {
      const own = matches.filter((match) => match.template === template)
      const ownUtility = [...new Set(
        [...utility, ...utilityOptions]
          .filter((match) => match.template === template)
          .flatMap((match) => match.cells),
      )]
      return {
        template,
        cells: [...own.map((match) => match.cell), ...ownUtility],
        utilityCount: ownUtility.length,
        // Whether the schedule prints gross prices or net amounts, from its own cells.
        ...(({ basis, mixed }) => ({ basis, mixed }))(scheduleBasis(own)),
      }
    })
    .filter((source) => source.cells.length > 0)

  return {
    matches,
    unmatched,
    sources,
    differing: matches.filter((match) => !match.amountsAgree),
    utility,
    utilityUnmatched,
    utilityOptions,
    utilityOptionsUnmatched,
  }
}

// --- Previously Invoiced and This Request -----------------------------------
//
// A matrix schedule leaves two rows blank for each invoice. "This Request" is
// what this Package bills in each draw; "Previously Invoiced" is what the earlier
// Packages of the Job billed in the same draw, for the Lots of that schedule. The
// totals are per schedule, so a Package that touches two schedules fills each
// with its own.

function isEarlier(candidate, record) {
  const left = Date.parse(candidate.createdAt ?? 0)
  const right = Date.parse(record.createdAt ?? 0)
  return left !== right ? left < right : Number(candidate.id) < Number(record.id)
}

/**
 * The earlier Packages of the Job that can count as already invoiced: draw
 * Packages that are not cancelled and were made before this one, oldest first.
 */
export function listEarlierPackages(record, packages) {
  return (packages ?? [])
    .filter((candidate) => (
      candidate.id !== record.id
      && candidate.jobId === record.jobId
      && (candidate.packageType ?? 'DRAW') === 'DRAW'
      && candidate.status !== 'CANCELLED'
      && isEarlier(candidate, record)
    ))
    .sort((left, right) => (
      Date.parse(left.createdAt ?? 0) - Date.parse(right.createdAt ?? 0)
      || Number(left.id) - Number(right.id)
    ))
}

/** What a matched line asks for: the schedule's amount when they agree, else the Package's. */
export function requestedAmount(match) {
  return match.amountsAgree ? match.cell.amount : match.line.packageAmount
}

/**
 * What a matched line requests before Retention and OCIP / WRAP, in cents. When the
 * schedule prints the net, its amount is already after the deductions, so the gross
 * is the Package amount that leads to it.
 */
export function requestedGrossCents(match) {
  if (match.basis === 'net') {
    const printed = toCents(match.cell.amount)
    const nets = match.line.acceptedNetCents ?? []
    const at = nets.findIndex((net) => Math.abs(net - printed) <= NET_TOLERANCE_CENTS)
    return match.line.acceptedCents[at] ?? toCents(match.line.packageAmount)
  }
  return toCents(requestedAmount(match))
}

/**
 * What a matched line requests after Retention and OCIP / WRAP, in cents: the form
 * asks for the net. A schedule that prints the net is taken as printed; one that
 * prints the gross is reduced by the Package's own deductions.
 */
export function requestedNetCents(match) {
  if (match.basis === 'net') return toCents(match.cell.amount)
  return Math.round(toCents(requestedAmount(match)) * (match.line.netRatio ?? 1))
}

function sumByDraw(matches, centsOf = requestedGrossCents) {
  const totals = new Map()
  for (const match of matches) {
    const draw = match.cell.draw
    totals.set(draw, (totals.get(draw) ?? 0) + centsOf(match))
  }
  return totals
}

/**
 * Whether a schedule prints gross prices or net amounts, from the cells of its matched
 * lines. A cell that fits only one of them decides; `both` (nothing is deducted) and
 * cells that fit neither say nothing. With no evidence the schedule is taken as gross,
 * the usual case. `mixed` is true when some cells fit only the gross and others only
 * the net: one schedule should not do both.
 */
export function scheduleBasis(matches) {
  const gross = matches.filter((match) => match.basis === 'gross').length
  const net = matches.filter((match) => match.basis === 'net').length
  return { basis: net > gross ? 'net' : 'gross', mixed: gross > 0 && net > 0, gross, net }
}

/**
 * The values of the two rows for each schedule the Package uses.
 * `earlier` holds each earlier Package that counts, with its own plan against the
 * same schedules. Returns, per source: the table of draws (previously, request,
 * contract), the `fills` to write on the PDF, the lines already billed before
 * (`repeated`) and the draws that would bill more than the contract (`over`).
 */
export function summarizeSources(plan, earlier) {
  return plan.sources
    .filter((source) => source.template.mapping?.summaryRows)
    .map((source) => {
      const { template } = source
      const rows = template.mapping.summaryRows
      const inTemplate = (match) => match.template === template
      const requestMatches = plan.matches.filter(inTemplate)
      const previouslyMatches = earlier.flatMap(({ number, plan: earlierPlan }) => (
        earlierPlan.matches.filter(inTemplate).map((match) => ({ ...match, number }))
      ))
      // What the schedule prints decides how the contract is read: the earlier Packages
      // count as evidence when this one has none.
      const detected = scheduleBasis(requestMatches)
      const { basis, mixed } = detected.gross + detected.net > 0
        ? detected
        : scheduleBasis(previouslyMatches)

      // The rows of the form hold what is requested: the net, after Retention and OCIP /
      // WRAP.
      const request = sumByDraw(requestMatches, requestedNetCents)
      const previously = sumByDraw(previouslyMatches, requestedNetCents)
      const requestGross = sumByDraw(requestMatches)
      const previouslyGross = sumByDraw(previouslyMatches)
      // "More than the schedule holds" compares like with like: the net when the
      // schedule prints the net, the gross when it prints the gross price.
      const requestCompared = basis === 'net' ? request : requestGross
      const previouslyCompared = basis === 'net' ? previously : previouslyGross

      const contract = new Map()
      for (const cell of template.mapping.cells) {
        contract.set(cell.draw, (contract.get(cell.draw) ?? 0) + toCents(cell.amount))
      }

      const draws = [...new Set([...request.keys(), ...previously.keys()])]
        .sort((left, right) => left - right)
        .map((draw) => {
          const beforeCompared = previouslyCompared.get(draw) ?? 0
          const nowCompared = requestCompared.get(draw) ?? 0
          const total = contract.get(draw) ?? 0
          return {
            draw,
            // What the two rows of the form say: net.
            previously: (previously.get(draw) ?? 0) / 100,
            request: (request.get(draw) ?? 0) / 100,
            // The same, before the deductions.
            previouslyGross: (previouslyGross.get(draw) ?? 0) / 100,
            requestGross: (requestGross.get(draw) ?? 0) / 100,
            // What is compared with the contract, on the schedule's own basis.
            previouslyCompared: beforeCompared / 100,
            requestCompared: nowCompared / 100,
            contract: total / 100,
            // Billing more of a draw than the schedule holds.
            over: beforeCompared + nowCompared > total,
          }
        })

      const fills = []
      for (const [key, values] of [
        ['previouslyInvoiced', previously],
        ['thisRequest', request],
      ]) {
        for (const target of rows[key] ?? []) {
          const cents = values.get(target.draw) ?? 0
          // A draw nothing was billed in stays blank instead of printing 0.00.
          if (cents <= 0) continue
          fills.push({
            row: key,
            draw: target.draw,
            page: target.page,
            rect: target.rect,
            text: formatAmount(cents / 100),
          })
        }
      }

      const billedBefore = new Map(previouslyMatches.map((match) => [match.cell, match.number]))
      const repeated = plan.matches
        .filter(inTemplate)
        .filter((match) => billedBefore.has(match.cell))
        .map((match) => ({ line: match.line, number: billedBefore.get(match.cell) }))

      // Every box of both rows, filled or not: what is typed in any of them is old.
      const fillBoxes = [...(rows.previouslyInvoiced ?? []), ...(rows.thisRequest ?? [])]
        .map(({ page, rect }) => ({ page, rect }))

      return {
        template,
        draws,
        fills,
        fillBoxes,
        repeated,
        over: draws.filter((row) => row.over),
        // What the schedule prints, to tell the reviewer: gross prices or net amounts.
        basis,
        mixed,
      }
    })
}

/** What the review says about the amounts a schedule prints. */
export function describeScheduleBasis(item) {
  if (item.mixed) {
    return {
      color: 'warning',
      label: 'Gross and net mixed',
      detail: 'Some amounts of this schedule match the Package before the OCIP / WRAP deduction and others after it. Check it before sending.',
    }
  }
  return item.basis === 'net'
    ? {
      color: 'info',
      label: 'Schedule prints net amounts',
      detail: 'Its amounts are already after OCIP / WRAP and Retention, so they are used as printed.',
    }
    : {
      color: 'default',
      label: 'Schedule prints gross prices',
      detail: 'The form is filled with the net: the gross price less the Package\'s OCIP / WRAP and Retention.',
    }
}

export function describeRepeated(item) {
  return `${item.line.label} · draw ${item.line.draw}, already in ${item.number}`
}

export function describeOver(row) {
  // On the schedule's own basis: its gross prices, or its net amounts.
  const before = row.previouslyCompared ?? row.previouslyGross ?? row.previously
  const now = row.requestCompared ?? row.requestGross ?? row.request
  return `Draw ${row.draw}: ${formatMoney(before)} before + ${formatMoney(now)} now is more than the ${formatMoney(row.contract)} of the schedule`
}

/** What the dialog says about a plan: how much will be highlighted and what needs a look. */
export function describeSchedulePlan(plan, lineCount) {
  const utility = plan.utility ?? []
  const utilityOptions = plan.utilityOptions ?? []
  const warnings = plan.differing.length + plan.unmatched.length
    + (plan.utilityUnmatched?.length ?? 0) + (plan.utilityOptionsUnmatched?.length ?? 0)
  return {
    highlighted: plan.matches.length,
    lineCount,
    // Utility amounts highlighted, all Phases together.
    utilityHighlighted: new Set([...utility, ...utilityOptions].flatMap((match) => match.cells)).size,
    sourceCount: plan.sources.length,
    warnings,
    // Nothing to highlight: the Package is not in any of the schedules.
    canGenerate: plan.matches.length > 0 || utility.length > 0 || utilityOptions.length > 0,
  }
}

/** What the review says about the Utility of one Phase the Package bills. */
export function describeUtilityMatch(match) {
  const count = match.cells.length
  const lots = `${count} Utility ${count === 1 ? 'amount' : 'amounts'}`
  const phase = match.line.phase ? `Phase ${match.line.phase}` : match.line.label
  return match.whole
    ? `${phase}: this Package bills the whole Utility, ${formatMoney(match.line.billed)}; its ${lots} are highlighted.`
    : `${phase}: this Package bills ${formatMoney(match.line.billed)}${
      match.line.events.length > 0 ? ` (${match.line.events.join(', ')})` : ''
    } of the ${formatMoney(match.printed)} the schedule prints; its ${lots} are highlighted.`
}

/** What the review says about the Utility billed as Options, one line per Phase. */
export function describeUtilityOptions(matches = []) {
  const phases = new Map()
  for (const { line } of matches) {
    const entry = phases.get(line.phase) ?? { phase: line.phase, count: 0, cents: 0 }
    entry.count += 1
    entry.cents += toCents(line.billed)
    phases.set(line.phase, entry)
  }
  return [...phases.values()].map(({ phase, count, cents }) => (
    `${phase ? `Phase ${phase}: ` : ''}the Utility Options of ${count} ${count === 1 ? 'Lot' : 'Lots'}, ${
      formatMoney(cents / 100)}, are highlighted.`
  ))
}

export function describeUnmatchedUtilityOption(line) {
  const what = `${line.phase ? `Phase ${line.phase} · ` : ''}Lot ${line.lot} · ${line.names.join(', ')}`
  return line.printed === null
    ? `${what}: ${formatMoney(line.billed)}, no Utility for this Lot in the schedule`
    : `${what}: Package ${formatMoney(line.billed)}, schedule ${formatMoney(line.printed)}`
}

export function describeUnmatchedUtility(line) {
  return `${line.phase ? `Phase ${line.phase} · ` : ''}${line.label} · Utility ${formatMoney(line.billed)}`
}

export function describeDifference(match) {
  return `${match.line.label} · draw ${match.line.draw}: Package ${formatMoney(match.line.packageAmount)}, schedule ${formatMoney(match.cell.amount)}`
}

export function describeUnmatchedLine(line) {
  return `${line.phase ? `${line.phase} · ` : ''}${line.label} · draw ${line.draw}`
}

export function buildPackageScheduleStoragePath(packageId, uniqueId) {
  return `${Number(packageId)}/payment_schedule/${uniqueId}.pdf`
}

/** Name of the generated file, e.g. "Payment Schedule - Job 1318 - DP-46.pdf". */
export function buildPackageScheduleFileName({ jobCode, packageNumber }) {
  const parts = [
    'Payment Schedule',
    jobCode ? `Job ${cleanNamePart(jobCode)}` : '',
    cleanNamePart(packageNumber),
  ].filter(Boolean)

  // 255 is the database limit for a file name, including ".pdf".
  return `${parts.join(' - ').slice(0, 250)}.pdf`
}
