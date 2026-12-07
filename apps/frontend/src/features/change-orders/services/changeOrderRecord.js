// Extras / Change Orders between the screen and the database: what is sent to create one, what is
// checked before sending it, and how the rows that come back are read. The database checks everything
// again (these limits are its limits); the checks here are so the person is told what to fix, on the
// screen, before anything is sent.

import { CHANGE_ORDER_APPROVER_ROLES, CHANGE_ORDER_ROLES, canWork } from '../../auth/authorization/roleAccess.js'
import { OWN_EVENT, allChangeOrderStatuses, emptyChangeOrder, maxPlaceLength } from '../data/changeOrders.js'
import { listCoverageLots, restoreCoverage } from '../utils/coverage.js'
import { parseAmount } from '../utils/pricing.js'

export const CHANGE_ORDER_REQUESTED_BY_MAX = 100
export const CHANGE_ORDER_INTERNAL_NUMBER_MAX = 60
export const CHANGE_ORDER_PO_CO_NUMBER_MAX = 60
export const CHANGE_ORDER_SCOPE_MAX = 1000
export const CHANGE_ORDER_CANCEL_REASON_MAX = 500
export const CHANGE_ORDER_MAX_LINES = 5000
const MAX_AMOUNT = 999999999999.99

/**
 * Project Management, Scheduling, Extra / Change Orders and Admin create Extras / COs; everyone else who may open
 * the page only reads. `role` is one role or all of someone's roles.
 */
export function canEditChangeOrders(role) {
  return canWork(role, CHANGE_ORDER_ROLES)
}

/** Only Admin and Extra / Change Orders create an Extra / CO already approved (and later approve one). */
export function canApproveChangeOrders(role) {
  return canWork(role, CHANGE_ORDER_APPROVER_ROLES)
}

/**
 * What the person can do with an Extra / CO in `status`: edit it (only while it is a Draft or Pending)
 * and move it to another status. Each move says where it goes (`to`), what the button says (`label`),
 * whether the person must confirm it (`confirm`) and whether a reason is needed (`needsReason`).
 * The database allows the same: Project Management, Scheduling, Extra / Change Orders and Admin move it between
 * Draft, Pending and Cancelled; only Admin and Extra / Change Orders approve, move an approved one back to Draft
 * (`reopen`, with a reason, after reading what that changes) or cancel an approved one. `role` is one role or all of
 * someone's roles. A Draft or a cancelled one can be deleted (`canDelete`):
 * keeping a cancelled one as history is the person's choice; anything else is cancelled first.
 */
export function changeOrderActions(status, role) {
  const mayWrite = canEditChangeOrders(role)
  const isAdmin = canApproveChangeOrders(role)
  const open = status === 'DRAFT' || status === 'PENDING'
  const moves = []

  if (mayWrite) {
    if (status === 'DRAFT') moves.push({ to: 'PENDING', label: 'Submit for Approval' })
    if (status === 'PENDING') moves.push({ to: 'DRAFT', label: 'Back to Draft' })
    if (isAdmin && open) moves.push({ to: 'APPROVED', label: 'Approve', confirm: true })
    if (isAdmin && status === 'APPROVED') {
      moves.push({ to: 'DRAFT', label: 'Back to Draft', confirm: true, needsReason: true, reopen: true })
    }
    if (open || (status === 'APPROVED' && isAdmin)) {
      moves.push({ to: 'CANCELLED', label: 'Cancel Extra / CO', confirm: true, needsReason: true })
    }
  }

  return { canEdit: mayWrite && open, canDelete: mayWrite && (status === 'DRAFT' || status === 'CANCELLED'), moves }
}

/** What is said once a move is done ("CO-0007 approved"); `to` is a status, or 'DELETE'. */
export function changeOrderMoveNotice(number, to) {
  switch (to) {
    case 'PENDING': return `${number} sent for approval`
    case 'DRAFT': return `${number} is a Draft again`
    case 'APPROVED': return `${number} approved`
    case 'CANCELLED': return `${number} cancelled`
    case 'DELETE': return `${number} deleted`
    default: return `${number} updated`
  }
}

/** Why the reason for cancelling cannot be sent, or '' when it can. */
export function cancelReasonProblem(reason) {
  return moveReasonProblem(reason, 'CANCELLED')
}

/** Why the reason of a move (`to`: 'CANCELLED', or 'DRAFT' for an approved one) cannot be sent, or ''. */
export function moveReasonProblem(reason, to) {
  const text = String(reason ?? '').trim()
  if (!text) return to === 'DRAFT' ? 'Write why it goes back to Draft.' : 'Write the reason for cancelling.'
  if (text.length > CHANGE_ORDER_CANCEL_REASON_MAX) {
    return `The reason can have up to ${CHANGE_ORDER_CANCEL_REASON_MAX} characters.`
  }
  return ''
}

// What is sent --------------------------------------------------------------------------------------

/** How the Lots were chosen on the screen, so a draft can be opened as it was left. */
export function toCoverage(values) {
  return {
    mode: values.coverageMode,
    lotIds: [...values.lotIds],
    recordIds: [...values.recordIds],
    planIds: [...values.planIds],
    // Lots of the Plans chosen that it does not charge, now or later (the database skips them).
    excludedLotIds: values.coverageMode === 'plans' ? [...(values.planExcludedLotIds ?? [])] : [],
  }
}

/**
 * The lines in the order they are shown: the Lot lines, then the lines without a Lot. A Lot line
 * carries the id of its Lot and the Calendar event it is charged with (`links`, `{ [lotId]: 'DM' }`;
 * none when it needs an event of its own); a line without a Lot says where in words and, when it goes with
 * EXT, DM or HW (`placeLinks`, `{ [place.id]: { event } }`), that event. It names no Phase of the Job (the line is
 * not on the Calendar), but it keeps what the builder's PO prints of the Lot it names: its Phase (`phase_code`), its
 * Building and its Plan, a Plan of the Job (`plan_id`) or, when the Job has none like it, the code as printed.
 */
export function toLinesPayload({ lines, places, links = {}, placeLinks = {} }) {
  return [
    ...lines.map((line) => ({
      lot_id: Number(line.lotId),
      scope_of_work: line.scope.trim(),
      amount: line.amount,
      billing_event: links[line.lotId] ?? null,
    })),
    ...places.map((place) => {
      const link = placeLinks[place.id]
      const phase = String(place.phase ?? '').trim()
      const building = String(place.building ?? '').trim()
      const planId = String(place.planId ?? '').trim()
      const plan = String(place.plan ?? '').trim()
      return {
        location: place.location.trim(),
        scope_of_work: place.scope.trim(),
        amount: place.amount,
        // A Past Lot goes with no event: the work is done and Draw & Invoice suggests invoicing it.
        ...(place.pastLot ? { past_lot: true } : link ? { billing_event: link.event } : {}),
        ...(phase ? { phase_code: phase } : {}),
        ...(building ? { building } : {}),
        ...(planId ? { plan_id: Number(planId) } : plan ? { plan_code: plan } : {}),
      }
    }),
  ]
}

/**
 * The Scope, Amount and Calendar event of each Plan chosen, when the Extra / CO covers Specific Plan Types;
 * null otherwise (the database only takes them with that coverage, and needs one for each Plan chosen).
 * The event is the Plan's own or the one for every Lot; null when it is "Own CO event".
 */
export function toPlanRulesPayload(values) {
  if (values.coverageMode !== 'plans') return null
  return [...values.planIds].map((planId) => {
    const rule = values.planRules?.[planId] ?? {}
    const event = rule.event ?? values.chargeEvent
    return {
      plan_id: Number(planId),
      scope_of_work: String(rule.scope ?? '').trim(),
      amount: parseAmount(rule.amount ?? ''),
      billing_event: ['EXT', 'DM', 'HW'].includes(event) ? event : null,
    }
  })
}

/**
 * The PO / CO # as it is kept: every kind of space (the non-breaking one that comes with a paste from a
 * portal, a tab, a line break) becomes one plain space and the ends are trimmed. Nothing else changes: the
 * leading zeros, the "CO#" and the dashes and slashes are part of the number. The database cleans it the same way.
 */
export function cleanPoCoNumber(value) {
  return String(value ?? '').replace(/\s+/gu, ' ').trim()
}

/**
 * The arguments of `create_change_order` for what is filled in. `status` is the one it is saved with.
 * The title is not asked any more, but it is still an argument of the function: it goes empty.
 * `placeLinks` (optional) are the ties of the lines without a Lot, see `toLinesPayload`.
 */
export function toCreateChangeOrderRpc(values, { lines, places, links, placeLinks, status }) {
  return {
    p_job_id: Number(values.jobId),
    p_title: null,
    p_requested_by: values.requestedBy.trim(),
    p_lines: toLinesPayload({ lines, places, links, placeLinks }),
    p_internal_number: values.internalNumber.trim() || null,
    p_request_date: values.requestDate || null,
    p_needed_by_date: values.neededByDate || null,
    p_coverage: toCoverage(values),
    p_status: status,
    p_po_co_number: cleanPoCoNumber(values.poCoNumber) || null,
    p_plan_rules: toPlanRulesPayload(values),
  }
}

/** The arguments of `update_change_order`: the whole form again; the status is moved apart. */
export function toUpdateChangeOrderRpc(changeOrderId, values, { lines, places, links, placeLinks }) {
  return {
    p_change_order_id: Number(changeOrderId),
    p_job_id: Number(values.jobId),
    p_title: null,
    p_requested_by: values.requestedBy.trim(),
    p_lines: toLinesPayload({ lines, places, links, placeLinks }),
    p_internal_number: values.internalNumber.trim() || null,
    p_request_date: values.requestDate || null,
    p_needed_by_date: values.neededByDate || null,
    p_coverage: toCoverage(values),
    p_po_co_number: cleanPoCoNumber(values.poCoNumber) || null,
    p_plan_rules: toPlanRulesPayload(values),
  }
}

/**
 * Whether the person can write or change the PO / CO # of an Extra / CO in `status` from its page: the roles
 * that edit Extras / COs, on any that is not cancelled. Unlike the form, this also works once it is approved
 * (the builder's PO often arrives later); the database allows the same.
 */
export function canSetPoCoNumber(status, role) {
  return canEditChangeOrders(role) && status !== 'CANCELLED'
}

/** Why the PO / CO # cannot be saved, or '' when it can. */
export function poCoNumberProblem(value) {
  return cleanPoCoNumber(value).length > CHANGE_ORDER_PO_CO_NUMBER_MAX
    ? `The PO / CO # can have up to ${CHANGE_ORDER_PO_CO_NUMBER_MAX} characters.`
    : ''
}

/** The arguments of `set_change_order_po_co_number`; writing nothing clears the number. */
export function toSetPoCoNumberRpc(changeOrderId, value) {
  return {
    p_change_order_id: Number(changeOrderId),
    p_po_co_number: cleanPoCoNumber(value) || null,
  }
}

/** What is said once the PO / CO # was saved. */
export function poCoNumberNotice(value) {
  const clean = cleanPoCoNumber(value)
  return clean ? `PO / CO # saved: ${clean}` : 'PO / CO # removed'
}

/** The arguments of `set_change_order_status`; `note` is the reason when cancelling. */
export function toSetStatusRpc(changeOrderId, status, note = '') {
  return {
    p_change_order_id: Number(changeOrderId),
    p_status: status,
    p_note: String(note ?? '').trim() || null,
  }
}

/**
 * The form as the person sees it: until they touch the Internal # box it shows the number the Extra /
 * CO is about to get. What is saved is still `values`, where the untouched box is blank and the
 * database fills it with the real number (the one shown may have been taken by someone else).
 */
export function withSuggestedNumber(values, suggestedNumber, edited) {
  return edited ? values : { ...values, internalNumber: suggestedNumber }
}

// Opening a saved Extra / CO to edit it ---------------------------------------------------------------

/** The value that most lines share (the first one on a tie), or '' when there are none. */
function mostCommon(values) {
  const counts = new Map()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)

  let best = ''
  let bestCount = 0
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value
      bestCount = count
    }
  }
  return best
}

// Always cents ("185.50"), as it is shown on the detail page.
const amountText = (amount) => Number(amount).toFixed(2)

/**
 * The form values to edit a saved Extra / CO (`order` from `toChangeOrderDetail`, `job` the Job it is
 * for, from the Jobs of the app). The Scope of Work and Amount most Lots share become the defaults and
 * the Lots that differ keep their own, as if it had been typed that way; the lines without a Lot come
 * back as they are. With Specific Plan Types each Plan gets the Scope and Amount saved for it (or, when
 * none was saved, the ones most of its Lots share) and a Lot keeps its own only where it differs from
 * its Plan's. A line without a Lot keeps the event it goes with (`event`).
 */
export function toChangeOrderFormValues(order, { job = null } = {}) {
  const lotLines = order.lines.filter((line) => !line.isPlace)
  const placeLines = order.lines.filter((line) => line.isPlace)
  const defaultScope = mostCommon(lotLines.map((line) => line.scope))
  const defaultAmount = mostCommon(lotLines.map((line) => amountText(line.amount)))

  const coverage = restoreCoverage(job, order.coverage, lotLines.map((line) => line.lotId))
  const byPlan = coverage.mode === 'plans'

  // The Plan of each Lot, as the Job has it now (the Plans chosen reach the Lots by their Plan today).
  const planOfLot = new Map(listCoverageLots(job).map((row) => [row.lotId, row.planId]))
  const planRules = {}
  if (byPlan) {
    for (const planId of coverage.planIds) {
      const saved = (order.planRules ?? []).find((rule) => String(rule.planId) === String(planId))
      const ofPlan = lotLines.filter((line) => planOfLot.get(String(line.lotId)) === String(planId))
      planRules[String(planId)] = saved
        ? { scope: saved.scope, amount: amountText(saved.amount), event: saved.event ?? OWN_EVENT }
        : {
          scope: mostCommon(ofPlan.map((line) => line.scope)),
          amount: mostCommon(ofPlan.map((line) => amountText(line.amount))),
        }
    }
  }

  const lineOverrides = {}
  for (const line of lotLines) {
    const base = byPlan
      ? planRules[planOfLot.get(String(line.lotId))] ?? { scope: '', amount: '' }
      : { scope: defaultScope, amount: defaultAmount }
    const own = {}
    if (line.scope !== base.scope) own.scope = line.scope
    if (amountText(line.amount) !== base.amount) own.amount = amountText(line.amount)
    if (Object.keys(own).length > 0) lineOverrides[String(line.lotId)] = own
  }

  // The Calendar event the Lots were charged with: the one most of them share, and each saved tie.
  const savedLinks = {}
  for (const line of lotLines) {
    if (line.billingEvent) {
      savedLinks[String(line.lotId)] = { event: line.billingEvent, date: line.billingEventDate }
    }
  }
  const chargeEvent = mostCommon(lotLines.map((line) => line.billingEvent).filter(Boolean)) || OWN_EVENT
  // A Lot tied to another event than the one it follows keeps it as its own. A Lot saved without a tie
  // follows what it did: its event may simply have been too close, which the Calendar will show again.
  const eventByLot = {}
  for (const line of lotLines) {
    if (!line.billingEvent) continue
    const followed = byPlan
      ? planRules[planOfLot.get(String(line.lotId))]?.event ?? chargeEvent
      : chargeEvent
    if (line.billingEvent !== followed) eventByLot[String(line.lotId)] = line.billingEvent
  }

  return {
    ...emptyChangeOrder,
    internalNumber: order.internalNumber,
    poCoNumber: order.poCoNumber ?? '',
    builderId: order.builderId,
    community: order.community,
    requestedBy: order.requestedBy,
    requestDate: order.requestDate,
    neededByDate: order.neededByDate,
    status: order.status,
    jobId: order.jobId,
    defaultScope,
    defaultAmount,
    lineOverrides,
    planRules,
    // A line without a Lot that goes with EXT, DM or HW comes back with it; one with no event carries nothing
    // (that is "Own CO event"). An older line saved with a Phase / Building is saved again without it.
    placeLines: placeLines.map((line, index) => ({
      id: index + 1,
      location: line.location,
      scope: line.scope,
      amount: amountText(line.amount),
      ...(line.billingEvent ? { event: line.billingEvent } : {}),
      ...(line.pastLot ? { pastLot: true } : {}),
      // What the builder's PO said of the Lot the line names.
      ...(line.phase ? { phase: line.phase } : {}),
      ...(line.building ? { building: line.building } : {}),
      ...(line.planId ? { planId: String(line.planId) } : {}),
      ...(line.plan ? { plan: line.plan } : {}),
    })),
    coverageMode: coverage.mode,
    lotIds: coverage.lotIds,
    recordIds: coverage.recordIds,
    planIds: coverage.planIds,
    planExcludedLotIds: coverage.excludedLotIds ?? new Set(),
    chargeEvent,
    eventByLot,
    savedLinks,
  }
}

// What is checked before sending it ----------------------------------------------------------------

/**
 * What stops the Extra / CO from being saved, as `{ field, message }` in the order the person fills it
 * in; empty when it can be saved. `field` says which field of the first cards to mark ('builderId',
 * 'jobId' (the Job / Community), 'requestedBy', 'internalNumber', 'poCoNumber', 'neededByDate'), or is 'lines'.
 * `lines` and `places` are the Lot lines and the lines without a Lot, as the screen builds them.
 */
export function changeOrderProblems(values, { lines = [], places = [] } = {}) {
  const problems = []
  const add = (field, message) => problems.push({ field, message })
  const requestedBy = values.requestedBy.trim()

  // The Builder comes with the Job: only a Job is asked for.
  if (!values.jobId) add('jobId', 'Select the Job.')
  else if (!values.builderId) add('builderId', 'The Job has no Builder. Choose another Job.')
  if (!requestedBy) add('requestedBy', 'Write who requested it.')
  else if (requestedBy.length > CHANGE_ORDER_REQUESTED_BY_MAX) {
    add('requestedBy', `Who requested it can have up to ${CHANGE_ORDER_REQUESTED_BY_MAX} characters.`)
  }
  if (values.internalNumber.trim().length > CHANGE_ORDER_INTERNAL_NUMBER_MAX) {
    add('internalNumber', `The internal number can have up to ${CHANGE_ORDER_INTERNAL_NUMBER_MAX} characters.`)
  }
  if (cleanPoCoNumber(values.poCoNumber).length > CHANGE_ORDER_PO_CO_NUMBER_MAX) {
    add('poCoNumber', `The PO / CO # can have up to ${CHANGE_ORDER_PO_CO_NUMBER_MAX} characters.`)
  }
  if (values.requestDate && values.neededByDate && values.neededByDate < values.requestDate) {
    add('neededByDate', 'The needed-by date cannot be before the request date.')
  }

  const count = lines.length + places.length
  if (count === 0) {
    add('lines', 'Add at least one line: choose the lots it covers or add a line without a lot.')
  } else if (count > CHANGE_ORDER_MAX_LINES) {
    add('lines', `An Extra / CO can have up to ${CHANGE_ORDER_MAX_LINES} lines.`)
  }

  // One message per kind of line, with what each of its lines lacks: "Lots: 2 without an Amount, ...".
  const lineProblems = (label, group, extra = []) => {
    const parts = [
      ...extra,
      [(line) => !line.scope.trim(), 'without a Scope of Work'],
      [(line) => line.scope.trim().length > CHANGE_ORDER_SCOPE_MAX,
        `with a Scope of Work over ${CHANGE_ORDER_SCOPE_MAX} characters`],
      [(line) => line.amount === null, 'without an Amount'],
      [(line) => line.amount === 0, 'with an Amount of zero'],
      [(line) => line.amount !== null && Math.abs(line.amount) > MAX_AMOUNT,
        'with an Amount that is too large'],
    ].map(([test, text]) => [group.filter(test).length, text])
      .filter(([found]) => found > 0)
      .map(([found, text]) => `${found} ${text}`)

    if (parts.length > 0) add('lines', `${label}: ${parts.join(', ')}.`)
  }
  lineProblems('Lots', lines)

  // With Specific Plan Types, every Plan chosen needs its Scope and Amount: they also charge the Lots of
  // that Plan that come later.
  if (values.coverageMode === 'plans') {
    const rules = [...values.planIds].map((planId) => {
      const rule = values.planRules?.[planId] ?? {}
      return { scope: String(rule.scope ?? ''), amount: parseAmount(rule.amount ?? '') }
    })
    lineProblems('Scope and Amount by Plan', rules)
  }

  lineProblems('Lines without a lot', places, [
    [(place) => !place.location.trim(), 'without a place'],
    [(place) => place.location.trim().length > maxPlaceLength,
      `with a place over ${maxPlaceLength} characters`],
  ])

  return problems
}

/** The first message of each field, `{ requestedBy: 'Write who requested it.', ... }`, to mark the fields. */
export function problemsByField(problems) {
  const byField = {}
  for (const { field, message } of problems) byField[field] ??= message
  return byField
}

/** What the person is told when the database refuses the Extra / CO or cannot be reached. */
export function changeOrderErrorMessage(error, fallback = 'The Extra / Change Order could not be saved.') {
  if (error?.code === '42501') {
    // The one refusal worth explaining: who approves.
    if (/^Only an Admin/.test(error.message ?? '')) return error.message
    return 'You do not have permission to create or change Extras / Change Orders.'
  }
  // The database words its own refusals for the person ("Select an active Job", "Every line needs ...").
  if (['23514', '23503', '23505'].includes(error?.code) && error.message) return error.message
  return error?.message || fallback
}

// What is read ---------------------------------------------------------------------------------------

const number = (value) => (value === null || value === undefined ? 0 : Number(value))

/** A row of the list (`change_order_overview`). */
export function toChangeOrderSummary(row) {
  return {
    id: row.id,
    number: row.change_order_number,
    internalNumber: row.internal_number ?? '',
    poCoNumber: row.po_co_number ?? '',
    status: row.status,
    builderId: row.builder_id,
    builderName: row.builder_name ?? '',
    jobId: row.job_id,
    jobCode: row.job_code ?? '',
    community: row.community ?? '',
    requestedBy: row.requested_by ?? '',
    requestDate: row.request_date ?? '',
    neededByDate: row.needed_by_date ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lineCount: number(row.line_count),
    totalAmount: number(row.total_amount),
    // A Change Order made from a Package: the "Specific Plan Types" one it charges for, and the Package.
    sourceChangeOrderId: row.source_change_order_id ?? null,
    sourceNumber: row.source_change_order_number ?? '',
    sourcePackageId: row.source_package_id ?? null,
    sourcePackageNumber: row.source_package_number ?? '',
    fromPackage: row.source_package_id !== null && row.source_package_id !== undefined,
    // The Package that invoices it, while that Package stands (not voided).
    invoicePackageId: row.invoice_package_id ?? null,
    invoicePackageNumber: row.invoice_package_number ?? '',
    invoiceWorkflowStatus: row.invoice_workflow_status ?? '',
  }
}

/** The Scope and Amount of one Plan of a "Specific Plan Types" Extra / CO. */
export function toChangeOrderPlanRule(row) {
  return {
    planId: row.plan_id,
    plan: row.plan?.code ?? '',
    planName: row.plan?.name ?? '',
    scope: row.scope_of_work,
    amount: number(row.amount),
    // The Calendar event the Lots of the Plan are charged with; null = an event of their own.
    event: row.billing_event ?? null,
  }
}

/** What the header of the overview does not carry: when it was approved or cancelled, and why. */
export function toChangeOrderDates(row) {
  return {
    createdAt: row.created_at,
    approvedAt: row.approved_at ?? null,
    cancelledAt: row.cancelled_at ?? null,
    cancelReason: row.cancel_reason ?? '',
    coverage: row.coverage ?? null,
  }
}

/**
 * A line of the Extra / CO. A line without a Lot has a `location` and no Lot; its Phase, Building and Plan, when it
 * has them, are what the builder's PO printed of the Lot it names (`planId` is the Plan of the Job it is).
 */
export function toChangeOrderLine(row) {
  return {
    id: row.id,
    lineNumber: row.line_number,
    lotId: row.lot_id ?? null,
    isPlace: row.lot_id === null || row.lot_id === undefined,
    phase: row.phase_code ?? '',
    building: row.building ?? '',
    lot: row.lot_number ?? '',
    plan: row.plan_code ?? '',
    planName: row.plan_name ?? '',
    planId: row.plan_id ?? null,
    // A Lot line linked by itself once the Sequence Sheet had the Lot it named ("Lot 45"): what it said and when.
    linkedFrom: row.linked_from_location ?? '',
    linkedAt: row.linked_at ?? null,
    location: row.location ?? '',
    // A line without a Lot for a Lot built in the past: no Package bills it, the invoice of the Extra / CO does.
    pastLot: Boolean(row.past_lot),
    scope: row.scope_of_work,
    amount: number(row.amount),
    poNumber: row.po_number ?? '',
    // The Calendar event (EXT, DM or HW) it is charged with and the date that event had when it was
    // saved; none when the line needs an event of its own.
    billingEvent: row.billing_event ?? null,
    billingEventDate: row.billing_event_date ?? '',
    // Only on a line without a Lot charged with an event: the Phase / Building whose event it is (null once
    // that Phase was deleted), with its code and Building to show it.
    billingPhaseId: row.billing_phase_id ?? null,
    billingPhase: row.billing_phase?.code ?? '',
    billingBuilding: row.billing_phase?.building ?? '',
  }
}

// The statuses whose Past Lots Draw & Invoice lists: an approved one is ready to invoice, a Draft or Pending one waits.
const PAST_LOT_STATUSES = ['APPROVED', 'PENDING', 'DRAFT']

/**
 * What Draw & Invoice lists under "Extra / Change Orders (Past Lots)": each Draft, Pending or Approved Extra / CO not
 * invoiced yet with lines marked as Past Lots, the approved ones (ready to invoice, `ready`) first, then by number.
 * `orders` as `toChangeOrderSummary` reads them; `lineRows` are rows of `change_order_lines` with `past_lot` true.
 */
export function buildPastLotSuggestions(orders = [], lineRows = []) {
  const linesOf = new Map()
  for (const row of [...lineRows].sort((left, right) => left.line_number - right.line_number)) {
    const key = String(row.change_order_id)
    if (!linesOf.has(key)) linesOf.set(key, [])
    linesOf.get(key).push({
      id: row.id,
      lineNumber: Number(row.line_number ?? 0),
      location: row.location ?? '',
      phase: row.phase_code ?? '',
      building: row.building ?? '',
      plan: row.plan_code ?? '',
      scope: row.scope_of_work ?? '',
      amount: number(row.amount),
    })
  }

  return orders
    .filter((order) => PAST_LOT_STATUSES.includes(order.status) && !order.invoicePackageId && linesOf.has(String(order.id)))
    .map((order) => {
      const lines = linesOf.get(String(order.id))
      const cents = lines.reduce((sum, line) => sum + Math.round(line.amount * 100), 0)
      return {
        ...order,
        ready: order.status === 'APPROVED',
        pastLotCount: lines.length,
        pastLotAmount: cents / 100,
        lines,
      }
    })
    .sort((left, right) => PAST_LOT_STATUSES.indexOf(left.status) - PAST_LOT_STATUSES.indexOf(right.status)
      || String(left.number).localeCompare(String(right.number), 'en', { numeric: true }))
}

/** One step of the history of the status. */
export function toChangeOrderHistoryEntry(row) {
  return {
    id: row.id,
    from: row.previous_status ?? null,
    to: row.new_status,
    note: row.note ?? '',
    changedAt: row.changed_at,
  }
}

/**
 * The header, its dates, its lines and its history as one Extra / CO, lines in the order saved. A
 * "Specific Plan Types" one also has its Scope and Amount by Plan (`planRules`, by Plan code) and the
 * Extras / COs made from Packages for the Lots of those Plans billed later (`packageOrders`, oldest first).
 */
export function toChangeOrderDetail({ summary, dates, lines, history, planRules = [], packageOrders = [] }) {
  return {
    ...summary,
    ...dates,
    lines: [...lines].sort((left, right) => left.lineNumber - right.lineNumber),
    history: [...history].sort((left, right) => left.id - right.id),
    planRules: [...planRules].sort((left, right) => left.plan.localeCompare(right.plan, 'en', { numeric: true })),
    packageOrders: [...packageOrders].sort((left, right) => left.id - right.id),
  }
}

/** What the lines of an Extra / CO add up to (in cents, so the total is exact). */
export function summarizeDetailLines(lines) {
  const cents = lines.reduce((sum, line) => sum + Math.round(line.amount * 100), 0)
  const places = lines.filter((line) => line.isPlace).length

  return { lots: lines.length - places, places, total: cents / 100 }
}

const isWholeLot = (lot) => /^\d+$/.test(lot)

/**
 * Lot numbers as short text: "1–6, 9, 12.1". Three or more whole numbers in a row become a range; a
 * Lot with a decimal (12.1) always stands alone, in its place by value.
 */
export function formatLotRanges(lots) {
  const sorted = [...new Set(lots.map(String))]
    .sort((left, right) => (Number.parseFloat(left) - Number.parseFloat(right)) || left.localeCompare(right))
  const parts = []

  for (let index = 0; index < sorted.length;) {
    let end = index
    while (
      isWholeLot(sorted[end]) && isWholeLot(sorted[end + 1] ?? '')
      && Number(sorted[end + 1]) === Number(sorted[end]) + 1
    ) end += 1

    if (end - index >= 2) {
      parts.push(`${sorted[index]}–${sorted[end]}`)
      index = end + 1
    } else {
      parts.push(sorted[index])
      index += 1
    }
  }

  return parts.join(', ')
}

/**
 * The lines of an Extra / CO as the work they are: every Lot with the same Scope of Work and Amount
 * is one piece of `works` (with where it is, by Phase and Building, and its Plans), and each line
 * without a Lot stays on its own in `places`. Both keep the order of the lines.
 */
export function groupDetailLines(lines) {
  const byWork = new Map()
  const places = []

  for (const line of lines) {
    if (line.isPlace) {
      places.push({ id: line.id, location: line.location, scope: line.scope, amount: line.amount, ...(line.pastLot ? { pastLot: true } : {}) })
      continue
    }

    const key = JSON.stringify([line.scope.trim(), Math.round(line.amount * 100)])
    if (!byWork.has(key)) byWork.set(key, { key, scope: line.scope, amount: line.amount, lines: [] })
    byWork.get(key).lines.push(line)
  }

  const works = [...byWork.values()].map(({ lines: group, ...work }) => {
    const spots = new Map()
    const plans = new Map()

    for (const line of group) {
      const spot = `${line.phase}\u0000${line.building}`
      if (!spots.has(spot)) spots.set(spot, { phase: line.phase, building: line.building, lots: [] })
      spots.get(spot).lots.push(line.lot)
      if (line.plan) plans.set(line.plan, (plans.get(line.plan) ?? 0) + 1)
    }

    return {
      ...work,
      count: group.length,
      subtotal: Math.round(work.amount * 100 * group.length) / 100,
      locations: [...spots.values()].map((spot) => ({ ...spot, lots: formatLotRanges(spot.lots) })),
      plans: [...plans].map(([plan, count]) => ({ plan, count })),
    }
  })

  return { works, places }
}

/**
 * The lines of an Extra / CO in the three groups "Every line" shows, each in the order of the lines: the Lot lines
 * (`lots`), the lines without a Lot that name a Lot of the builder's PO not on the Sequence Sheet yet (`pending`,
 * "Lot 45") and the places that are not a Lot (`places`, the Sales Office).
 */
export function splitDetailLines(lines = []) {
  const lots = []
  const pending = []
  const places = []
  for (const line of lines) {
    if (!line.isPlace) lots.push(line)
    else if (namedLot(line.location)) pending.push(line)
    else places.push(line)
  }
  return { lots, pending, places }
}

/** Whether an Extra / CO covers Specific Plan Types: it was saved that way and has the Scope and Amount of its Plans. */
export function isPlanChangeOrder(order) {
  return (order?.planRules?.length ?? 0) > 0 && (order?.coverage?.mode ?? 'plans') === 'plans'
}

// The Lot a line without a Lot names ("Lot 045" -> "45"), or '' for a place such as the Sales Office.
const namedLot = (location) => {
  const text = String(location ?? '').trim()
  return /^lot\s*#?\s*[0-9]/iu.test(text) ? (text.replace(/^lot\s*#?\s*0*/iu, '') || '0') : ''
}

/**
 * The lines of a "Specific Plan Types" Extra / CO by the Plans chosen (`planRules`, in their order), to read it as
 * "these Plans, for this much". Each Plan has its Scope and Amount per Lot and the Lots of the CO with it: the ones
 * on the Sequence Sheet (`onSheet`) and the ones of the builder's PO that are not there yet, lines without a Lot
 * named "Lot 45" with that Plan (`notYet`). `count`, `subtotal` and `lots` (as short text) are about those Lots, and
 * `sameAmount` says every one is charged the Plan's Amount. A line of no chosen Plan (the Sales Office, a Lot of
 * another Plan) is left in `rest`, in the order of the lines.
 */
export function groupLinesByPlan(lines, planRules = []) {
  const plans = planRules.map((rule) => ({
    planId: String(rule.planId),
    plan: rule.plan,
    planName: rule.planName ?? '',
    scope: rule.scope,
    amount: rule.amount,
    lotNumbers: [],
    onSheet: 0,
    notYet: 0,
    cents: 0,
    sameAmount: true,
  }))
  const byId = new Map(plans.map((plan) => [plan.planId, plan]))
  const byCode = new Map(plans.map((plan) => [String(plan.plan).toUpperCase(), plan]))
  const rest = []

  for (const line of lines) {
    const plan = (line.planId !== null && line.planId !== undefined && byId.get(String(line.planId)))
      || (line.plan ? byCode.get(String(line.plan).toUpperCase()) : null)
    const lot = line.isPlace ? namedLot(line.location) : line.lot
    if (!plan || !lot) {
      rest.push(line)
      continue
    }
    plan.lotNumbers.push(lot)
    if (line.isPlace) plan.notYet += 1
    else plan.onSheet += 1
    plan.cents += Math.round(line.amount * 100)
    if (Math.round(line.amount * 100) !== Math.round(plan.amount * 100)) plan.sameAmount = false
  }

  return {
    plans: plans.map(({ lotNumbers, cents, ...plan }) => ({
      ...plan,
      count: lotNumbers.length,
      subtotal: cents / 100,
      lots: formatLotRanges(lotNumbers),
    })),
    rest,
  }
}

const CALENDAR_EVENT_ORDER = ['EXT', 'DM', 'HW']

/**
 * The lines of an Extra / CO by the Calendar event they are charged with. `ties` has one entry per event
 * (EXT, DM, HW in that order) with where and when it is (`spots`: Phase, Building, the date the event
 * had when it was saved, the Lots, as a range, and `places`, the lines without a Lot that go with the event:
 * of the Phase / Building of an older line, or with no Phase and no date, not on the Calendar yet). `own` is what has no event of the Calendar: the Lots, by Phase and Building,
 * and the lines without a Lot (`places`, how many; `placeNames`, where each is); each of those needs an
 * event of its own in the Extra / CO calendar.
 */
export function groupDetailEvents(lines) {
  const ties = new Map()
  const ownSpots = new Map()
  const placeNames = []

  for (const line of lines) {
    if (line.isPlace && !line.billingEvent) {
      placeNames.push(line.location)
      continue
    }

    // A line without a Lot stands where the Phase / Building of its event is.
    const phase = line.isPlace ? (line.billingPhase ?? '') : line.phase
    const building = line.isPlace ? (line.billingBuilding ?? '') : line.building
    const spot = `${phase}\u0000${building}`
    if (!line.billingEvent) {
      if (!ownSpots.has(spot)) ownSpots.set(spot, { phase, building, lots: [] })
      ownSpots.get(spot).lots.push(line.lot)
      continue
    }

    if (!ties.has(line.billingEvent)) ties.set(line.billingEvent, new Map())
    const spots = ties.get(line.billingEvent)
    const key = `${spot}\u0000${line.billingEventDate}`
    if (!spots.has(key)) {
      spots.set(key, { phase, building, date: line.billingEventDate, lots: [], places: [] })
    }
    if (line.isPlace) spots.get(key).places.push(line.location)
    else spots.get(key).lots.push(line.lot)
  }

  const finish = (spot) => ({ ...spot, lots: formatLotRanges(spot.lots) })

  return {
    ties: CALENDAR_EVENT_ORDER
      .filter((event) => ties.has(event))
      .map((event) => ({
        event,
        spots: [...ties.get(event).values()].map(finish)
          .sort((left, right) => left.date.localeCompare(right.date)),
      })),
    own: { spots: [...ownSpots.values()].map(finish), places: placeNames.length, placeNames },
  }
}

// The list ---------------------------------------------------------------------------------------------

/**
 * The day (as "2026-11-02") an Extra / CO is listed under: the day it was requested, or the day it was
 * created when no request date was written. Empty when neither is a date.
 */
export function changeOrderListDate(order) {
  if (order.requestDate) return order.requestDate
  // new Date(null) is 1970, not an invalid date: an empty value is no date at all.
  if (!order.createdAt) return ''

  const created = new Date(order.createdAt)
  return Number.isNaN(created.getTime()) ? '' : created.toLocaleDateString('en-CA')
}

/** The Extras / COs matching the status ('ALL' or one) and the words typed, in the order they came. */
export function filterChangeOrders(orders, { status = 'ALL', search = '' } = {}) {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)

  return orders.filter((order) => {
    if (status !== 'ALL' && order.status !== status) return false
    if (words.length === 0) return true
    const haystack = [
      order.number, order.internalNumber, order.poCoNumber, order.builderName,
      order.jobCode, order.community, order.requestedBy,
    ].join(' ').toLowerCase()
    return words.every((word) => haystack.includes(word))
  })
}

/** The tabs of the list: All and each status, with how many Extras / COs are in it. */
export function changeOrderStatusTabs(orders) {
  return [
    { value: 'ALL', label: 'All', count: orders.length },
    ...allChangeOrderStatuses.map((status) => ({
      value: status.value,
      label: status.label,
      count: orders.filter((order) => order.status === status.value).length,
    })),
  ]
}

/** What the whole list adds up to, leaving out the cancelled Extras / COs. */
export function summarizeChangeOrders(orders) {
  const live = orders.filter((order) => order.status !== 'CANCELLED')
  const cents = live.reduce((sum, order) => sum + Math.round(order.totalAmount * 100), 0)

  return { count: live.length, total: cents / 100 }
}

// Moving an approved Extra / CO back to Draft -----------------------------------------------------------

const count = (value) => Number(value ?? 0) || 0
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

/** What `change_order_reopen_preview` says, in the shape the page uses. */
export function toReopenPreview(row) {
  return {
    status: row?.status ?? '',
    blockers: Array.isArray(row?.blockers) ? row.blockers.filter(Boolean) : [],
    approvedAt: row?.approved_at ?? null,
    approvedBy: row?.approved_by ?? '',
    lineCount: count(row?.line_count),
    planRuleCount: count(row?.plan_rule_count),
    events: (row?.events ?? []).map((event) => ({
      date: event.scheduled_date ?? '',
      confirmed: Boolean(event.is_confirmed),
      lotCount: count(event.lot_count),
    })),
    approvalEmails: count(row?.approval_emails),
    lastApprovalEmailAt: row?.last_approval_email_at ?? null,
    eventEmails: count(row?.event_emails),
    lastEventEmailAt: row?.last_event_email_at ?? null,
  }
}

/**
 * What moving an approved Extra / CO back to Draft changes, as the sentences the person reads before
 * confirming: `{ blockers, effects }`. `blockers` are why it cannot be done now (the database refuses it
 * too); `effects` what happens when it is. `formatDate(value)` writes a date or a moment.
 */
export function describeReopen(preview, { formatDate = (value) => String(value ?? '') } = {}) {
  const effects = [
    'It becomes a Draft: its lines and amounts can be edited again, and an Admin approves it again.',
  ]
  const { events } = preview
  if (events.length > 0) {
    const dates = events.map((event) => formatDate(event.date)).join(', ')
    effects.push(events.length === 1
      ? `Its own CO event on the Calendar (${dates}) is deleted.`
      : `Its ${events.length} own CO events on the Calendar (${dates}) are deleted.`)
  }
  if (preview.approvalEmails > 0) {
    effects.push(`The team was emailed that it was approved (${plural(preview.approvalEmails, 'email', 'emails')}, last on ${formatDate(preview.lastApprovalEmailAt)}). No email goes out now: tell them if it matters.`)
  }
  if (preview.eventEmails > 0) {
    effects.push(`Scheduling was emailed about its Calendar dates (last on ${formatDate(preview.lastEventEmailAt)}). No email goes out now.`)
  }
  if (preview.planRuleCount > 0) {
    effects.push('Its Plan rules stop charging Lots in new Packages until it is approved again.')
  }
  const approval = [
    preview.approvedBy && `by ${preview.approvedBy}`,
    preview.approvedAt && `on ${formatDate(preview.approvedAt)}`,
  ].filter(Boolean).join(' ')
  effects.push(`The approval${approval ? ` ${approval}` : ''} stays in its History, with your reason.`)
  return { blockers: preview.blockers, effects }
}
