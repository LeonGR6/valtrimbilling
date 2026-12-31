import { requireSupabase } from '../../../services/api.js'
import { listAllRows } from '../../../services/pagedQuery.js'
import { toLotEvent } from '../utils/calendarEvents.js'
import { changeOrderLineDates } from '../utils/changeOrderSuggestions.js'
import { toPackageChargeRow } from '../utils/packageCharges.js'
import { toPackageLotChangeOrderRow } from '../utils/packageLotChangeOrders.js'
import { toChangeOrderEvent, toUnscheduledChangeOrder } from './changeOrderEventRecord.js'
import {
  changeOrderErrorMessage,
  toChangeOrderDates,
  toChangeOrderDetail,
  toChangeOrderHistoryEntry,
  toChangeOrderLine,
  toChangeOrderPlanRule,
  toChangeOrderSummary,
  toReopenPreview,
} from './changeOrderRecord.js'

const OVERVIEW_COLUMNS = [
  'id',
  'change_order_number',
  'internal_number',
  'status',
  'builder_id',
  'builder_name',
  'job_id',
  'job_code',
  'community',
  'requested_by',
  'request_date',
  'needed_by_date',
  'created_at',
  'updated_at',
  'line_count',
  'total_amount',
  'po_co_number',
  'source_change_order_id',
  'source_change_order_number',
  'source_package_id',
  'source_package_number',
  'invoice_package_id',
  'invoice_package_number',
  'invoice_workflow_status',
].join(', ')

const DATE_COLUMNS = 'created_at, approved_at, cancelled_at, cancel_reason, coverage'

const LINE_COLUMNS = [
  'id',
  'line_number',
  'lot_id',
  'phase_code',
  'building',
  'lot_number',
  'plan_code',
  'plan_name',
  // A line without a Lot: the Plan of the Job the builder's PO gives the Lot it names.
  'plan_id',
  'location',
  // A Lot line that was "Lot 45" until the Sequence Sheet had that Lot: what it said, and when it was linked.
  'linked_from_location',
  'linked_at',
  'scope_of_work',
  'amount',
  'po_number',
  'billing_event',
  'billing_event_date',
  // A line without a Lot charged with an event: the Phase / Building whose event it is.
  'billing_phase_id',
  'billing_phase:phases!change_order_lines_billing_phase_id_fkey(code, building)',
].join(', ')

const HISTORY_COLUMNS = 'id, previous_status, new_status, note, changed_at'

// The Plan is read through the key that ties the rule to a Plan of the same Job.
const PLAN_RULE_COLUMNS = 'plan_id, scope_of_work, amount, billing_event, plan:plans!change_order_plan_rules_plan_id_job_id_fkey(code, name)'

function fail(error) {
  throw new Error(changeOrderErrorMessage(error, 'The Extras / Change Orders could not be loaded.'), {
    cause: error,
  })
}

/** Every Extra / CO, newest first, with its Builder, Job, number of lines and total. */
export async function listChangeOrders() {
  const client = await requireSupabase()
  const rows = await listAllRows(
    () => client
      .from('change_order_overview')
      .select(OVERVIEW_COLUMNS)
      .order('id', { ascending: false }),
    fail,
  )

  return rows.map(toChangeOrderSummary)
}

/** The newest Extras / COs, for the card next to the form. */
export async function listRecentChangeOrders(limit = 3) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('change_order_overview')
    .select(OVERVIEW_COLUMNS)
    .order('id', { ascending: false })
    .limit(limit)

  if (error) fail(error)
  return (data ?? []).map(toChangeOrderSummary)
}

/**
 * One Extra / CO with its lines and the history of its status, or null when it does not exist. A
 * "Specific Plan Types" one also comes with its Scope and Amount by Plan and the Extras / COs made from
 * Packages for it.
 */
export async function getChangeOrder(changeOrderId) {
  const client = await requireSupabase()
  const id = Number(changeOrderId)
  if (!Number.isInteger(id) || id < 1) return null

  const [overview, dates, lines, history, planRules, packageOrders] = await Promise.all([
    client.from('change_order_overview').select(OVERVIEW_COLUMNS).eq('id', id).maybeSingle(),
    client.from('change_orders').select(DATE_COLUMNS).eq('id', id).maybeSingle(),
    listAllRows(
      () => client
        .from('change_order_lines')
        .select(LINE_COLUMNS)
        .eq('change_order_id', id)
        .order('line_number', { ascending: true }),
      fail,
    ),
    listAllRows(
      () => client
        .from('change_order_status_history')
        .select(HISTORY_COLUMNS)
        .eq('change_order_id', id)
        .order('id', { ascending: true }),
      fail,
    ),
    listAllRows(
      () => client
        .from('change_order_plan_rules')
        .select(PLAN_RULE_COLUMNS)
        .eq('change_order_id', id)
        .order('plan_id', { ascending: true }),
      fail,
    ),
    listAllRows(
      () => client
        .from('change_order_overview')
        .select(OVERVIEW_COLUMNS)
        .eq('source_change_order_id', id)
        .order('id', { ascending: true }),
      fail,
    ),
  ])

  if (overview.error) fail(overview.error)
  if (dates.error) fail(dates.error)
  if (!overview.data || !dates.data) return null

  return toChangeOrderDetail({
    summary: toChangeOrderSummary(overview.data),
    dates: toChangeOrderDates(dates.data),
    lines: lines.map(toChangeOrderLine),
    history: history.map(toChangeOrderHistoryEntry),
    planRules: planRules.map(toChangeOrderPlanRule),
    packageOrders: packageOrders.map(toChangeOrderSummary),
  })
}

/**
 * The number the next Extra / CO will have (CO-0001 ...), or '' when it cannot be known: the box
 * simply stays empty then, and the database gives the number on save anyway.
 */
export async function getNextChangeOrderNumber() {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('next_change_order_number')

  return error || typeof data !== 'string' ? '' : data
}

/** Creates an Extra / CO with all its lines as the signed-in user and returns its id. */
export async function createChangeOrder(payload) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('create_change_order', payload)

  if (error) {
    throw new Error(changeOrderErrorMessage(error), { cause: error })
  }

  return Number(data)
}

/** Saves the whole form of a Draft or Pending Extra / CO again (header and lines) as the signed-in user. */
export async function updateChangeOrder(payload) {
  const client = await requireSupabase()
  const { error } = await client.rpc('update_change_order', payload)

  if (error) {
    throw new Error(changeOrderErrorMessage(error), { cause: error })
  }
}

/**
 * Writes, changes or clears only the PO / CO # of an Extra / CO that is not cancelled, also once it is
 * approved (the form no longer opens it then).
 */
export async function setChangeOrderPoCoNumber(payload) {
  const client = await requireSupabase()
  const { error } = await client.rpc('set_change_order_po_co_number', payload)

  if (error) {
    throw new Error(changeOrderErrorMessage(error, 'The PO / CO # could not be saved.'), { cause: error })
  }
}

/** Moves an Extra / CO to another status; cancelling needs the reason as `note` in the payload. */
/** What moving an approved Extra / CO back to Draft would change, and what stops it (Admin and Extra / Change Orders only). */
export async function getChangeOrderReopenPreview(changeOrderId) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('change_order_reopen_preview', { p_change_order_id: Number(changeOrderId) })

  if (error) {
    throw new Error(changeOrderErrorMessage(error, 'What moving it back to Draft changes could not be read.'), { cause: error })
  }
  return toReopenPreview(data)
}

export async function setChangeOrderStatus(payload) {
  const client = await requireSupabase()
  const { error } = await client.rpc('set_change_order_status', payload)

  if (error) {
    throw new Error(changeOrderErrorMessage(error, 'The status could not be changed.'), { cause: error })
  }
}

/** Deletes a Draft Extra / CO with its lines and history; anything that was sent is cancelled instead. */
export async function deleteChangeOrder(changeOrderId) {
  const client = await requireSupabase()
  const { error } = await client.rpc('delete_change_order', { p_change_order_id: changeOrderId })

  if (error) {
    throw new Error(changeOrderErrorMessage(error, 'The Extra / Change Order could not be deleted.'), { cause: error })
  }
}

/**
 * The EXT, DM and HW events of every Lot of a Job, each with its date and whether it can still be charged
 * along with (more than 5 business days left). The database answers all of them at once (a Job has some
 * dozens of Lots, far from the 1000 rows the Data API returns at most).
 */
export async function listLotCalendarEvents(jobId) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('change_order_lot_events', { p_job_id: Number(jobId) })

  // The database's own words (a missing function, a closed connection) mean nothing to the person.
  if (error) throw new Error('The Calendar events could not be read.', { cause: error })

  return (data ?? []).map(toLotEvent)
}

/**
 * The Lots among `lotIds` that a Package of the Job would charge to an approved "Specific Plan Types"
 * Extra / CO, with the Scope and Amount of their Plan. Nothing is written.
 */
export async function listPackageCharges(jobId, lotIds) {
  if (!jobId || lotIds.length === 0) return []
  const client = await requireSupabase()
  const { data, error } = await client.rpc('package_change_order_preview', {
    p_job_id: Number(jobId),
    p_lot_ids: lotIds.map(Number),
  })

  if (error) throw new Error('The Extras / Change Orders this Package would make could not be read.', { cause: error })
  return (data ?? []).map(toPackageChargeRow)
}

/**
 * The lines of the approved Extras / COs of the Job that name one of `lotIds` ("Lot 99") because they were saved
 * before the Sequence Sheet had that Lot, with their amount and the event they go with. Nothing is written.
 */
export async function listPackageLotChangeOrders(jobId, lotIds) {
  if (!jobId || lotIds.length === 0) return []
  const client = await requireSupabase()
  const { data, error } = await client.rpc('package_lot_change_orders', {
    p_job_id: Number(jobId),
    p_lot_ids: lotIds.map(Number),
  })

  if (error) throw new Error('The approved Extras / Change Orders of these Lots could not be read.', { cause: error })
  return (data ?? []).map(toPackageLotChangeOrderRow)
}

/**
 * Saves the Lots ticked on Create Package (`lots` from `chosenCandidatePayload`; empty = none) for the Package
 * about to be created: it charges exactly those.
 */
export async function stagePackageChangeOrderSelection(jobId, lots) {
  const client = await requireSupabase()
  const { error } = await client.rpc('stage_package_change_order_selection', {
    p_job_id: Number(jobId),
    p_lots: lots,
  })

  if (error) throw new Error('The Extras / Change Orders to charge could not be saved, so the Package was not created.', { cause: error })
}

/**
 * Every approved or cancelled Extra / CO (the ones Draw & Invoice works with), newest first, each with the
 * Phase of the Packages it points at (`sourcePackagePhaseId`, `invoicePackagePhaseId`), to open them.
 */
export async function listBillableChangeOrders() {
  const client = await requireSupabase()
  const rows = await listAllRows(
    () => client
      .from('change_order_overview')
      .select(OVERVIEW_COLUMNS)
      .in('status', ['APPROVED', 'CANCELLED'])
      .order('id', { ascending: false }),
    fail,
  )
  const orders = rows.map(toChangeOrderSummary)

  const packageIds = [...new Set(
    orders.flatMap((order) => [order.sourcePackageId, order.invoicePackageId]).filter((id) => id != null),
  )]
  const phaseOf = new Map()
  const quickbooksOf = new Map()
  for (let start = 0; start < packageIds.length; start += 200) {
    const { data, error } = await client
      .from('draw_packages')
      .select('id, phase_id, quickbooks_status, quickbooks_environment')
      .in('id', packageIds.slice(start, start + 200))
    if (error) fail(error)
    for (const row of data ?? []) {
      phaseOf.set(row.id, row.phase_id)
      quickbooksOf.set(row.id, { status: row.quickbooks_status ?? '', environment: row.quickbooks_environment ?? '' })
    }
  }

  // The Release saved on each invoice Package: what generating its Package PDF leaves behind (the newest one).
  const invoicePackageIds = [...new Set(orders.map((order) => order.invoicePackageId).filter((id) => id != null))]
  const releaseOf = new Map()
  for (let start = 0; start < invoicePackageIds.length; start += 200) {
    const { data, error } = await client
      .from('package_documents')
      .select('package_id, label, completed_at')
      .eq('document_type', 'RELEASE')
      .in('package_id', invoicePackageIds.slice(start, start + 200))
    if (error) fail(error)
    for (const row of data ?? []) {
      const current = releaseOf.get(row.package_id)
      if (!current || String(row.completed_at ?? '') > String(current.completedAt ?? '')) {
        releaseOf.set(row.package_id, { label: row.label ?? '', completedAt: row.completed_at ?? null })
      }
    }
  }

  // Only the ones whose Package PDF is still to make are warned about.
  const readiness = await listChangeOrderPackageReadiness(
    orders.filter((order) => order.status === 'APPROVED' && !releaseOf.has(order.invoicePackageId)),
  )

  return orders.map((order) => ({
    ...order,
    packageReadiness: readiness[String(order.id)] ?? null,
    sourcePackagePhaseId: phaseOf.get(order.sourcePackageId) ?? null,
    invoicePackagePhaseId: phaseOf.get(order.invoicePackageId) ?? null,
    invoiceQuickbooksStatus: quickbooksOf.get(order.invoicePackageId)?.status ?? '',
    invoiceQuickbooksEnvironment: quickbooksOf.get(order.invoicePackageId)?.environment ?? '',
    packageRelease: releaseOf.get(order.invoicePackageId) ?? null,
  }))
}

/**
 * What Draw & Invoice needs to suggest the Packages of the Extras / COs: the approved ones not invoiced yet
 * (`orders`, as `toChangeOrderSummary` reads them) and the date of each of their lines (`lineDates`, as
 * `changeOrderLineDates` gives them).
 */
export async function listChangeOrderSuggestionData() {
  const client = await requireSupabase()
  const rows = await listAllRows(
    () => client
      .from('change_order_overview')
      .select(OVERVIEW_COLUMNS)
      .eq('status', 'APPROVED')
      .is('invoice_package_id', null)
      .order('id', { ascending: true }),
    fail,
  )
  const orders = rows.map(toChangeOrderSummary)
  const ids = orders.map((order) => order.id)
  const lines = []
  const events = []
  const eventLots = []
  for (let start = 0; start < ids.length; start += 200) {
    const chunk = ids.slice(start, start + 200)
    const [lineRows, eventRows, linkRows] = await Promise.all([
      listAllRows(
        () => client
          .from('change_order_lines')
          .select('id, change_order_id, billing_event, billing_event_date')
          .in('change_order_id', chunk)
          .order('id', { ascending: true }),
        fail,
      ),
      listAllRows(
        () => client
          .from('change_order_events')
          .select('id, scheduled_date')
          .in('change_order_id', chunk)
          .order('id', { ascending: true }),
        fail,
      ),
      listAllRows(
        () => client
          .from('change_order_event_lots')
          .select('event_id, line_id')
          .in('change_order_id', chunk)
          .order('line_id', { ascending: true }),
        fail,
      ),
    ])
    lines.push(...lineRows)
    events.push(...eventRows)
    eventLots.push(...linkRows)
  }
  const readiness = await listChangeOrderPackageReadiness(orders)
  return { orders, lineDates: changeOrderLineDates({ lines, events, eventLots }), readiness }
}

/**
 * What the Package PDF of each Extra / CO would have, to warn before its dialog opens:
 * `{ [changeOrderId]: { releaseTypes, hasPo } }`, the confirmed Release templates of its Job and whether a PO PDF
 * is matched to one of its lines. `orders` need `id` and `jobId`.
 */
export async function listChangeOrderPackageReadiness(orders = []) {
  const client = await requireSupabase()
  const ids = [...new Set(orders.map((order) => Number(order.id)))]
  const jobIds = [...new Set(orders.map((order) => Number(order.jobId)).filter(Boolean))]
  const typesOf = new Map()
  const withPo = new Set()

  for (let start = 0; start < jobIds.length; start += 200) {
    const { data, error } = await client
      .from('release_templates')
      .select('job_id, release_type')
      .eq('status', 'confirmed')
      .in('job_id', jobIds.slice(start, start + 200))
    if (error) fail(error)
    for (const row of data ?? []) {
      if (!typesOf.has(row.job_id)) typesOf.set(row.job_id, [])
      if (row.release_type) typesOf.get(row.job_id).push(row.release_type)
    }
  }
  for (let start = 0; start < ids.length; start += 200) {
    const rows = await listAllRows(
      () => client
        .from('change_order_line_po_matches')
        .select('change_order_id')
        .eq('is_best', true)
        .in('change_order_id', ids.slice(start, start + 200))
        .order('change_order_id', { ascending: true }),
      fail,
    )
    for (const row of rows) withPo.add(Number(row.change_order_id))
  }

  return Object.fromEntries(orders.map((order) => [String(order.id), {
    releaseTypes: typesOf.get(Number(order.jobId)) ?? [],
    hasPo: withPo.has(Number(order.id)),
  }]))
}

/** Creates the Package that invoices an approved Extra / CO and returns its id. */
export async function createChangeOrderPackage(changeOrderId) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('create_change_order_package', { p_change_order_id: Number(changeOrderId) })

  if (error) {
    throw new Error(changeOrderErrorMessage(error, 'The invoice Package could not be created.'), { cause: error })
  }
  return Number(data)
}

/**
 * Undoes the Package just made for an Extra / CO when its Generate Package dialog was closed with nothing done:
 * it is cancelled (VOIDED) like a Draft Package, and the Extra / CO is free to be invoiced again. Returns false,
 * without an error, when the database keeps it because something was done on it (its QuickBooks invoice, a
 * generated Release, a submission): then it stays as it is.
 */
export async function undoUnusedChangeOrderPackage(packageId) {
  const client = await requireSupabase()
  const { error } = await client.rpc('cancel_draw_invoice_package', {
    p_package_id: Number(packageId),
    p_reason: 'Generate package closed with nothing generated',
  })
  if (!error) return true
  if (error.code === '23514') return false
  throw new Error(changeOrderErrorMessage(error, 'The unused Package could not be undone.'), { cause: error })
}

/** The lines of one Extra / CO, in the order saved. */
export async function listChangeOrderLines(changeOrderId) {
  const client = await requireSupabase()
  const rows = await listAllRows(
    () => client
      .from('change_order_lines')
      .select(LINE_COLUMNS)
      .eq('change_order_id', Number(changeOrderId))
      .order('line_number', { ascending: true }),
    fail,
  )
  return rows.map(toChangeOrderLine)
}

/**
 * What the Lots of a Job had before: the lines without a Lot of its Extras / COs and those Extras / COs
 * (`{ placeLines: [{ changeOrderId, location }], changeOrders: [{ id, number, status }] }`).
 */
export async function listJobPlaceLines(jobId) {
  const client = await requireSupabase()
  const id = Number(jobId)
  if (!Number.isInteger(id) || id < 1) return { placeLines: [], changeOrders: [] }

  const [lines, orders] = await Promise.all([
    listAllRows(
      () => client
        .from('change_order_lines')
        .select('id, change_order_id, location')
        .eq('job_id', id)
        .not('location', 'is', null)
        .order('id', { ascending: true }),
      fail,
    ),
    listAllRows(
      () => client
        .from('change_orders')
        .select('id, change_order_number, status')
        .eq('job_id', id)
        .order('id', { ascending: true }),
      fail,
    ),
  ])
  return {
    placeLines: lines.map((row) => ({ changeOrderId: row.change_order_id, location: row.location })),
    changeOrders: orders.map((row) => ({ id: row.id, number: row.change_order_number, status: row.status })),
  }
}

// Events of their own ---------------------------------------------------------------------------------

const EVENT_COLUMNS = [
  'id', 'change_order_id', 'change_order_number', 'po_co_number', 'change_order_status', 'job_id', 'job_code',
  'community', 'builder_id', 'builder_name', 'scheduled_date', 'note', 'created_at', 'updated_at', 'lots',
  'is_confirmed',
].join(', ')

function failEvents(error) {
  throw new Error(changeOrderErrorMessage(error, 'The Extra / CO events could not be loaded.'), { cause: error })
}

/** The events of one Extra / CO, by date. */
export async function listChangeOrderEvents(changeOrderId) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('change_order_event_overview')
    .select(EVENT_COLUMNS)
    .eq('change_order_id', Number(changeOrderId))
    .order('scheduled_date', { ascending: true })
    .order('id', { ascending: true })

  if (error) failEvents(error)
  return (data ?? []).map(toChangeOrderEvent)
}

/** Every event of an approved Extra / CO, for the Production Calendar. */
export async function listCalendarChangeOrderEvents() {
  const client = await requireSupabase()
  const rows = await listAllRows(
    () => client
      .from('change_order_event_overview')
      .select(EVENT_COLUMNS)
      .eq('change_order_status', 'APPROVED')
      .order('scheduled_date', { ascending: true })
      .order('id', { ascending: true }),
    failEvents,
  )
  return rows.map(toChangeOrderEvent)
}

function failEventWrite(error, fallback) {
  if (error?.code === '42501') {
    throw new Error('Only an Admin, Project Management, Scheduling or Extra / Change Orders can schedule Extra / CO events.', { cause: error })
  }
  throw new Error(changeOrderErrorMessage(error, fallback), { cause: error })
}

/** Creates an event of its own; returns its id. */
export async function createChangeOrderEvent(payload) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('create_change_order_event', payload)
  if (error) failEventWrite(error, 'The event could not be created.')
  return data
}

/** Creates several events of their own in one go (all or none); returns their ids, in the order given. */
export async function createChangeOrderEvents(payload) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('create_change_order_events', payload)
  if (error) failEventWrite(error, 'The events could not be created.')
  return data ?? []
}

/** The approved Extras / COs with lines that still wait for an event of their own, oldest approval first. */
export async function listUnscheduledChangeOrders() {
  const client = await requireSupabase()
  const rows = await listAllRows(
    () => client
      .from('change_order_unscheduled')
      .select('change_order_id, change_order_number, po_co_number, approved_at, job_id, job_code, community, builder_id, builder_name, lines')
      .order('approved_at', { ascending: true })
      .order('change_order_id', { ascending: true }),
    (error) => {
      throw new Error(
        changeOrderErrorMessage(error, 'The Extras / COs waiting for an event could not be loaded.'),
        { cause: error },
      )
    },
  )
  return rows.map(toUnscheduledChangeOrder)
}

/** Changes the date and the note of an event. */
export async function updateChangeOrderEvent(payload) {
  const client = await requireSupabase()
  const { error } = await client.rpc('update_change_order_event', payload)
  if (error) failEventWrite(error, 'The event could not be changed.')
}

/** Marks an event as confirmed or not: the Calendar shows "*" before the name of a confirmed one. */
export async function setChangeOrderEventConfirmed(eventId, confirmed) {
  const client = await requireSupabase()
  const { error } = await client.rpc('set_change_order_event_confirmed', {
    p_event_id: Number(eventId),
    p_confirmed: Boolean(confirmed),
  })
  if (error) failEventWrite(error, 'Whether the event is confirmed could not be saved.')
}

/** Removes an event: its Lots and lines need one again. */
export async function deleteChangeOrderEvent(eventId) {
  const client = await requireSupabase()
  const { error } = await client.rpc('delete_change_order_event', { p_event_id: Number(eventId) })
  if (error) failEventWrite(error, 'The event could not be removed.')
}
