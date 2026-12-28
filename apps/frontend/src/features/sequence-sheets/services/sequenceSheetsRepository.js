import { requireSupabase } from '../../../services/api.js'
import {
  toLotAddress,
  toLotOptionPrice,
  toLotPlanPrice,
  toSequenceSheetLot,
  toSequenceSheetPhase,
  toSequenceSheetPhaseRpc,
} from './sequenceSheetRecord.js'
import { inBatches, listAllRows as listPagedRows } from '../../../services/pagedQuery.js'
import { lotsOnCalendar, toCalendarChange } from '../utils/lotsOnCalendar.js'
import { mergePhaseForm, openedPhaseForm, toPhaseForm } from '../utils/mergePhaseForm.js'
import { optionDetailsFromRows } from '../utils/optionDetails.js'

const PHASE_COLUMNS = [
  'id',
  'job_id',
  'code',
  'building',
  'is_active',
  'created_at',
].join(', ')

const LOT_COLUMNS = [
  'id',
  'phase_id',
  'plan_id',
  'lot_number',
  'utility_name',
  'is_reverse',
  'elevation',
  'address',
  'address_source',
  'is_utility_building',
  'display_order',
  'plan_price_id',
].join(', ')

const LOT_OPTION_COLUMNS = [
  'lot_id',
  'option_id',
  'option_price_id',
  'quantity',
  'locations',
].join(', ')

const PLAN_PRICE_COLUMNS = ['id', 'base_price', 'hardware_price'].join(', ')

const OPTION_PRICE_COLUMNS = ['id', 'price', 'is_not_applicable'].join(', ')

function throwRepositoryError(error) {
  if (!error) return

  if (error.code === '42501') {
    throw new Error('You do not have permission to change Sequence Sheets.', {
      cause: error,
    })
  }

  if (error.code === '23505') {
    throw new Error('That Phase and Building, or that Lot number, already exists in this Sequence Sheet.', {
      cause: error,
    })
  }

  if (error.code === '23503') {
    if (error.message?.includes('Production') || error.details?.includes('production')) {
      throw new Error('This Phase cannot be deleted because its Lots are already in use.', {
        cause: error,
      })
    }

    throw new Error('A selected Job, Phase, Plan or Option is no longer available.', {
      cause: error,
    })
  }

  const onCalendar = lotsOnCalendar(error)
  if (onCalendar) throw Object.assign(new Error(`${error.message}.`, { cause: error }), { onCalendar })

  if (error.code === '23514' || error.code === '22023' || error.code === '22P02') {
    throw new Error(error.message || 'Review the Phase and Lot assignments.', {
      cause: error,
    })
  }

  throw new Error(error.message || 'The Sequence Sheets request failed.', {
    cause: error,
  })
}

function appendToGroup(grouped, key, value) {
  const items = grouped.get(key) ?? []
  items.push(value)
  grouped.set(key, items)
}

function distinctIds(values) {
  return [...new Set(values.filter((value) => value != null))]
}

async function listPriceRows(client, table, columns, ids) {
  if (ids.length === 0) return []

  return (await Promise.all(inBatches(ids).map((batch) => listAllRows(() => client
    .from(table)
    .select(columns)
    .in('id', batch)
    .order('id', { ascending: true }))
  ))).flat()
}

// Every row of a query, page by page, throwing this repository's error.
const listAllRows = (queryFactory) => listPagedRows(queryFactory, throwRepositoryError)

export async function listSequenceSheetPhases(jobIds) {
  const normalizedJobIds = [...new Set(jobIds.map(Number).filter(Number.isFinite))]
  if (normalizedJobIds.length === 0) return new Map()

  const client = await requireSupabase()
  const jobIdBatches = inBatches(normalizedJobIds)
  const [phaseBatchRows, lotBatchRows] = await Promise.all([
    Promise.all(jobIdBatches.map((batch) => listAllRows(() => client
      .from('phases')
      .select(PHASE_COLUMNS)
      .in('job_id', batch)
      .eq('is_active', true)
      .order('id', { ascending: true }))
    )),
    Promise.all(jobIdBatches.map((batch) => listAllRows(() => client
      .from('lots')
      .select(LOT_COLUMNS)
      .in('job_id', batch)
      .order('phase_id', { ascending: true })
      .order('display_order', { ascending: true })
      .order('id', { ascending: true }))
    )),
  ])
  const phaseRows = phaseBatchRows.flat().sort((left, right) => left.id - right.id)
  if (phaseRows.length === 0) return new Map()

  const activePhaseIds = new Set(phaseRows.map(({ id }) => id))
  const lotRows = lotBatchRows
    .flat()
    .filter((row) => activePhaseIds.has(row.phase_id))
  const lotIds = lotRows.map(({ id }) => id)
  const selectedOptionRows = lotIds.length === 0
    ? []
    : (await Promise.all(inBatches(lotIds).map((batch) => listAllRows(() => client
        .from('lot_options')
        .select(LOT_OPTION_COLUMNS)
        .in('lot_id', batch)
        .order('lot_id', { ascending: true })
        .order('option_id', { ascending: true }))
      ))).flat()

  // The prices each Lot and selected Option were created with.
  const planPriceIds = distinctIds(lotRows.map((row) => row.plan_price_id))
  const optionPriceIds = distinctIds(selectedOptionRows.map((row) => row.option_price_id))
  const [planPriceRows, optionPriceRows] = await Promise.all([
    listPriceRows(client, 'plan_prices', PLAN_PRICE_COLUMNS, planPriceIds),
    listPriceRows(client, 'option_prices', OPTION_PRICE_COLUMNS, optionPriceIds),
  ])
  const planPrices = new Map(planPriceRows.map((row) => [row.id, toLotPlanPrice(row)]))
  const optionPrices = new Map(optionPriceRows.map((row) => [row.id, toLotOptionPrice(row)]))

  const optionIdsByLot = new Map()
  const optionPricesByLot = new Map()
  const optionRowsByLot = new Map()
  selectedOptionRows.forEach((row) => {
    appendToGroup(optionIdsByLot, row.lot_id, row.option_id)
    appendToGroup(optionRowsByLot, row.lot_id, row)
    const price = optionPrices.get(row.option_price_id)
    if (price) {
      optionPricesByLot.set(row.lot_id, {
        ...(optionPricesByLot.get(row.lot_id) ?? {}),
        [row.option_id]: price,
      })
    }
  })

  const lotsByPhase = new Map()
  lotRows.forEach((row) => {
    appendToGroup(
      lotsByPhase,
      row.phase_id,
      toSequenceSheetLot(row, optionIdsByLot.get(row.id) ?? [], {
        planPrice: planPrices.get(row.plan_price_id),
        optionPrices: optionPricesByLot.get(row.id),
        optionDetails: optionDetailsFromRows(optionRowsByLot.get(row.id)),
      }),
    )
  })

  return phaseRows.reduce((grouped, row) => {
    appendToGroup(
      grouped,
      row.job_id,
      toSequenceSheetPhase(row, lotsByPhase.get(row.id) ?? []),
    )
    return grouped
  }, new Map())
}

const SAVE_ATTEMPTS = 3

/**
 * Saves a Phase. An existing one is read right before, joined with what this person changed since it
 * was opened (`openedPhase`), and saved only if it is still the current one; if someone saved in
 * between, it is read and joined again. Returns:
 *   phase     the Phase as it was saved
 *   before    what it was, and `form` what was sent: what this save changed is between the two
 *   kept      what others changed meanwhile, that stays
 *   calendar  the Lots that left or joined its Calendar events, or null
 * It throws `onCalendar` when the person has to agree to that first (`calendarConfirmed`), and
 * `changedMeanwhile` when both changed the same thing.
 */
export async function saveSequenceSheetPhase(jobId, phaseId, phase, { openedPhase = null, calendarConfirmed = false } = {}) {
  const client = await requireSupabase()
  let result
  for (let attempt = 1; ; attempt += 1) {
    let form = phase
    let before = null
    let version = null
    let kept = []
    if (phaseId != null) {
      const { data: state, error: stateError } = await client.rpc('sequence_sheet_phase_state', { p_phase_id: Number(phaseId) })
      throwRepositoryError(stateError)
      before = toPhaseForm(state)
      version = state.version
      const merged = mergePhaseForm(openedPhase ? openedPhaseForm(openedPhase) : before, phase, before)
      if (merged.conflicts.length > 0) {
        throw Object.assign(new Error('Someone else changed this Phase meanwhile.'), { changedMeanwhile: merged.conflicts })
      }
      form = merged.form
      kept = merged.kept
    }

    const { data, error } = await client.rpc('save_sequence_sheet_phase_checked', {
      ...toSequenceSheetPhaseRpc(jobId, phaseId, form),
      p_version: version,
      p_calendar_confirmed: calendarConfirmed,
    })
    if (error?.hint === 'PHASE_CHANGED' && attempt < SAVE_ATTEMPTS) continue
    throwRepositoryError(error)
    result = { savedPhaseId: Number(data.phase_id), before, form, kept, calendar: toCalendarChange(data.calendar) }
    break
  }

  const phasesByJob = await listSequenceSheetPhases([jobId])
  const savedPhase = (phasesByJob.get(Number(jobId)) ?? []).find(
    (candidate) => candidate.id === result.savedPhaseId,
  )

  if (!savedPhase) {
    throw new Error('The saved Phase could not be reloaded.')
  }

  return { phase: savedPhase, before: result.before, form: result.form, kept: result.kept, calendar: result.calendar }
}

export async function deactivateSequenceSheetPhase(phaseId) {
  const client = await requireSupabase()
  const { error } = await client.rpc('deactivate_sequence_sheet_phase', {
    p_phase_id: Number(phaseId),
  })

  throwRepositoryError(error)
}

// Admin / Scheduling: the address of one Lot, in one line. Empty clears it.
export async function saveLotAddress(lotId, address) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('set_lot_address', {
    p_lot_id: Number(lotId),
    p_address: address ?? '',
  })

  if (error?.code === '42501') {
    throw new Error('You do not have permission to change Lot addresses.', { cause: error })
  }
  if (error) {
    throw new Error(error.message || 'The address could not be saved.', { cause: error })
  }
  return toLotAddress(data)
}
