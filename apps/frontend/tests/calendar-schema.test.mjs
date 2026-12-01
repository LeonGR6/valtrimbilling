import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createDraftFromProductionEvent,
  createProductionCalendarEvents,
  EXT_ALWAYS_YELLOW,
  getActivityTone,
  getLotsLabel,
  getMonthEventLabel,
  recordProductionDateHistory,
} from '../src/features/calendar/data/calendarEvents.js'
import {
  addSplitDivision,
  createDefaultSplitParts,
  formatBuilding,
  formatPhaseBuilding,
} from '../src/features/calendar/components/calendarSchedulerUtils.js'
import { calendarEventSchema } from '../src/features/calendar/schemas/calendarEventSchema.js'
import { toProductionActivityRpc } from '../src/features/calendar/services/productionActivityRecord.js'

const validActivity = {
  calendarType: 'PRODUCTION',
  jobId: '1',
  phaseId: '2102',
  jobCode: '1307',
  builder: 'Trumark Homes',
  community: 'Andara',
  phase: 'Phase 2',
  building: 'Building 15',
  lotStart: '66',
  lotEnd: '70',
  lotNumbers: ['66', '67', '68', '69', '70'],
  lotIds: [501, 502, 503, 504, 505],
  foreman: 'Lauren Mitchell',
  superintendent: 'Daniel Torres',
  notes: '',
  extDate: '2026-08-10',
  extDateOwner: 'SUPERVISOR',
  extOrderMaterial: false,
  extInstallOnly: false,
  extInstallDate: '',
  extInstallDateOwner: '',
  dmShutters: false,
  shutterDate: '',
  shutterDateOwner: '',
  dmDate: '2026-08-11',
  dmDateOwner: 'JOBSITE_SUPERINTENDENT',
  dmInstallOnly: false,
  dmInstallDate: '',
  dmInstallDateOwner: '',
  dmSplitPhase: false,
  dmSplitParts: [],
  hwDate: '2026-08-12',
  hwDateOwner: 'TENTATIVE',
  hwSplitPhase: false,
  hwSplitParts: [],
  hwLockUp: false,
  hwLockUpDate: '',
  hwLockUpDateOwner: '',
}

test('production activity schema normalizes selected Job, phase and lot range', () => {
  const result = calendarEventSchema.parse(validActivity)

  assert.equal(result.jobId, 1)
  assert.equal(result.phaseId, 2102)
  assert.equal(result.lotStart, 66)
  assert.equal(result.lotEnd, 70)
})

test('non-contiguous lots are grouped without filling gaps', () => {
  const lotNumbers = ['1', '2', '3', '4', '10', '11', '12']

  assert.equal(getLotsLabel(1, 12, lotNumbers), 'Lots 1–4, 10–12')

  const values = calendarEventSchema.parse({
    ...validActivity,
    lotStart: '1',
    lotEnd: '12',
    lotNumbers,
    lotIds: [601, 602, 603, 604, 610, 611, 612],
  })
  const events = createProductionCalendarEvents(values, 'production-discrete-lots', 124)

  assert.equal(events[0].title, 'EXT FRAMES • Lots 1–4, 10–12')
  assert.deepEqual(events[0].extendedProps.lotNumbers, lotNumbers)
})

test('production activity requires one valid date for EXT, DM and HW', () => {
  const result = calendarEventSchema.safeParse({
    ...validActivity,
    extDate: '10/08/2026',
  })

  assert.equal(result.success, false)
  assert.equal(result.error.issues[0].path[0], 'extDate')
})

test('production dates default to Tentative when no date type is selected', () => {
  const result = calendarEventSchema.parse({
    ...validActivity,
    extDateOwner: '',
    dmDateOwner: '',
    hwDateOwner: '',
  })

  assert.equal(result.extDateOwner, 'TENTATIVE')
  assert.equal(result.dmDateOwner, 'TENTATIVE')
  assert.equal(result.hwDateOwner, 'TENTATIVE')
})

test('production dates reject unsupported date types', () => {
  const unsupportedOwner = calendarEventSchema.safeParse({
    ...validActivity,
    dmDateOwner: 'CREW',
  })

  assert.equal(unsupportedOwner.success, false)
  assert.equal(unsupportedOwner.error.issues[0].path[0], 'dmDateOwner')
})

test('DM split phase covers every lot of the phase once, with a date per division', () => {
  const result = calendarEventSchema.parse({
    ...validActivity,
    dmSplitPhase: true,
    dmSplitParts: [
      { id: 'a', lotStart: 66, lotEnd: 68, date: '2026-08-11', dateOwner: 'SUPERVISOR' },
      { id: 'b', lotStart: 69, lotEnd: 70, date: '2026-08-13', dateOwner: 'TENTATIVE' },
    ],
  })

  assert.equal(result.dmSplitParts.length, 2)
  assert.equal(result.dmSplitParts[1].date, '2026-08-13')
})

test('EXT install only requires its separate date', () => {
  const result = calendarEventSchema.safeParse({
    ...validActivity,
    extInstallOnly: true,
  })

  assert.equal(result.success, false)
  assert.equal(result.error.issues[0].path[0], 'extInstallDate')
})

test('an install-only date also defaults to Tentative when its date type is empty', () => {
  const result = calendarEventSchema.parse({
    ...validActivity,
    extInstallOnly: true,
    extInstallDate: '2026-08-14',
    extInstallDateOwner: '',
  })

  assert.equal(result.extInstallDateOwner, 'TENTATIVE')
})

test('Hardware lock up requires its separate date', () => {
  const result = calendarEventSchema.safeParse({
    ...validActivity,
    hwLockUp: true,
  })

  assert.equal(result.success, false)
  assert.equal(result.error.issues[0].path[0], 'hwLockUpDate')
})

test('the Hardware lock-up option creates a separate event', () => {
  const values = calendarEventSchema.parse({
    ...validActivity,
    hwLockUp: true,
    hwLockUpDate: '2026-08-14',
    hwLockUpDateOwner: '',
    hwLockUpDateNote: 'Secure the building after installation.',
  })
  const events = createProductionCalendarEvents(values, 'production-lock-up', 127)
  const lockUpEvent = events.find((event) => event.extendedProps.variant === 'lock-up')

  assert.equal(events.length, 4)
  assert.equal(lockUpEvent.title, 'Hardware LOCK UP • Lots 66–70')
  assert.equal(lockUpEvent.start, '2026-08-14')
  assert.equal(lockUpEvent.extendedProps.activityType, 'HW')
  assert.equal(lockUpEvent.extendedProps.dateOwner, 'TENTATIVE')
  assert.equal(lockUpEvent.extendedProps.dateNote, 'Secure the building after installation.')

  const restoredDraft = createDraftFromProductionEvent(lockUpEvent)
  assert.equal(restoredDraft.hwLockUp, true)
  assert.equal(restoredDraft.hwLockUpDate, '2026-08-14')
  assert.equal(restoredDraft.hwLockUpDateOwner, 'TENTATIVE')
})

test('date notes are optional and limited to 100 characters', () => {
  const withoutNotes = calendarEventSchema.parse(validActivity)
  const noteTooLong = calendarEventSchema.safeParse({
    ...validActivity,
    extDateNote: 'x'.repeat(101),
  })

  assert.equal(withoutNotes.extDateNote, '')
  assert.equal(withoutNotes.dmDateNote, '')
  assert.equal(withoutNotes.hwDateNote, '')
  assert.equal(noteTooLong.success, false)
  assert.equal(noteTooLong.error.issues[0].path[0], 'extDateNote')
})

test('saving Production creates the EXT, DM and HW calendar events together', () => {
  const values = calendarEventSchema.parse({
    ...validActivity,
    extDateNote: 'Confirm frame delivery before arrival.',
    dmDateNote: 'Meet the superintendent at lot 66.',
    hwDateNote: 'Tentative pending hardware shipment.',
  })
  const events = createProductionCalendarEvents(values, 'production-test', 123)

  assert.equal(events.length, 3)
  assert.deepEqual(events.map((event) => event.extendedProps.activityType), ['EXT', 'DM', 'HW'])
  assert.deepEqual(events.map((event) => event.start), ['2026-08-10', '2026-08-11', '2026-08-12'])
  assert.deepEqual(
    events.map((event) => event.extendedProps.dateOwner),
    ['SUPERVISOR', 'JOBSITE_SUPERINTENDENT', 'TENTATIVE'],
  )
  assert.deepEqual(
    events.map((event) => event.extendedProps.dateNote),
    [
      'Confirm frame delivery before arrival.',
      'Meet the superintendent at lot 66.',
      'Tentative pending hardware shipment.',
    ],
  )

  const restoredDraft = createDraftFromProductionEvent(events[0])
  assert.equal(restoredDraft.extDateOwner, 'SUPERVISOR')
  assert.equal(restoredDraft.extDateNote, 'Confirm frame delivery before arrival.')
  assert.equal(restoredDraft.dmDateOwner, 'JOBSITE_SUPERINTENDENT')
  assert.equal(restoredDraft.hwDateOwner, 'TENTATIVE')
})

test('the Shutter option on DM creates a separate Shutter event', () => {
  const values = calendarEventSchema.parse({
    ...validActivity,
    dmShutters: true,
    shutterDate: '2026-08-04',
    shutterDateOwner: '',
    shutterDateNote: 'Confirm shutter material.',
  })
  const events = createProductionCalendarEvents(values, 'production-shutter', 125)

  assert.equal(events.length, 4)
  assert.deepEqual(
    events.map((event) => event.extendedProps.activityType),
    ['EXT', 'SHUTTER', 'DM', 'HW'],
  )
  assert.equal(events[1].start, '2026-08-04')
  assert.equal(events[1].extendedProps.dateOwner, 'TENTATIVE')
  assert.equal(events[1].extendedProps.dateNote, 'Confirm shutter material.')

  const restoredDraft = createDraftFromProductionEvent(events[1])
  assert.equal(restoredDraft.dmShutters, true)
  assert.equal(restoredDraft.shutterDate, '2026-08-04')
})

test('moving DM preserves the previous Shutter date in its event history', () => {
  const originalValues = calendarEventSchema.parse({
    ...validActivity,
    dmShutters: true,
    shutterDate: '2026-08-04',
    shutterDateOwner: 'TENTATIVE',
    shutterDateNote: 'Original shutter visit.',
  })
  const previousEvent = createProductionCalendarEvents(
    originalValues,
    'production-shutter-history',
    126,
  )[1]
  const editedValues = calendarEventSchema.parse({
    ...createDraftFromProductionEvent(previousEvent),
    dmDate: '2026-08-18',
    shutterDate: '2026-08-11',
  })
  const valuesWithHistory = recordProductionDateHistory(
    editedValues,
    previousEvent,
    '2026-08-03T18:30:00.000Z',
  )

  assert.deepEqual(valuesWithHistory.shutterDateHistory, [{
    date: '2026-08-04',
    dateOwner: 'TENTATIVE',
    note: 'Original shutter visit.',
    changedAt: '2026-08-03T18:30:00.000Z',
  }])
})

test('editing a date or date type stores its previous date, type and note', () => {
  const originalValues = calendarEventSchema.parse({
    ...validActivity,
    extDateNote: 'Call before delivering frames.',
  })
  const originalEvent = createProductionCalendarEvents(originalValues, 'production-history', 200)[0]
  const editedValues = calendarEventSchema.parse({
    ...createDraftFromProductionEvent(originalEvent),
    extDate: '2026-08-15',
    extDateOwner: 'JOBSITE_SUPERINTENDENT',
    extDateNote: 'New delivery window confirmed.',
  })
  const valuesWithHistory = recordProductionDateHistory(
    editedValues,
    originalEvent,
    '2026-08-09T18:30:00.000Z',
  )
  const editedEvent = createProductionCalendarEvents(valuesWithHistory, 'production-history', 201)[0]

  assert.deepEqual(editedEvent.extendedProps.dateHistory, [{
    date: '2026-08-10',
    dateOwner: 'SUPERVISOR',
    note: 'Call before delivering frames.',
    changedAt: '2026-08-09T18:30:00.000Z',
  }])

  const noteOnlyEdit = calendarEventSchema.parse({
    ...createDraftFromProductionEvent(editedEvent),
    extDateNote: 'The date stayed the same.',
  })
  const noteOnlyHistory = recordProductionDateHistory(
    noteOnlyEdit,
    editedEvent,
    '2026-08-10T18:30:00.000Z',
  )

  assert.equal(noteOnlyHistory.extDateHistory.length, 1)
})

test('EXT follows its color switch and Order Material is yellow, without changing DM or HW', () => {
  assert.equal(getActivityTone('EXT', false), EXT_ALWAYS_YELLOW ? 'ext-order' : 'ext')
  assert.equal(getActivityTone('EXT', true), 'ext-order')
  assert.equal(getActivityTone('DM', true), 'dm')
  assert.equal(getActivityTone('HW', true), 'hw')
  assert.equal(getActivityTone('DM', false, 'baseboard-install'), 'baseboard')
  assert.equal(getActivityTone('DM', false, 'base'), 'dm')
})

test('the Month view shows one line: job, community, phase and building, lots and event', () => {
  const props = {
    jobCode: '1319',
    community: 'El Monte',
    phase: 'Phase 1',
    building: 'Building 2',
    lotStart: 1,
    lotEnd: 9,
    lotNumbers: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    activityType: 'EXT',
    variant: 'base',
  }

  assert.equal(getMonthEventLabel(props), 'El Monte · P1 B2 · (1–9) · EXT')
  assert.equal(
    getMonthEventLabel({ ...props, phase: '1.1', building: 'B', lotNumbers: [4], activityType: 'HW', variant: 'install-only' }),
    'El Monte · P1.1 B · (4) · HW INSTALL ONLY',
  )
})

test('split divisions start without a date or a note', () => {
  const parts = createDefaultSplitParts({ lotStart: 1, lotEnd: 9 }, 'SUPERVISOR')

  assert.deepEqual(parts.map(({ lotStart, lotEnd }) => [lotStart, lotEnd]), [[1, 5], [6, 9]])
  assert.deepEqual(parts.map((part) => [part.date, part.note, part.dateOwner]), [
    ['', '', 'SUPERVISOR'],
    ['', '', 'SUPERVISOR'],
  ])

  // A division added later starts blank too, and is not tied to a saved schedule.
  const withDates = parts.map((part) => ({ ...part, date: '2026-07-21', note: 'x', scheduleId: 9 }))
  const added = addSplitDivision(withDates)
  const newest = added.find((part) => !withDates.some((old) => old.id === part.id))
  assert.equal(newest.date, '')
  assert.equal(newest.note, '')
  assert.equal(newest.scheduleId, undefined)
})

test('saving a split without its dates asks for them', () => {
  const lots = { lotStart: 1, lotEnd: 4, lotNumbers: ['1', '2', '3', '4'], lotIds: [1, 2, 3, 4] }
  const split = createDefaultSplitParts(lots, 'SUPERVISOR')
  const result = calendarEventSchema.safeParse({
    ...validActivity,
    ...lots,
    dmSplitPhase: true,
    dmSplitParts: split,
  })

  assert.equal(result.success, false)
  assert.ok(result.error.issues.some((issue) => issue.message === 'Enter the date of every division.'))

  const filled = calendarEventSchema.safeParse({
    ...validActivity,
    ...lots,
    dmSplitPhase: true,
    dmSplitParts: split.map((part) => ({ ...part, date: '2026-07-21' })),
  })
  assert.equal(filled.success, true)
})

// Job 1301 keeps Lots 11–14 and 21–23 in the same Phase.
const separateGroups = {
  lotStart: 11,
  lotEnd: 23,
  lotNumbers: ['11', '12', '13', '14', '21', '22', '23'],
  lotIds: [11, 12, 13, 14, 21, 22, 23],
}

test('a phase with separate groups of lots starts its split from the real lots', () => {
  const parts = createDefaultSplitParts(separateGroups, 'SUPERVISOR')

  assert.deepEqual(parts.map(({ lotStart, lotEnd }) => [lotStart, lotEnd]), [[11, 14], [21, 23]])

  const added = addSplitDivision(parts, separateGroups.lotNumbers)
  assert.deepEqual(added.map(({ lotStart, lotEnd }) => [lotStart, lotEnd]), [[11, 12], [13, 14], [21, 23]])
})

test('a split can divide a phase with separate groups of lots', () => {
  const split = (parts) => calendarEventSchema.safeParse({
    ...validActivity,
    ...separateGroups,
    dmSplitPhase: true,
    dmSplitParts: parts.map((part, index) => ({
      id: `p${index}`, date: '2026-08-13', dateOwner: 'SUPERVISOR', ...part,
    })),
  })

  assert.equal(split([{ lotStart: 11, lotEnd: 14 }, { lotStart: 21, lotEnd: 23 }]).success, true)
  // The numbers between the groups are not lots, so a range may reach across them.
  assert.equal(split([{ lotStart: 11, lotEnd: 17 }, { lotStart: 18, lotEnd: 23 }]).success, true)
  assert.equal(split([
    { lotStart: 11, lotEnd: 12 },
    { lotStart: 13, lotEnd: 14 },
    { lotStart: 21, lotEnd: 23 },
  ]).success, true)

  const leftOut = split([{ lotStart: 11, lotEnd: 12 }, { lotStart: 21, lotEnd: 23 }])
  assert.equal(leftOut.success, false)
  assert.match(leftOut.error.issues[0].message, /Lots 11–14, 21–23 once/)

  const repeated = split([{ lotStart: 11, lotEnd: 21 }, { lotStart: 14, lotEnd: 23 }])
  assert.equal(repeated.success, false)

  const empty = split([{ lotStart: 11, lotEnd: 23 }, { lotStart: 15, lotEnd: 20 }])
  assert.equal(empty.success, false)
  assert.match(empty.error.issues[0].message, /at least one Lot of the phase/)
})

test('a production activity can be scheduled for a phase without a building', () => {
  const { building: _building, ...withoutBuilding } = validActivity
  const result = calendarEventSchema.safeParse({ ...withoutBuilding })
  assert.equal(result.success, true)
  assert.equal(result.data.building, '')

  const blank = calendarEventSchema.safeParse({ ...validActivity, building: '  ' })
  assert.equal(blank.success, true)
  assert.equal(blank.data.building, '')
})

test('the calendar names a phase with or without its building', () => {
  assert.equal(formatBuilding(''), '')
  assert.equal(formatBuilding(null), '')
  assert.equal(formatBuilding(undefined), '')
  assert.equal(formatBuilding('15'), 'Building 15')
  assert.equal(formatBuilding('Building 15'), 'Building 15')
  assert.equal(formatPhaseBuilding('2', '15'), 'Phase 2 · Building 15')
  assert.equal(formatPhaseBuilding('2', ''), 'Phase 2')
  assert.equal(formatPhaseBuilding('2', '15', ' / '), 'Phase 2 / Building 15')

  const props = { ...validActivity, phase: 'Phase 2', building: '', lotNumbers: [4], lotStart: 4, lotEnd: 4 }
  assert.equal(
    getMonthEventLabel({ ...props, activityType: 'HW', variant: 'install-only' }).includes('B undefined'),
    false,
  )
})

test('DM baseboard install requires its separate date and owner defaults to Tentative', () => {
  const missingDate = calendarEventSchema.safeParse({
    ...validActivity,
    dmBaseboardInstall: true,
  })
  assert.equal(missingDate.success, false)
  assert.equal(missingDate.error.issues[0].path[0], 'dmBaseboardInstallDate')

  const result = calendarEventSchema.parse({
    ...validActivity,
    dmBaseboardInstall: true,
    dmBaseboardInstallDate: '2026-08-20',
    dmBaseboardInstallDateOwner: '',
  })
  assert.equal(result.dmBaseboardInstallDateOwner, 'TENTATIVE')

  // Off by default, like the other extra events.
  assert.equal(calendarEventSchema.parse(validActivity).dmBaseboardInstall, false)
})

test('the DM baseboard install option creates a separate event', () => {
  const values = calendarEventSchema.parse({
    ...validActivity,
    dmBaseboardInstall: true,
    dmBaseboardInstallDate: '2026-08-20',
    dmBaseboardInstallDateOwner: 'SUPERVISOR',
    dmBaseboardInstallDateNote: 'After paint.',
  })
  const events = createProductionCalendarEvents(values, 'production-baseboard', 130)
  const baseboard = events.find((event) => event.extendedProps.variant === 'baseboard-install')

  assert.ok(baseboard)
  assert.equal(baseboard.start, '2026-08-20')
  assert.equal(baseboard.title.startsWith('DM BASEBOARD INSTALL'), true)
  assert.equal(baseboard.extendedProps.activityType, 'DM')
  assert.equal(baseboard.extendedProps.dateOwner, 'SUPERVISOR')
  assert.equal(baseboard.extendedProps.dateNote, 'After paint.')
  assert.deepEqual(baseboard.extendedProps.lotNumbers, values.lotNumbers)
  // The DM event itself is still there, marked as having the extra event.
  const dm = events.find((event) => event.extendedProps.variant === 'base' && event.extendedProps.activityType === 'DM')
  assert.equal(dm.extendedProps.baseboardInstall, true)
  assert.equal(getMonthEventLabel(baseboard.extendedProps).endsWith('DM BASEBOARD INSTALL'), true)

  // Without the option there is no such event.
  const plain = createProductionCalendarEvents(calendarEventSchema.parse(validActivity), 'production-plain', 131)
  assert.equal(plain.some((event) => event.extendedProps.variant === 'baseboard-install'), false)
})

// 12 and 12.1 are different, related Lots: a phase can end (or start) on one.
const decimalLots = {
  lotStart: '12',
  lotEnd: '14.1',
  lotNumbers: ['12', '12.1', '13', '14', '14.1'],
  lotIds: [701, 702, 703, 704, 705],
}

test('a phase whose last Lot has a decimal can be scheduled', () => {
  const values = calendarEventSchema.parse({ ...validActivity, ...decimalLots })

  assert.equal(values.lotStart, 12)
  assert.equal(values.lotEnd, 14.1)

  const events = createProductionCalendarEvents(values, 'production-decimal-lots', 125)
  assert.equal(events[0].title, 'EXT FRAMES • Lots 12, 12.1, 13–14, 14.1')
})

test('a Lot with a decimal is never joined into a range with the whole Lots around it', () => {
  assert.equal(getLotsLabel(12, 13, ['12', '12.1', '13']), 'Lots 12, 12.1, 13')
  assert.equal(getLotsLabel(6.1, 8.1, ['6.1', '7.1', '8.1']), 'Lots 6.1, 7.1, 8.1')
  assert.equal(getLotsLabel(5, 7, ['5', '6', '7']), 'Lots 5–7')
  assert.equal(getLotsLabel(1, 1.1, ['1.1']), 'Lot 1.1')
})

test('a split starts from the real Lots, decimals included', () => {
  const parts = createDefaultSplitParts(decimalLots, 'SUPERVISOR')
  assert.deepEqual(parts.map(({ lotStart, lotEnd }) => [lotStart, lotEnd]), [[12, 13], [14, 14.1]])

  const added = addSplitDivision(parts, decimalLots.lotNumbers)
  assert.deepEqual(added.map(({ lotStart, lotEnd }) => [lotStart, lotEnd]), [[12, 12.1], [13, 13], [14, 14.1]])
})

test('a split can start or end on a Lot with a decimal and still covers every Lot once', () => {
  const split = (parts) => calendarEventSchema.safeParse({
    ...validActivity,
    ...decimalLots,
    dmSplitPhase: true,
    dmSplitParts: parts.map((part, index) => ({
      id: `p${index}`, date: '2026-08-13', dateOwner: 'SUPERVISOR', ...part,
    })),
  })

  assert.equal(split([{ lotStart: '12', lotEnd: '12.1' }, { lotStart: '13', lotEnd: '14.1' }]).success, true)
  // 12 on its own and 12.1 with what follows: related Lots may be split apart.
  assert.equal(split([{ lotStart: '12', lotEnd: '12' }, { lotStart: '12.1', lotEnd: '14.1' }]).success, true)

  // 12.1 is left out.
  const leftOut = split([{ lotStart: '12', lotEnd: '12' }, { lotStart: '13', lotEnd: '14.1' }])
  assert.equal(leftOut.success, false)
  assert.match(leftOut.error.issues[0].message, /Lots 12, 12\.1, 13–14, 14\.1 once/)
})

test('each division of a split saves the Lots between its From and its To, decimals included', () => {
  const values = calendarEventSchema.parse({
    ...validActivity,
    ...decimalLots,
    dmSplitPhase: true,
    dmSplitParts: [
      { id: 'a', lotStart: '12', lotEnd: '12', date: '2026-08-11', dateOwner: 'SUPERVISOR' },
      { id: 'b', lotStart: '12.1', lotEnd: '14.1', date: '2026-08-13', dateOwner: 'TENTATIVE' },
    ],
  })
  const dm = toProductionActivityRpc(values).p_stages.find((stage) => stage.type === 'DM')

  assert.deepEqual(dm.schedules.map((schedule) => schedule.lotIds), [[701], [702, 703, 704, 705]])
})
