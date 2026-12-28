import assert from 'node:assert/strict'
import test from 'node:test'
import { activityConflictMessage, activityKeptMessage, mergeProductionActivity } from '../src/features/calendar/utils/mergeProductionActivity.js'
import { mergePhaseForm, phaseKeptMessage, toPhaseForm } from '../src/features/sequence-sheets/utils/mergePhaseForm.js'

// Sample data only: invented Lots, Plans and dates.

// --- The Calendar -----------------------------------------------------------------------------

const event = (id, date, values = {}) => ({ id, variant: 'BASE', date, dateOwner: 'TENTATIVE', note: null, lotIds: [1, 2], confirmed: false, ...values })
const activity = ({ ext = [event(10, '2027-01-19')], dm = [event(11, '2027-02-25')], hw = [event(12, '2027-03-10')], shutter = null, lots = [1, 2], notes = null } = {}) => ({
  p_activity_id: 5,
  p_phase_id: 9,
  p_lot_ids: lots,
  p_stages: [['EXT', ext], ['SHUTTER', shutter], ['DM', dm], ['HW', hw]].filter(([, schedules]) => schedules)
    .map(([type, schedules]) => ({ type, orderMaterial: false, schedules })),
  p_notes: notes,
})
const dates = (payload) => Object.fromEntries(payload.p_stages.map((stage) => [stage.type, stage.schedules.map((item) => item.date).join()]))

test('nothing changed by others: what this person has is saved', () => {
  const mine = activity({ hw: [event(12, '2027-03-15')] })
  assert.deepEqual(mergeProductionActivity(activity(), mine, activity()), { payload: { ...mine }, conflicts: [], kept: [] })
})

test('an event moved by someone else stays where they put it', () => {
  const { payload, conflicts, kept } = mergeProductionActivity(
    activity(), activity({ hw: [event(12, '2027-03-15')] }), activity({ dm: [event(11, '2027-02-27', { confirmed: true })], notes: 'Gate code' }),
  )
  assert.deepEqual([conflicts, kept], [[], ['DM', 'Notes']])
  assert.deepEqual(dates(payload), { EXT: '2027-01-19', DM: '2027-02-27', HW: '2027-03-15' })
  assert.equal(payload.p_stages.find((stage) => stage.type === 'DM').schedules[0].confirmed, true)
  assert.equal(payload.p_notes, 'Gate code')
})

test('the same event changed by both stops the save; the same change does not', () => {
  const moved = (date) => activity({ dm: [event(11, date)] })
  assert.deepEqual(mergeProductionActivity(activity(), moved('2027-02-26'), moved('2027-02-27')).conflicts, ['DM'])
  assert.deepEqual(mergeProductionActivity(activity(), moved('2027-02-27'), moved('2027-02-27')).conflicts, [])
})

test('an extra event someone added or took off is not undone', () => {
  const shutter = [event(20, '2027-02-01')]
  const added = mergeProductionActivity(activity(), activity({ hw: [event(12, '2027-03-15')] }), activity({ shutter }))
  assert.equal(dates(added.payload).SHUTTER, '2027-02-01')
  const removed = mergeProductionActivity(activity({ shutter }), activity({ shutter, hw: [event(12, '2027-03-15')] }), activity())
  assert.deepEqual(dates(removed.payload), { EXT: '2027-01-19', DM: '2027-02-25', HW: '2027-03-15' })
})

test('a Lot that joined the Phase meanwhile goes to every event', () => {
  const all = { lotIds: [1, 2, 3] }
  const latest = activity({ lots: [1, 2, 3], ext: [event(10, '2027-01-19', all)], dm: [event(11, '2027-02-25', all)], hw: [event(12, '2027-03-10', all)] })
  const { payload, conflicts, kept } = mergeProductionActivity(activity(), activity({ hw: [event(12, '2027-03-15')] }), latest)
  assert.deepEqual([conflicts, kept], [[], []])
  assert.deepEqual(payload.p_lot_ids, [1, 2, 3])
  assert.ok(payload.p_stages.every((stage) => stage.schedules.every((item) => item.lotIds.length === 3)))

  // Divided dates cannot guess where it goes.
  const divided = activity({ hw: [event(12, '2027-03-10', { variant: 'DIVISION', lotIds: [1] }), event(null, '2027-03-15', { variant: 'DIVISION', lotIds: [2] })] })
  assert.deepEqual(mergeProductionActivity(activity(), divided, latest).conflicts, ['HW'])
})

test('the messages name the events', () => {
  assert.match(activityConflictMessage(['DM', 'HW']), /^Someone else changed DM and HW while/)
  assert.equal(activityKeptMessage([]), '')
  assert.match(activityKeptMessage(['DM']), /^ DM was changed by someone else/)
})

// --- The Phase --------------------------------------------------------------------------------

const lot = (id, lotNumber, values = {}) => ({ id, lotNumber, utilityName: '', planId: 5, elevation: '', reverse: false, optionIds: [], optionDetails: {}, isUtilityBuilding: false, ...values })
const phase = (lots, values = {}) => ({ phaseName: 'MODEL', building: '6', lots, ...values })
const numbers = (form) => form.lots.map((item) => item.lotNumber).join()

test('a Lot someone added stays, next to what this person changed', () => {
  const opened = phase([lot(1, '12'), lot(2, '24')])
  const { form, conflicts, kept } = mergePhaseForm(
    opened, phase([lot(1, '12', { reverse: true }), lot(2, '24'), lot(null, '30')]), phase([lot(1, '12'), lot(2, '24'), lot(3, '25')]),
  )
  assert.deepEqual([conflicts, kept], [[], ['Lot 25 (added)']])
  assert.equal(numbers(form), '12,24,30,25')
  assert.equal(form.lots[0].reverse, true)
})

test('Options are joined one by one, with their quantity and places', () => {
  const opened = phase([lot(1, '12', { optionIds: [100, 101] })])
  const mine = phase([lot(1, '12', { optionIds: [101, 102] })])
  const latest = phase([lot(1, '12', { optionIds: [100, 101, 200], optionDetails: { 101: { quantity: 2, locations: ['Bath 2'] } } })])
  const { form, conflicts, kept } = mergePhaseForm(opened, mine, latest)
  assert.deepEqual([conflicts, kept], [[], ['Lot 12']])
  // 100 was taken off here, 102 put here; 200 came from a Purchase Order.
  assert.deepEqual([...form.lots[0].optionIds].sort(), [101, 102, 200])
  assert.deepEqual(form.lots[0].optionDetails, { 101: { quantity: 2, locations: ['Bath 2'] } })
})

test('the same field changed by both stops the save and says which', () => {
  const opened = phase([lot(1, '12'), lot(2, '24')])
  assert.deepEqual(mergePhaseForm(opened, phase([lot(1, '12', { elevation: 'A' }), lot(2, '24')]), phase([lot(1, '12', { elevation: 'B' }), lot(2, '24')])).conflicts, ['Lot 12: Elevation'])
  assert.deepEqual(mergePhaseForm(opened, phase([lot(1, '12')]), phase([lot(1, '12'), lot(2, '24', { reverse: true })])).conflicts, ['Lot 24: you removed it and someone changed it'])
  assert.deepEqual(mergePhaseForm(opened, phase([lot(1, '12'), lot(2, '24', { reverse: true })]), phase([lot(1, '12')])).conflicts, ['Lot 24: it was removed'])
  assert.deepEqual(mergePhaseForm(opened, phase([...opened.lots, lot(null, '25')]), phase([...opened.lots, lot(3, '25')])).conflicts, ['Lot 25: someone added it too'])
  assert.deepEqual(mergePhaseForm(opened, phase(opened.lots, { building: '7' }), phase(opened.lots, { building: '8' })).conflicts, ['Building'])
})

test('a removed Lot stays removed, whoever removed it', () => {
  const opened = phase([lot(1, '12'), lot(2, '24')])
  assert.equal(numbers(mergePhaseForm(opened, phase([lot(1, '12')]), opened).form), '12')
  const theirs = mergePhaseForm(opened, opened, phase([lot(1, '12')]))
  assert.deepEqual([numbers(theirs.form), theirs.kept, theirs.conflicts], ['12', ['Lot 24 (removed)'], []])
})

test('the Options go with the Plan', () => {
  const opened = phase([lot(1, '12', { optionIds: [100] })])
  const replanned = phase([lot(1, '12', { planId: 6, optionIds: [600] })])
  const mine = mergePhaseForm(opened, replanned, phase([lot(1, '12', { optionIds: [100], reverse: true })]))
  assert.deepEqual([mine.conflicts, mine.form.lots[0].planId, mine.form.lots[0].optionIds, mine.form.lots[0].reverse], [[], 6, [600], true])
  const theirs = mergePhaseForm(opened, phase([lot(1, '12', { optionIds: [100], elevation: 'B' })]), replanned)
  assert.deepEqual([theirs.conflicts, theirs.form.lots[0].planId, theirs.form.lots[0].optionIds, theirs.form.lots[0].elevation], [[], 6, [600], 'B'])
  assert.deepEqual(mergePhaseForm(opened, replanned, phase([lot(1, '12', { optionIds: [100, 101] })])).conflicts, ['Lot 12: Options'])
})

test('the current Phase reads like the form', () => {
  const form = toPhaseForm({ code: 'MODEL', building: '', lots: [
    { id: 1, lot_number: '12', utility_name: null, plan_id: 5, is_reverse: true, elevation: null, is_utility_building: false, options: [{ option_id: 100, quantity: 1, locations: [] }, { option_id: 101, quantity: 2, locations: ['Bath 2'] }] },
    { id: 2, lot_number: 'UTILITY-1', utility_name: 'Pool', plan_id: 6, is_reverse: false, elevation: null, is_utility_building: true, options: [] },
  ] })
  assert.deepEqual(form.lots[0], lot(1, '12', { reverse: true, optionIds: [100, 101], optionDetails: { 101: { quantity: 2, locations: ['Bath 2'] } } }))
  assert.deepEqual(form.lots[1], lot(2, '', { utilityName: 'Pool', planId: 6, isUtilityBuilding: true }))
  assert.equal(phaseKeptMessage(['Lot 25 (added)']), ' Changes someone else made meanwhile were kept: Lot 25 (added).')
})
