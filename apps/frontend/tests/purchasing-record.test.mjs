import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AUTOMATION_SWITCHES,
  SECTIONS,
  attentionItems,
  eventsByDay,
  lineChips,
  runwayDays,
  sectionKey,
  calendarAction,
  describeAlias,
  describeSettingChange,
  describeSuggestion,
  eventCounts,
  differsFromGoogle,
  formatDay,
  formatRunTime,
  gapsByVendor,
  googleNotice,
  invalidRecipients,
  lastReportEmails,
  parseRecipients,
  isSunday,
  pickRuns,
  reviewComparison,
  reviewEntries,
  visibleEvents,
  waitsForReview,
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

// Stage 2: the lines next to what Google shows today.
test('an event with an open review keeps what Google has; a PO number not confirmed does not hold it back', () => {
  const pending = { kind: 'PO_NOT_CONFIRMED', message: '', rows: [4], suggestion: null }
  const otherPhase = { kind: 'PHASE_DIFFERS', message: '', rows: [5], suggestion: null }
  assert.equal(calendarAction(event({ inWindow: true, status: 'MATCHED', review: [] })), 'WRITE')
  assert.equal(calendarAction(event({ inWindow: true, status: 'MATCHED', review: [pending] })), 'WRITE')
  assert.equal(calendarAction(event({ inWindow: true, status: 'MATCHED', review: [otherPhase] })), 'KEEP')
  assert.equal(calendarAction(event({ inWindow: true, status: 'REVIEW', review: [] })), 'KEEP')
  assert.equal(calendarAction(event({ inWindow: false, status: 'MATCHED', review: [] })), 'KEEP')
  assert.equal(waitsForReview(event({ status: 'MISSING', review: [] })), false)
})

test('only the events whose lines differ from Google are listed when asked', () => {
  const result = {
    events: [
      event({ scheduleId: '1', inWindow: true, google: { comparison: 'SAME' } }),
      event({ scheduleId: '2', inWindow: true, google: { comparison: 'DIFFERENT' } }),
      event({ scheduleId: '3', inWindow: true, google: { comparison: 'GOOGLE_ONLY' } }),
      event({ scheduleId: '4', inWindow: true }),
    ],
  }
  assert.deepEqual(visibleEvents(result, { onlyDiffering: true }).map((item) => item.scheduleId), ['2', '3'])
  assert.equal(visibleEvents(result).length, 4)
  assert.equal(differsFromGoogle(result.events[3]), false)
})

test('the Google notice says who writes the lines and how they compare', () => {
  assert.equal(googleNotice(undefined), null)
  const counts = { SAME: 8, DIFFERENT: 2, APP_ONLY: 1, GOOGLE_ONLY: 5, NONE: 2, NOT_IN_GOOGLE: 0 }
  const off = googleNotice({ status: 'READ', writesEnabled: false, counts })
  assert.equal(off.severity, 'info')
  assert.match(off.text, /Calendar writes are off/)
  assert.match(off.text, /8 the same, 8 different, 2 with no lines/)
  assert.match(googleNotice({ status: 'READ', writesEnabled: true, counts }).text, /The app writes/)
  const failed = googleNotice({ status: 'UNAVAILABLE', writesEnabled: false, error: 'Google Calendar could not be read. Try again later.', counts: {} })
  assert.equal(failed.severity, 'warning')
  assert.match(failed.text, /not compared/)
  assert.match(googleNotice({ status: 'NOT_CONNECTED', writesEnabled: false, counts: {} }).text, /not connected/)
})

// Stage 3: the purchasing reports by email.
test('recipients are read one per line, also split by commas or semicolons, without repeats', () => {
  assert.deepEqual(
    parseRecipients(' Purchasing@Example.com\noffice@example.com, purchasing@example.com;\n\n'),
    ['purchasing@example.com', 'office@example.com'],
  )
  assert.deepEqual(parseRecipients(''), [])
  assert.deepEqual(invalidRecipients(['purchasing@example.com', 'not an email', 'a@b', 'x@y.z']), ['not an email', 'a@b'])
})

test('the last real email of each report that day, test copies left out', () => {
  const emails = [
    { kind: 'TEST', report_key: 'lateMaterial', report_date: '2026-12-16', status: 'SENT' },
    { kind: 'REPORT', report_key: 'lateMaterial', report_date: '2026-12-16', status: 'FAILED' },
    { kind: 'REPORT', report_key: 'lateMaterial', report_date: '2026-12-16', status: 'SENT' },
    { kind: 'REPORT', report_key: 'activeBackOrders', report_date: '2026-12-15', status: 'SENT' },
  ]
  const last = lastReportEmails(emails, '2026-12-16')
  assert.equal(last.lateMaterial.status, 'FAILED')
  assert.equal(last.activeBackOrders, undefined)
  assert.deepEqual(lastReportEmails(null, '2026-12-16'), {})
})

// Stage 4: the PO Check automation.
test('the run time reads as a morning time and each change in words', () => {
  assert.equal(formatRunTime('08:00:00'), '8:00 AM')
  assert.equal(formatRunTime('08:15'), '8:15 AM')
  assert.equal(formatRunTime('12:05'), '12:05 PM')
  assert.equal(formatRunTime(null), '—')
  assert.equal(describeSettingChange({ setting: 'calendar_writes_enabled', new_value: 'true' }), 'Calendar writes on')
  assert.equal(describeSettingChange({ setting: 'report_emails_enabled', new_value: 'false' }), 'Report emails off')
  assert.equal(describeSettingChange({ setting: 'scheduled_run_time', old_value: '08:15', new_value: '08:00' }), 'Run time 8:15 AM → 8:00 AM')
  assert.deepEqual(AUTOMATION_SWITCHES.map((item) => item.key), ['scheduled_runs_enabled', 'calendar_writes_enabled', 'report_emails_enabled'])
})

// The review side by side in the event panel.
test('a review compares the event and its Purchasing Log rows field by field', () => {
  const target = event({
    community: 'SAMPLE PARK 2',
    jobCode: '9001',
    phaseCode: '2',
    building: '4',
    lots: ['19', '20', '21'],
    google: { comparison: 'GOOGLE_ONLY', googleLines: ['INT DOORS - PO# 90098 - VENDOR DATE: 12/29/2026 - REC. DATE: — - NOTE: —'] },
  })
  const record = (po, overrides = {}) => ({
    row: 10,
    poNumber: po,
    jobName: 'SAMPLE PARK',
    jobNumber: '9001-2 B4',
    lots: '19, 20, 21',
    compare: { community: false, job: true, phase: true, building: true, sharedLots: ['19', '20', '21'] },
    ...overrides,
  })
  const comparison = reviewComparison(target, { kind: 'COMMUNITY_DIFFERS', records: [record('90098'), record('90099')] })
  assert.deepEqual(comparison.fields.map((field) => [field.key, field.state]), [['community', 'differs'], ['job', 'same'], ['lots', 'same']])
  assert.equal(comparison.fields[0].sheet, 'SAMPLE PARK')
  assert.equal(comparison.fields[1].event, '9001 · P2 B4')
  assert.deepEqual(comparison.inGoogle, ['90098'])
  assert.deepEqual(comparison.sharedLots, ['19', '20', '21'])

  const otherPhase = reviewComparison(target, {
    kind: 'PHASE_NOT_FOUND',
    records: [record('90100', { jobNumber: '9001-1', compare: { community: true, job: true, phase: false, building: null, sharedLots: ['19'] } })],
  })
  assert.equal(otherPhase.fields[1].state, 'differs')
  assert.equal(otherPhase.fields[0].state, 'same')
  assert.deepEqual(otherPhase.inGoogle, [])
  assert.deepEqual(otherPhase.sharedLots, ['19'])

  assert.equal(reviewComparison(target, { kind: 'PHASE_NOT_FOUND', records: [] }), null)
  assert.equal(reviewComparison({ ...target, google: undefined }, { records: [record('1')] }).inGoogle, null)
})

// The redesigned page: sections, the installation runway and what needs attention.
test('the page section comes from the address, Today when unknown', () => {
  assert.equal(sectionKey('reports'), 'reports')
  assert.equal(sectionKey('nope'), 'today')
  assert.equal(sectionKey(null), 'today')
  assert.deepEqual(SECTIONS.map((section) => section.key), ['today', 'review', 'events', 'reports', 'setup', 'history'])
})

test('the runway has every day of the window with its events counted by how they stand', () => {
  const result = {
    today: '2026-12-16',
    windowEnd: '2026-12-21',
    events: [
      event({ scheduleId: '1', date: '2026-12-16', inWindow: true, status: 'MATCHED', review: [] }),
      event({ scheduleId: '2', date: '2026-12-16', inWindow: true, status: 'REVIEW', review: [{ kind: 'PHASE_NOT_FOUND' }] }),
      event({ scheduleId: '3', date: '2026-12-18', inWindow: true, status: 'MISSING', review: [] }),
      event({ scheduleId: '4', date: '2027-02-01', inWindow: false, status: 'MATCHED', review: [] }),
    ],
  }
  const days = runwayDays(result)
  assert.deepEqual(days.map((day) => day.day), ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21'])
  assert.deepEqual([days[0].ok, days[0].review, days[0].missing], [1, 1, 0])
  assert.equal(days[2].missing, 1)
  assert.equal(days[3].weekend, true)
  assert.equal(days[0].weekday, 'Wed')
  assert.deepEqual(runwayDays(null), [])
})

test('events are grouped by day and their lines read in short', () => {
  const groups = eventsByDay([
    event({ scheduleId: '2', date: '2026-12-18' }),
    event({ scheduleId: '1', date: '2026-12-16' }),
    event({ scheduleId: '3', date: '2026-12-18' }),
  ])
  assert.deepEqual(groups.map((group) => [group.day, group.events.length]), [['2026-12-16', 1], ['2026-12-18', 2]])
  const chips = lineChips(event({ lines: [
    { display: 'HW', poNumber: '90001', status: 'COMPLETE', text: '' },
    { display: 'INT DOORS', poNumber: '90002', status: 'PENDING', text: '' },
  ] }))
  assert.deepEqual(chips.map((chip) => [chip.label, chip.complete]), [['HW 90001', true], ['INT DOORS 90002', false]])
})

test('what needs attention leaves out what is at zero and points to its section', () => {
  const result = {
    events: [
      event({ scheduleId: '1', inWindow: true, google: { comparison: 'DIFFERENT' }, review: [] }),
      event({ scheduleId: '2', inWindow: true, review: [{ kind: 'PHASE_NOT_FOUND', message: '', rows: [1], suggestion: { aliasType: 'PHASE', jobId: '10', phaseId: '20', sheetValue: '9001-1' } }] }),
    ],
    exceptions: { activeBackOrders: [{}, {}], lateMaterial: [], missingRecords: [] },
  }
  const items = attentionItems(result)
  assert.deepEqual(items.map((item) => item.key), ['activeBackOrders', 'review', 'differing'])
  assert.equal(items[0].label, '2 active back orders')
  assert.equal(items[0].report, 'activeBackOrders')
  assert.equal(items[1].label, '1 match to review')
  assert.equal(items[2].filter, 'differing')
  assert.deepEqual(attentionItems(null), [])
})

test('a day picked on the runway shows that day, also beyond the window', () => {
  const result = { events: [event({ scheduleId: '1', date: '2027-02-01', inWindow: false }), event({ scheduleId: '2', date: '2026-12-16', inWindow: true })] }
  assert.deepEqual(visibleEvents(result, { day: '2027-02-01' }).map((item) => item.scheduleId), ['1'])
})
