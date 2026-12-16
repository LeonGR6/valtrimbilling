import { assert, assertEquals } from '@std/assert'
import { backOrdersByPo, parseBackOrderRows, parsePurchasingRows } from './purchasingLog.ts'
import {
  isHwReportExcludedBuilder,
  isPurchasingEvent,
  matchEvent,
  purchasingLine,
  recommendDelivery,
  runPurchasingCheck,
  type PurchasingAlias,
  type PurchasingEvent,
} from './purchasingCheck.ts'

const TODAY = '2026-12-15'

function event(overrides: Partial<PurchasingEvent> = {}): PurchasingEvent {
  return {
    scheduleId: 's1',
    jobId: 'job-1',
    phaseId: 'phase-4',
    stageType: 'HW',
    variant: 'BASE',
    scheduledDate: '2026-12-18',
    title: 'SAMPLE PARK · P4 B8 · (43–48) · HW',
    builderName: 'SAMPLE HOMES',
    jobCode: '9001',
    community: 'SAMPLE PARK',
    phaseCode: '4',
    building: '8',
    lotNumbers: ['43', '44', '45', '46', '47', '48'],
    ...overrides,
  }
}

type RowInput = Partial<Record<'job' | 'jobNumber' | 'lots' | 'po' | 'vendorDate' | 'vendor' | 'material' | 'received' | 'note', string>>

function sheetRow(values: RowInput) {
  return [
    'SAMPLE HOMES', values.job ?? 'SAMPLE PARK', values.jobNumber ?? '9001-4', values.lots ?? '43, 44, 45, 46, 47, 48',
    values.po ?? '50001', '11/1/2026', '11/2/2026', values.vendorDate ?? '12/10/2026', '', '11/3/2026', '',
    values.vendor ?? 'Woodgrain', values.material ?? 'HW', values.received ?? '', '', values.note ?? '',
  ]
}

function records(rows: RowInput[], backOrderRows: string[][] = []) {
  return parsePurchasingRows(rows.map(sheetRow), backOrdersByPo(parseBackOrderRows(backOrderRows)))
}

function matchedPos(target: PurchasingEvent, rows: RowInput[], aliases: PurchasingAlias[] = []) {
  return matchEvent(target, records(rows), aliases).matches.map((match) => match.record.poNumber)
}

Deno.test('only DM, HW and WS events are read', () => {
  assertEquals(isPurchasingEvent('DM', 'BASE'), true)
  assertEquals(isPurchasingEvent('DM', 'INSTALL_ONLY'), true)
  assertEquals(isPurchasingEvent('DM', 'BASEBOARD_INSTALL'), false)
  assertEquals(isPurchasingEvent('HW', 'WEATHERSTRIPPING'), true)
  assertEquals(isPurchasingEvent('HW', 'LOCK_UP'), false)
  assertEquals(isPurchasingEvent('EXT', 'BASE'), false)
})

Deno.test('a matching job, phase, building and lot group is a match', () => {
  assertEquals(matchedPos(event(), [{ po: '50001' }]), ['50001'])
})

Deno.test('the same job with a different phase or building does not match', () => {
  assertEquals(matchedPos(event(), [{ jobNumber: '9001-5' }]), [])
  assertEquals(matchedPos(event(), [{ lots: '43, 44, 45, 46, 47, 48, B9' }]), [])
  assertEquals(matchedPos(event({ phaseCode: '5', building: '14', lotNumbers: ['40', '41'] }), [
    { jobNumber: '9001-5 B15', lots: '40, 41' },
  ]), [])
})

Deno.test('a community name alone never matches', () => {
  assertEquals(matchedPos(event(), [{ jobNumber: '7777-4' }]), [])
})

Deno.test('several POs that split the lot group all match', () => {
  const target = event({ stageType: 'DM', lotNumbers: ['25', '26', '27', '28', '29', '30'] })
  assertEquals(matchedPos(target, [
    { po: '33958', lots: '25-27', material: 'INT' },
    { po: '33951', lots: '28, 29, 30', material: 'INT' },
    { po: '33999', lots: '31-33', material: 'INT' },
  ]), ['33958', '33951'])
})

Deno.test('an event covering part of a larger PO matches it and keeps the PO lot group', () => {
  const target = event({ lotNumbers: ['102', '103', '104'] })
  const { matches } = matchEvent(target, records([{ lots: '102, 103, 104, 105, 108, 109' }]), [])
  assertEquals(matches[0].lotRelation, 'LARGER')
  assertEquals(matches[0].record.lots.raw, '102, 103, 104, 105, 108, 109')
})

Deno.test('a building written after the job number matches the building', () => {
  const target = event({ phaseCode: '5', building: '5', lotNumbers: ['23', '24'] })
  assertEquals(matchedPos(target, [{ jobNumber: '9001-B5', lots: '23, 24' }, { jobNumber: '9001-B4', lots: '23, 24' }]), ['50001'])
})

Deno.test('ADU lots in the log are the app decimal lots', () => {
  const target = event({ lotNumbers: ['12', '12.1'] })
  const { matches } = matchEvent(target, records([{ lots: '12, 12 ADU' }]), [])
  assertEquals(matches[0].lotRelation, 'EXACT')
})

Deno.test('a different community spelling waits for an approved alias', () => {
  const target = event({ community: 'SAMPLE PARK 2' })
  const result = matchEvent(target, records([{ job: 'SAMPLE PARK' }]), [])
  assertEquals(result.matches, [])
  assertEquals(result.review[0].kind, 'COMMUNITY_DIFFERS')
  assertEquals(result.review[0].suggestion, { aliasType: 'COMMUNITY', jobId: 'job-1', phaseId: null, sheetValue: 'SAMPLE PARK' })
  const alias: PurchasingAlias = { id: 'a1', aliasType: 'COMMUNITY', jobId: 'job-1', phaseId: null, sheetValue: 'Sample Park' }
  assertEquals(matchedPos(target, [{ job: 'SAMPLE PARK' }], [alias]), ['50001'])
})

Deno.test("Smith's Landing spellings match without an alias", () => {
  const target = event({ community: "SMITH'S LANDING" })
  assertEquals(matchedPos(target, [{ job: 'SMITH´S LANDING' }]), ['50001'])
})

Deno.test('a sub-phase written as its main phase is suggested, and matches once approved', () => {
  const target = event({ phaseId: 'phase-1-1', phaseCode: '1.1', building: '', lotNumbers: ['17', '17.1', '18', '18.1'] })
  const rows = [{ jobNumber: '9001-1', lots: '17, 17 ADU, 18, 18 ADU' }]
  const result = matchEvent(target, records(rows), [])
  assertEquals(result.review[0].kind, 'PHASE_NOT_FOUND')
  assertEquals(result.review[0].suggestion?.sheetValue, '9001-1')
  const alias: PurchasingAlias = { id: 'a2', aliasType: 'PHASE', jobId: 'job-1', phaseId: 'phase-1-1', sheetValue: '9001-1' }
  assertEquals(matchedPos(target, rows, [alias]), ['50001'])
})

Deno.test('a row naming another phase but holding lots of a matched event holds the event for review', () => {
  const target = event({
    stageType: 'DM',
    phaseId: 'phase-2',
    phaseCode: '2',
    building: '',
    lotNumbers: ['1', '1.1', '2', '2.1', '3', '3.1', '4', '4.1', '5', '5.1'],
  })
  const rows = [
    { po: '50010', jobNumber: '9001-2', lots: '3 ADU, 4, 4 ADU, 5, 5 ADU', material: 'INT' },
    { po: '50011', jobNumber: '9001-1', lots: '1, 1 ADU, 2, 2 ADU, 3', material: 'INT' },
    // Not a door order, so not something a DM event shows.
    { po: '50012', jobNumber: '9001-1', lots: '1, 2', material: 'HW' },
    // Another phase with other lots belongs to another event.
    { po: '50013', jobNumber: '9001-1', lots: '12, 13', material: 'INT' },
  ]
  const result = matchEvent(target, records(rows), [])
  assertEquals(result.matches.map((match) => match.record.poNumber), ['50010'])
  assertEquals(result.review.map((item) => item.kind), ['PHASE_DIFFERS'])
  assertEquals(result.review[0].rows.length, 1)
  assertEquals(result.review[0].suggestion, { aliasType: 'PHASE', jobId: 'job-1', phaseId: 'phase-2', sheetValue: '9001-1' })
  const alias: PurchasingAlias = { id: 'a3', aliasType: 'PHASE', jobId: 'job-1', phaseId: 'phase-2', sheetValue: '9001-1' }
  const approved = matchEvent(target, records(rows), [alias])
  // Once approved, the rows of that job number holding these lots match (the HW row too: matching does not
  // look at the material; only the door orders become lines of a DM event).
  assertEquals(approved.matches.map((match) => match.record.poNumber), ['50010', '50011', '50012'])
  assertEquals(approved.review, [])
})

Deno.test('each review carries its rows, with how every field compares with the event', () => {
  const community = matchEvent(event({ community: 'SAMPLE PARK 2' }), records([{ job: 'SAMPLE PARK', po: '50020' }]), [])
  const [record] = community.review[0].records ?? []
  assertEquals(record.poNumber, '50020')
  assertEquals(record.jobName, 'SAMPLE PARK')
  assertEquals(record.compare, {
    community: false,
    job: true,
    phase: true,
    building: null,
    sharedLots: ['43', '44', '45', '46', '47', '48'],
  })

  const target = event({ phaseId: 'phase-1-1', phaseCode: '1.1', building: '', lotNumbers: ['17', '17.1', '18', '18.1'] })
  const phase = matchEvent(target, records([{ jobNumber: '9001-1', lots: '17, 17 ADU, 18' }]), [])
  const [phaseRecord] = phase.review[0].records ?? []
  assertEquals(phaseRecord.compare.phase, false)
  assertEquals(phaseRecord.compare.job, true)
  assertEquals(phaseRecord.compare.sharedLots, ['17', '17.1', '18'])
})

Deno.test('a job number used under another number is suggested from the community and lots', () => {
  const target = event({ jobCode: '9002', phaseCode: 'M', building: '', lotNumbers: ['274', '275'] })
  const result = matchEvent(target, records([{ jobNumber: '9003-M', lots: '274-277' }]), [])
  assertEquals(result.review[0].kind, 'JOB_NOT_FOUND')
  assertEquals(result.review[0].suggestion?.sheetValue, '9003-M')
})

Deno.test('purchasing lines follow the Calendar format', () => {
  const [pending, complete] = records([
    { po: '34036', material: 'INT', vendorDate: '12/17/2026' },
    { po: '34014', material: 'INT', vendorDate: '12/8/2026', received: '12/8/2026', note: 'C' },
  ])
  assertEquals(purchasingLine('INT DOORS', pending), 'INT DOORS - PO# 34036 - VENDOR DATE: 12/17/2026 - REC. DATE: — - NOTE: —')
  assertEquals(purchasingLine('INT DOORS', complete), '✓ INT DOORS - PO# 34014 - VENDOR DATE: 12/8/2026 - REC. DATE: 12/8/2026 - NOTE: C')
})

Deno.test('Woodgrain is recommended on a Tuesday or Thursday about a week before the DM', () => {
  const recommendation = recommendDelivery({ vendor: 'Woodgrain', dmDate: '2027-03-18', vendorDate: '2027-02-11', today: TODAY })
  assertEquals(recommendation?.date, '2027-03-11')
  assert([2, 4].includes(new Date('2027-03-11T00:00:00Z').getUTCDay()))
})

Deno.test('Woodgrain is not moved with fewer than four business days to the existing Vendor Date', () => {
  const recommendation = recommendDelivery({ vendor: 'WOODGRAIN', dmDate: '2027-01-20', vendorDate: '2026-12-18', today: TODAY })
  assertEquals(recommendation?.doNotMove, true)
  assertEquals(recommendation?.label, 'DO NOT MOVE — fewer than 4 business days to existing Vendor Date')
})

Deno.test('OrePac is seven days before the DM, the business day before when that is a holiday', () => {
  assertEquals(recommendDelivery({ vendor: 'OrePac Building Products', dmDate: '2027-02-10', vendorDate: '2027-01-20', today: TODAY })?.date, '2027-02-03')
  const christmas = recommendDelivery({ vendor: 'OREPAC', dmDate: '2027-01-01', vendorDate: '2026-12-10', today: TODAY })
  assertEquals(christmas?.date, '2026-12-24')
  assert(christmas?.pendingRule)
  assertEquals(recommendDelivery({ vendor: 'Pamex Inc.', dmDate: '2027-02-10', vendorDate: '2027-01-20', today: TODAY }), null)
})

Deno.test('KB Home Inland Empire, KB Home Los Angeles and Olson leave only the HW reports', () => {
  assertEquals(isHwReportExcludedBuilder('KB HOMES INLAND EMPIRE'), true)
  assertEquals(isHwReportExcludedBuilder('KB HOME IE'), true)
  assertEquals(isHwReportExcludedBuilder('KB Home Los Angeles'), true)
  assertEquals(isHwReportExcludedBuilder('The Olson Company'), true)
  assertEquals(isHwReportExcludedBuilder('KB HOMES'), false)
})

function check(events: PurchasingEvent[], rows: RowInput[], backOrderRows: string[][] = []) {
  return runPurchasingCheck({ today: TODAY, events, records: records(rows, backOrderRows), aliases: [] })
}

Deno.test('DM gap of 14 days is reported and 13 days is not', () => {
  const dm = event({ stageType: 'DM', scheduledDate: '2027-01-29' })
  const result = check([dm], [
    { po: '60014', material: 'INT', vendorDate: '1/15/2027' },
    { po: '60013', material: 'INT', vendorDate: '1/16/2027' },
  ])
  assertEquals(result.exceptions.dmVendorDateGaps.map((gap) => [gap.poNumber, gap.daysBeforeDm]), [['60014', 14]])
})

Deno.test('DM gaps reach DM events beyond the 21-day window', () => {
  const dm = event({ stageType: 'DM', scheduledDate: '2027-03-18' })
  const result = check([dm], [{ po: '34175', material: 'INT', vendorDate: '2/11/2027' }])
  assertEquals(result.exceptions.dmVendorDateGaps[0].daysBeforeDm, 35)
  assertEquals(result.events[0].inWindow, false)
})

Deno.test('completed POs are left out of the gap report unless a back order is active', () => {
  const dm = event({ stageType: 'DM', scheduledDate: '2027-01-29' })
  const result = check([dm], [{ po: '60020', material: 'INT', vendorDate: '1/4/2027', note: 'C' }])
  assertEquals(result.exceptions.dmVendorDateGaps, [])
})

Deno.test('an invalid Vendor Date is reported with its original value', () => {
  const result = check([event()], [{ vendorDate: 'WILL CALL' }])
  assertEquals(result.exceptions.missingVendorDates[0].vendorDate, 'WILL CALL')
  assertEquals(result.events[0].lines[0].text.includes('VENDOR DATE: —'), true)
})

Deno.test('possible late POs are 1 or 2 days before an event within 7 days', () => {
  const soon = event({ scheduledDate: '2026-12-18' })
  const later = event({ scheduleId: 's2', scheduledDate: '2026-12-28' })
  const result = check([soon, later], [
    { po: '80001', vendorDate: '12/17/2026' },
    { po: '80002', vendorDate: '12/16/2026' },
    { po: '80003', vendorDate: '12/15/2026' },
    { po: '80004', vendorDate: '12/26/2026' },
  ])
  assertEquals(result.exceptions.possibleLatePos.map((item) => [item.scheduleId, item.poNumber, item.days]), [
    ['s1', '80001', 1],
    ['s1', '80002', 2],
  ])
})

Deno.test('late material: after the event, or overdue and not received', () => {
  const result = check([event({ scheduledDate: '2026-12-18' })], [
    { po: '70001', vendorDate: '12/12/2026' },
    { po: '70002', vendorDate: '12/12/2026', received: '12/12/2026' },
  ])
  assertEquals(result.exceptions.lateMaterial.map((item) => [item.poNumber, item.issue, item.days]), [['70001', 'OVERDUE_DELIVERY', 3]])
  const late = check([event({ scheduledDate: '2026-12-18' })], [{ po: '70003', vendorDate: '12/21/2026' }])
  assertEquals(late.exceptions.lateMaterial.map((item) => [item.issue, item.days]), [['LATE_FOR_INSTALLATION', 3]])
})

Deno.test('a back order of another material still appears in Active Back Orders but not in the DM lines', () => {
  const dm = event({ stageType: 'DM' })
  const result = check([dm], [
    { po: '33958', material: 'INT', note: 'C', received: '12/1/2026' },
    { po: '33955', material: 'HW', note: 'C 10/26/2026', received: '10/14/2026' },
  ], [
    ['SAMPLE PARK', '9001-4', '33955', '10/14/2026', 'Sample Vendor', 'HINGES', '10/20/2026', 'C', 'LEVERS', '', 'BO'],
  ])
  assertEquals(result.events[0].lines.map((line) => line.text), [
    '✓ INT DOORS - PO# 33958 - VENDOR DATE: 12/10/2026 - REC. DATE: 12/1/2026 - NOTE: C',
  ])
  assertEquals(result.exceptions.activeBackOrders.map((item) => [item.poNumber, item.missingItem, item.backOrderStatus]), [
    ['33955', 'HINGES', 'C'],
    ['33955', 'LEVERS', 'BO'],
  ])
})

Deno.test('a record of another material means the job is not missing from the log', () => {
  const result = check([event()], [{ material: 'INT' }])
  assertEquals(result.exceptions.missingRecords, [])
  assertEquals(result.events[0].lines, [])
  const missing = check([event()], [{ jobNumber: '9001-6', lots: '60-62' }])
  assertEquals(missing.exceptions.missingRecords.length, 1)
})

Deno.test('excluded builders keep their notes and back orders but leave the HW reports', () => {
  const result = check([event({ builderName: 'KB HOMES INLAND EMPIRE' })], [{ vendorDate: 'X' }])
  assertEquals(result.exceptions.missingVendorDates, [])
  assertEquals(result.events[0].lines.length, 1)
})

Deno.test('one line per PO and material, and no line for a missing EXT PO', () => {
  const dm = event({ stageType: 'DM' })
  const result = check([dm], [
    { po: '34036', material: 'INT' },
    { po: '34036', material: 'INT' },
    { po: 'PENDING', material: 'EXT' },
  ])
  assertEquals(result.events[0].lines.map((line) => line.poNumber), ['34036'])
  assertEquals(result.events[0].review.map((item) => item.kind), ['PO_NOT_CONFIRMED'])
})

Deno.test('the same input gives the same result', () => {
  const rows = [{ po: '90001' }, { po: '90002', material: 'BATH ACC' }]
  assertEquals(check([event()], rows), check([event()], rows))
})

Deno.test('a PO whose lots are mostly another event of the job is not taken: the event waits for review', () => {
  const p2 = event({
    scheduleId: 'p2',
    stageType: 'DM',
    phaseId: 'phase-2',
    phaseCode: '2',
    building: '',
    lotNumbers: ['1', '1.1', '2', '2.1', '3'],
  })
  const p21 = event({
    scheduleId: 'p21',
    stageType: 'DM',
    phaseId: 'phase-2-1',
    phaseCode: '2.1',
    building: '',
    lotNumbers: ['9', '9.1', '10', '10.1', '11', '11.1'],
  })
  // "1 ADU" is the only lot this PO shares with Phase 2; the other five are Phase 2.1's.
  const result = check([p2, p21], [
    { po: '50030', jobNumber: '9001-2', lots: '1, 1 ADU, 2, 2 ADU, 3', material: 'INT' },
    { po: '50031', jobNumber: '9001-2', lots: '9, 10, 10 ADU, 11, 1 ADU, 9 ADU', material: 'INT' },
  ])
  const phase2 = result.events.find((item) => item.scheduleId === 'p2')!
  assertEquals(phase2.pos.map((po) => po.poNumber), ['50030'])
  assertEquals(phase2.status, 'MATCHED')
  const elsewhere = phase2.review.find((item) => item.kind === 'LOTS_ELSEWHERE')!
  assertEquals(elsewhere.records?.map((record) => record.poNumber), ['50031'])
  assert(elsewhere.message.includes('PO 50031 has 1 of its 6 lots in this event and 5 in'))
})

Deno.test('a PO that covers this event and more, or lies within it, is still taken', () => {
  const a = event({ scheduleId: 'a', stageType: 'DM', lotNumbers: ['43', '44', '45'] })
  const b = event({ scheduleId: 'b', stageType: 'DM', lotNumbers: ['46', '47', '48'] })
  const result = check([a, b], [{ po: '50040', lots: '43, 44, 45, 46, 47, 48', material: 'INT' }])
  for (const item of result.events) {
    assertEquals(item.pos.map((po) => po.poNumber), ['50040'], item.scheduleId)
    assertEquals(item.review, [], item.scheduleId)
  }
})
