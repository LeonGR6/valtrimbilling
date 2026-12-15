import assert from 'node:assert/strict'
import test from 'node:test'

import {
  describeAlias,
  describeSuggestion,
  eventCounts,
  formatDay,
  gapsByVendor,
  isSunday,
  pickRuns,
  reviewEntries,
  visibleEvents,
} from '../src/features/purchasing/services/purchasingRecord.js'

// A PO Check result as the purchasing-check function saves it (sample values).
function event(overrides = {}) {
  return {
    scheduleId: '1',
    jobId: '10',
    phaseId: '20',
    date: '2026-12-18',
    title: 'SAMPLE PARK · P4 · (1–3) · DM',
    stageType: 'DM',
    builderName: 'SAMPLE HOMES',
    jobCode: '9001',
    community: 'SAMPLE PARK',
    phaseCode: '4',
    building: '',
    lots: ['1', '2', '3'],
    inWindow: true,
    status: 'MATCHED',
    pos: [{ poNumber: '50001', material: 'INT', vendor: 'Sample Vendor' }],
    lines: [],
    review: [],
    ...overrides,
  }
}

const suggestion = { aliasType: 'PHASE', jobId: '10', phaseId: '21', sheetValue: '9001-1' }

test('formatDay shows the calendar day with its weekday, without a timezone shift', () => {
  assert.equal(formatDay('2026-12-18'), 'Fri 12/18/2026')
  assert.equal(formatDay(null), '—')
  assert.equal(isSunday('2026-12-20'), true)
  assert.equal(isSunday('2026-12-21'), false)
})

test('pickRuns keeps the last finished result and flags a newer failed run', () => {
  const runs = [
    { id: 'a', status: 'SUCCESS', started_at: '2026-12-15T10:00:00Z' },
    { id: 'b', status: 'FAILED', started_at: '2026-12-15T11:00:00Z' },
  ]
  const picked = pickRuns(runs)
  assert.equal(picked.latestSuccess.id, 'a')
  assert.equal(picked.failedAfter.id, 'b')
  assert.equal(pickRuns([]).latestSuccess, null)
})

test('visibleEvents keeps the 21-day window unless the later DM events are asked for', () => {
  const result = { events: [event(), event({ scheduleId: '2', inWindow: false, date: '2027-03-18' })] }
  assert.deepEqual(visibleEvents(result).map((item) => item.scheduleId), ['1'])
  assert.deepEqual(visibleEvents(result, { includeLaterDm: true }).map((item) => item.scheduleId), ['1', '2'])
  assert.equal(eventCounts(result).all, 1)
})

test('visibleEvents searches the event and its POs', () => {
  const result = { events: [event(), event({ scheduleId: '2', community: 'OTHER', title: 'OTHER · P1 · DM', pos: [] })] }
  assert.deepEqual(visibleEvents(result, { search: '50001' }).map((item) => item.scheduleId), ['1'])
  assert.deepEqual(visibleEvents(result, { search: 'other p1' }).map((item) => item.scheduleId), ['2'])
  assert.deepEqual(visibleEvents(result, { status: 'REVIEW' }), [])
})

test('reviewEntries asks once for a correction found on several events', () => {
  const review = [{ kind: 'PHASE_NOT_FOUND', message: 'm', rows: [5], suggestion }]
  const result = {
    events: [
      event({ scheduleId: '1', status: 'REVIEW', review }),
      event({ scheduleId: '2', stageType: 'HW', status: 'REVIEW', review }),
      event({ scheduleId: '3', review: [{ kind: 'PO_NOT_CONFIRMED', message: 'p', rows: [7], suggestion: null }] }),
    ],
  }
  const entries = reviewEntries(result)
  assert.equal(entries.length, 2)
  assert.deepEqual(entries[0].events.map((item) => item.scheduleId), ['1', '2'])
  assert.equal(entries[1].suggestion, null)
})

test('a correction is described in words before it is approved', () => {
  const text = describeSuggestion(suggestion, event({ phaseCode: '1.1' }))
  assert.match(text, /Job # "9001-1" count as SAMPLE PARK · job 9001 phase 1\.1/)
  const community = describeSuggestion({ aliasType: 'COMMUNITY', jobId: '10', phaseId: null, sheetValue: 'SAMPLE' }, event())
  assert.match(community, /rows named "SAMPLE"/)
})

test('describeAlias names the Job, the Phase and the Purchasing Log value', () => {
  assert.deepEqual(
    describeAlias({ alias_type: 'PHASE', job_id: 10, sheet_value: '9001-1', job: { code: '9001', community: 'SAMPLE PARK' }, phase: { code: '1.1', building: null } }),
    { what: 'Job # for a Phase', app: 'SAMPLE PARK · job 9001 · P1.1', sheet: '9001-1' },
  )
  assert.equal(describeAlias({ alias_type: 'COMMUNITY', job_id: 10, sheet_value: 'SAMPLE', job: null }).app, 'Job 10')
})

test('DM gaps are grouped by vendor', () => {
  const groups = gapsByVendor([{ vendor: 'Woodgrain', poNumber: '1' }, { vendor: 'OrePac', poNumber: '2' }, { vendor: 'Woodgrain', poNumber: '3' }])
  assert.deepEqual(groups.map((group) => [group.vendor, group.rows.length]), [['OrePac', 1], ['Woodgrain', 2]])
})
