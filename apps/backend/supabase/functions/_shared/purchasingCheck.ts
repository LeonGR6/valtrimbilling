// The Purchasing Control (PO Check) rules engine: matches the scheduled DM, HW and WS events with the
// Purchasing Log, works out each PO's status, the exceptions the purchasing reports list, the recommended
// delivery dates and the purchasing lines each Calendar event should show.
//
// Deterministic and side-effect free: the same events, aliases, spreadsheet and date give the same result.
// It never writes anything; stage 1 only previews what later stages will write and send.

import {
  addDays,
  businessDaysAfter,
  daysBetween,
  formatUsDate,
  isBusinessDay,
  isFederalHoliday,
  weekday,
} from './purchasingDates.ts'
import {
  communityNames,
  dmMaterialDisplay,
  hwMaterialDisplay,
  lotKey,
  normalizeBuilding,
  normalizeName,
  normalizePhase,
  type MaterialDisplay,
  type PoStatus,
  type PurchasingRecord,
} from './purchasingLog.ts'

export const WINDOW_DAYS = 21
export const POSSIBLE_LATE_WINDOW_DAYS = 7
export const DM_GAP_MIN_DAYS = 14
export const RECOMMENDED_LEAD_DAYS = 7
export const MIN_BUSINESS_DAYS_TO_MOVE = 4

export interface PurchasingEvent {
  scheduleId: string
  jobId: string
  phaseId: string
  stageType: 'DM' | 'HW'
  variant: string
  scheduledDate: string
  title: string
  builderName: string
  jobCode: string
  community: string
  phaseCode: string
  building: string
  lotNumbers: string[]
}

export interface PurchasingAlias {
  id: string
  aliasType: 'COMMUNITY' | 'PHASE'
  jobId: string
  phaseId: string | null
  sheetValue: string
}

/** Events the PO Check reads: DM (not the Baseboard install) and HW (with Weatherstripping, not Lock up). */
export function isPurchasingEvent(stageType: string, variant: string): boolean {
  if (stageType === 'DM') return variant !== 'BASEBOARD_INSTALL'
  if (stageType === 'HW') return variant !== 'LOCK_UP'
  return false
}

/** Builders left out of the normal HW/WS exception reports (never out of DM, notes or back orders). */
export function isHwReportExcludedBuilder(builderName: string): boolean {
  const name = normalizeName(builderName)
  return /^KB HOMES? (?:INLAND EMPIRE|IE|LOS ANGELES|LA)\b/u.test(name) || /\bOLSON\b/u.test(name)
}

// ---------------------------------------------------------------------------------------------------------
// Matching

export type LotRelation = 'EXACT' | 'SPLIT' | 'LARGER' | 'OVERLAP' | 'WHOLE_GROUP' | 'NONE'
export type MatchBasis = 'PHASE' | 'BUILDING' | 'JOB' | 'ALIAS'

export interface EventMatch {
  record: PurchasingRecord
  basis: MatchBasis
  lotRelation: LotRelation
  aliasId: string | null
}

export type ReviewKind =
  | 'PHASE_NOT_FOUND'
  | 'PHASE_DIFFERS'
  | 'LOTS_ELSEWHERE'
  | 'JOB_NOT_FOUND'
  | 'COMMUNITY_DIFFERS'
  | 'UNREAD_JOB_NUMBER'
  | 'PO_NOT_CONFIRMED'

/** One Purchasing Log row of a review, with how each of its fields compares with the event. */
export interface ReviewRecord {
  row: number
  poNumber: string
  poConfirmed: boolean
  jobName: string
  jobNumber: string
  lots: string
  material: string
  vendor: string
  vendorDate: string
  status: PoStatus
  /** The line category the row gives this event (INT DOORS, HW...); null for a material it does not show. */
  display: MaterialDisplay | null
  compare: {
    /** Same community name (or an approved community correction). */
    community: boolean
    /** Same job number (its digits). */
    job: boolean
    /** Same phase; null when the row names no phase. */
    phase: boolean | null
    /** Same building; null when the row or the event names none. */
    building: boolean | null
    /** The event's lots the row also holds, as the app writes them ("12.1"). */
    sharedLots: string[]
  }
}

export interface ReviewItem {
  kind: ReviewKind
  message: string
  rows: number[]
  suggestion: { aliasType: 'COMMUNITY' | 'PHASE'; jobId: string; phaseId: string | null; sheetValue: string } | null
  /** The rows behind the review (at most 20), for the side-by-side comparison. */
  records?: ReviewRecord[]
}

const REVIEW_RECORD_LIMIT = 20

function eventLotSet(event: PurchasingEvent) {
  return new Set(event.lotNumbers.map((lot) => lotKey(lot) ?? lot.trim().toUpperCase()))
}

export function lotRelation(eventLots: Set<string>, record: PurchasingRecord): LotRelation {
  if (record.lots.wholeGroup || eventLots.size === 0) return 'WHOLE_GROUP'
  const rowLots = new Set(record.lots.lots)
  const shared = [...rowLots].filter((lot) => eventLots.has(lot)).length
  if (shared === 0) return 'NONE'
  if (shared === rowLots.size && shared === eventLots.size) return 'EXACT'
  if (shared === rowLots.size) return 'SPLIT'
  if (shared === eventLots.size) return 'LARGER'
  return 'OVERLAP'
}

function jobBase(code: string) {
  return code.trim().match(/^\d+/u)?.[0] ?? code.trim()
}

function rowBuildings(record: PurchasingRecord) {
  return [...record.jobNumber.buildings, ...record.lots.buildings.filter((value) => !value.includes('-'))]
}

function sameSheetValue(a: string, b: string) {
  return a.replace(/\s+/gu, '').toUpperCase() === b.replace(/\s+/gu, '').toUpperCase()
}

interface Candidate {
  record: PurchasingRecord
  basis: MatchBasis
  relation: LotRelation
  aliasId: string | null
}

/**
 * Whether one Purchasing Log row belongs to an event's group, before the community check:
 * same job number and phase (or building), lots in common, never a different phase or building.
 */
function candidate(event: PurchasingEvent, record: PurchasingRecord, aliases: PurchasingAlias[]): Candidate | null {
  const relation = lotRelation(eventLotSet(event), record)
  const alias = aliases.find((item) =>
    item.aliasType === 'PHASE' && item.phaseId === event.phaseId && sameSheetValue(item.sheetValue, record.jobNumber.raw)
  )
  if (alias) {
    return relation === 'NONE' ? null : { record, basis: 'ALIAS', relation, aliasId: alias.id }
  }
  const job = record.jobNumber
  if (!job.ok || job.base !== jobBase(event.jobCode)) return null

  const building = normalizeBuilding(event.building)
  const buildings = rowBuildings(record)
  if (building && buildings.length && !buildings.includes(building)) return null

  let basis: MatchBasis
  if (job.phases.length) {
    if (!job.phases.includes(normalizePhase(event.phaseCode))) return null
    basis = 'PHASE'
  } else if (job.buildings.length) {
    if (!building) return null
    basis = 'BUILDING'
  } else {
    // A row with the job number alone ("1247") only belongs to the event through its lots.
    if (relation === 'WHOLE_GROUP') return null
    basis = 'JOB'
  }
  if (relation === 'NONE') return null
  return { record, basis, relation, aliasId: null }
}

function reviewRecords(event: PurchasingEvent, records: PurchasingRecord[], aliases: PurchasingAlias[]): ReviewRecord[] {
  const eventLots = eventLotSet(event)
  const eventPhase = normalizePhase(event.phaseCode)
  const building = normalizeBuilding(event.building)
  const shown = (record: PurchasingRecord) => (materialDisplay(event, record.material) ? 0 : 1)
  const ordered = [...records].sort((a, b) => shown(a) - shown(b) || a.row - b.row)
  return ordered.slice(0, REVIEW_RECORD_LIMIT).map((record) => {
    const buildings = rowBuildings(record)
    return {
      row: record.row,
      poNumber: record.poNumber,
      poConfirmed: record.poConfirmed,
      jobName: record.jobName,
      jobNumber: record.jobNumber.raw,
      lots: record.lots.raw,
      material: record.material,
      vendor: record.vendor,
      vendorDate: record.vendorDate.raw,
      status: record.status,
      display: materialDisplay(event, record.material),
      compare: {
        community: communityMatches(event, record, aliases),
        job: record.jobNumber.ok && record.jobNumber.base === jobBase(event.jobCode),
        phase: record.jobNumber.phases.length ? record.jobNumber.phases.includes(eventPhase) : null,
        building: building && buildings.length ? buildings.includes(building) : null,
        sharedLots: record.lots.lots.filter((lot) => eventLots.has(lot)),
      },
    }
  })
}

function communityMatches(event: PurchasingEvent, record: PurchasingRecord, aliases: PurchasingAlias[]) {
  const names = communityNames(record.jobName)
  if (names.includes(normalizeName(event.community))) return true
  return aliases.some((alias) =>
    alias.aliasType === 'COMMUNITY' && alias.jobId === event.jobId && names.includes(normalizeName(alias.sheetValue))
  )
}

function mostCommon(values: string[]) {
  const counts = new Map<string, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? ''
}

export interface EventMatchResult {
  matches: EventMatch[]
  review: ReviewItem[]
}

export function indexRecordsByBase(records: readonly PurchasingRecord[]) {
  const byBase = new Map<string, PurchasingRecord[]>()
  for (const record of records) {
    const list = byBase.get(record.jobNumber.base) ?? []
    list.push(record)
    byBase.set(record.jobNumber.base, list)
  }
  return byBase
}

export function matchEvent(
  event: PurchasingEvent,
  records: readonly PurchasingRecord[],
  aliases: PurchasingAlias[],
  byBase = indexRecordsByBase(records),
): EventMatchResult {
  const eventAliases = aliases.filter((alias) => alias.jobId === event.jobId)
  const phaseAliases = eventAliases.filter((alias) => alias.aliasType === 'PHASE' && alias.phaseId === event.phaseId)
  const base = jobBase(event.jobCode)
  const pool = new Set(byBase.get(base) ?? [])
  if (phaseAliases.length) {
    for (const record of records) {
      if (phaseAliases.some((alias) => sameSheetValue(alias.sheetValue, record.jobNumber.raw))) pool.add(record)
    }
  }

  const matches: EventMatch[] = []
  const review: ReviewItem[] = []
  const communityMisses: PurchasingRecord[] = []
  for (const record of pool) {
    const found = candidate(event, record, eventAliases)
    if (!found) continue
    if (found.basis !== 'ALIAS' && !communityMatches(event, record, eventAliases)) {
      communityMisses.push(record)
      continue
    }
    matches.push({ record, basis: found.basis, lotRelation: found.relation, aliasId: found.aliasId })
  }

  if (communityMisses.length) {
    const sheetName = mostCommon(communityMisses.map((record) => record.jobName))
    review.push({
      kind: 'COMMUNITY_DIFFERS',
      message: `The Purchasing Log calls this community "${sheetName}"; the app calls it "${event.community}".`,
      rows: communityMisses.map((record) => record.row),
      suggestion: { aliasType: 'COMMUNITY', jobId: event.jobId, phaseId: null, sheetValue: sheetName },
      records: reviewRecords(event, communityMisses, eventAliases),
    })
  }

  if (!matches.length && !communityMisses.length) {
    const eventLots = eventLotSet(event)
    const overlaps = (record: PurchasingRecord) => {
      const relation = lotRelation(eventLots, record)
      return relation !== 'NONE' && relation !== 'WHOLE_GROUP'
    }
    const sameJob = [...(byBase.get(base) ?? [])].filter(overlaps)
    const unread = sameJob.filter((record) => !record.jobNumber.ok)
    const otherPhase = sameJob.filter((record) => record.jobNumber.ok)
    if (otherPhase.length) {
      const jobNumber = mostCommon(otherPhase.map((record) => record.jobNumber.raw))
      review.push({
        kind: 'PHASE_NOT_FOUND',
        message: `No row has job ${base} phase ${event.phaseCode}${event.building ? ` building ${event.building}` : ''}; ` +
          `rows for "${jobNumber}" share its lots.`,
        rows: otherPhase.map((record) => record.row),
        suggestion: { aliasType: 'PHASE', jobId: event.jobId, phaseId: event.phaseId, sheetValue: jobNumber },
        records: reviewRecords(event, otherPhase, eventAliases),
      })
    } else if (unread.length) {
      const jobNumber = mostCommon(unread.map((record) => record.jobNumber.raw))
      review.push({
        kind: 'UNREAD_JOB_NUMBER',
        message: `Rows with job number "${jobNumber}" share this event's lots, but that job number cannot be read with certainty.`,
        rows: unread.map((record) => record.row),
        suggestion: { aliasType: 'PHASE', jobId: event.jobId, phaseId: event.phaseId, sheetValue: jobNumber },
        records: reviewRecords(event, unread, eventAliases),
      })
    } else if (!(byBase.get(base) ?? []).length) {
      const community = normalizeName(event.community)
      const sameName = records.filter((record) =>
        communityNames(record.jobName).includes(community) && record.jobNumber.raw && overlaps(record)
      )
      if (sameName.length) {
        const jobNumber = mostCommon(sameName.map((record) => record.jobNumber.raw))
        review.push({
          kind: 'JOB_NOT_FOUND',
          message: `No row has job ${base}; rows for ${event.community} with job number "${jobNumber}" share its lots.`,
          rows: sameName.map((record) => record.row),
          suggestion: { aliasType: 'PHASE', jobId: event.jobId, phaseId: event.phaseId, sheetValue: jobNumber },
          records: reviewRecords(event, sameName, eventAliases),
        })
      }
    }
  }

  // Rows of the same job that name another phase but hold this event's lots, for a material this event
  // shows ("1329-1" with Lots 1-3, which the app has in Phase 2). They are not taken on their own: the event
  // waits for review, so its lines are never written without them, and an approved correction (lots still
  // have to match) takes them from then on. When nothing matched, PHASE_NOT_FOUND above already says it.
  if (matches.length) {
    const matched = new Set(matches.map((match) => match.record))
    const eventLots = eventLotSet(event)
    const eventPhase = normalizePhase(event.phaseCode)
    const otherPhase = [...(byBase.get(base) ?? [])].filter((record) => {
      if (matched.has(record) || !record.jobNumber.ok || !record.jobNumber.phases.length) return false
      if (record.jobNumber.phases.includes(eventPhase) || record.status === 'CANCELLED') return false
      if (!materialDisplay(event, record.material)) return false
      const relation = lotRelation(eventLots, record)
      return relation !== 'NONE' && relation !== 'WHOLE_GROUP' && communityMatches(event, record, eventAliases)
    })
    if (otherPhase.length) {
      const jobNumber = mostCommon(otherPhase.map((record) => record.jobNumber.raw))
      review.push({
        kind: 'PHASE_DIFFERS',
        message: `Rows for "${jobNumber}" name another phase but hold lots of this event ` +
          `(PO ${otherPhase.map((record) => record.poNumber || 'blank').join(', ')}).`,
        rows: otherPhase.map((record) => record.row),
        suggestion: { aliasType: 'PHASE', jobId: event.jobId, phaseId: event.phaseId, sheetValue: jobNumber },
        records: reviewRecords(event, otherPhase, eventAliases),
      })
    }
  }

  const unconfirmed = matches.filter((match) => !match.record.poConfirmed)
  if (unconfirmed.length) {
    review.push({
      kind: 'PO_NOT_CONFIRMED',
      message: `PO number not confirmed yet: ${unconfirmed.map((match) => `"${match.record.poNumber || 'blank'}" (${match.record.material})`).join(', ')}.`,
      rows: unconfirmed.map((match) => match.record.row),
      suggestion: null,
      records: reviewRecords(event, unconfirmed.map((match) => match.record), eventAliases),
    })
  }

  matches.sort((a, b) => a.record.row - b.record.row)
  return { matches, review }
}

// ---------------------------------------------------------------------------------------------------------
// Calendar purchasing lines

export function materialDisplay(event: Pick<PurchasingEvent, 'stageType'>, material: string): MaterialDisplay | null {
  return event.stageType === 'DM' ? dmMaterialDisplay(material) : hwMaterialDisplay(material)
}

const DISPLAY_ORDER: MaterialDisplay[] = [
  'INT DOORS',
  'EXT DOORS',
  'EXT + INT DOORS',
  'HW',
  'HW / BATH ACC',
  'MEDICINE CABINETS',
]

function dateText(value: PurchasingRecord['vendorDate']) {
  return value.kind === 'date' ? formatUsDate(value.date) : '—'
}

/** One line per applicable PO/material: "✓ INT DOORS - PO# 34014 - VENDOR DATE: 12/8/2026 - REC. DATE: 12/8/2026 - NOTE: C". */
export function purchasingLine(display: MaterialDisplay, record: PurchasingRecord): string {
  const check = record.status === 'COMPLETE' ? '✓ ' : ''
  return `${check}${display} - PO# ${record.poNumber} - VENDOR DATE: ${dateText(record.vendorDate)} - ` +
    `REC. DATE: ${dateText(record.receivedDate)} - NOTE: ${record.note || '—'}`
}

export interface EventLine {
  display: MaterialDisplay
  poNumber: string
  status: PoStatus
  text: string
}

export function eventLines(event: PurchasingEvent, matches: readonly EventMatch[]): EventLine[] {
  const lines = new Map<string, EventLine>()
  for (const { record } of matches) {
    const display = materialDisplay(event, record.material)
    if (!display || !record.poConfirmed || record.status === 'CANCELLED') continue
    const key = `${record.poNumber}|${display}`
    if (lines.has(key)) continue
    lines.set(key, { display, poNumber: record.poNumber, status: record.status, text: purchasingLine(display, record) })
  }
  return [...lines.values()].sort((a, b) =>
    DISPLAY_ORDER.indexOf(a.display) - DISPLAY_ORDER.indexOf(b.display) || a.poNumber.localeCompare(b.poNumber)
  )
}

// ---------------------------------------------------------------------------------------------------------
// Delivery recommendations

export interface DeliveryRecommendation {
  date: string | null
  /** Shown in the report: "Tue 12/15/2026", "DO NOT MOVE — ...", or why there is none. */
  label: string
  doNotMove: boolean
  /** Set when the date relied on a rule the purchasing team still has to confirm. */
  pendingRule: string | null
}

export type RecommendationVendor = 'WOODGRAIN_HUTTIG' | 'OREPAC' | null

export function recommendationVendor(vendor: string): RecommendationVendor {
  const name = normalizeName(vendor)
  if (/WOODGRAIN|HUTTIG/u.test(name)) return 'WOODGRAIN_HUTTIG'
  if (/OREPAC/u.test(name)) return 'OREPAC'
  return null
}

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function labelFor(day: string) {
  return `${WEEKDAY_NAMES[weekday(day)]} ${formatUsDate(day)}`
}

/**
 * Woodgrain / Huttig: a Tuesday or Thursday about seven days before the DM, not a federal holiday, strictly
 * before the DM. When fewer than four business days are left to the existing Vendor Date the delivery is not
 * moved at all. OrePac: seven days before the DM; on a holiday or weekend, the business day before.
 */
export function recommendDelivery(input: {
  vendor: string
  dmDate: string
  vendorDate: string
  today: string
}): DeliveryRecommendation | null {
  const kind = recommendationVendor(input.vendor)
  if (!kind) return null
  const target = addDays(input.dmDate, -RECOMMENDED_LEAD_DAYS)

  if (kind === 'WOODGRAIN_HUTTIG') {
    if (businessDaysAfter(input.today, input.vendorDate) < MIN_BUSINESS_DAYS_TO_MOVE) {
      return {
        date: null,
        label: `DO NOT MOVE — fewer than ${MIN_BUSINESS_DAYS_TO_MOVE} business days to existing Vendor Date`,
        doNotMove: true,
        pendingRule: null,
      }
    }
    const options: string[] = []
    for (let offset = -6; offset <= 6; offset += 1) {
      const day = addDays(target, offset)
      const dow = weekday(day)
      if ((dow === 2 || dow === 4) && !isFederalHoliday(day) && day < input.dmDate && day > input.today) options.push(day)
    }
    if (!options.length) return { date: null, label: 'No Tuesday or Thursday available before the DM', doNotMove: false, pendingRule: null }
    const distance = (day: string) => Math.abs(daysBetween(target, day))
    const best = Math.min(...options.map(distance))
    const tied = options.filter((day) => distance(day) === best).sort()
    return {
      date: tied[0],
      label: labelFor(tied[0]),
      doNotMove: false,
      pendingRule: tied.length > 1 ? 'Two delivery days were equally close; the earlier one was chosen (tie-break to confirm).' : null,
    }
  }

  let day = target
  let pendingRule: string | null = null
  if (!isBusinessDay(day)) {
    while (!isBusinessDay(day)) day = addDays(day, -1)
    pendingRule = 'Seven days before the DM is a holiday or weekend; the business day before was chosen (fallback to confirm).'
  }
  if (day >= input.dmDate || day <= input.today) {
    return { date: null, label: 'No delivery day available before the DM', doNotMove: false, pendingRule }
  }
  return { date: day, label: labelFor(day), doNotMove: false, pendingRule }
}

// ---------------------------------------------------------------------------------------------------------
// The whole check

export interface PurchasingCheckInput {
  today: string
  events: readonly PurchasingEvent[]
  records: readonly PurchasingRecord[]
  aliases: readonly PurchasingAlias[]
}

export interface PoSummary {
  row: number
  poNumber: string
  poConfirmed: boolean
  builder: string
  jobName: string
  jobNumber: string
  lots: string
  vendor: string
  material: string
  display: MaterialDisplay | null
  vendorDate: string
  vendorDateValid: boolean
  receivedDate: string
  note: string
  status: PoStatus
  backOrderActive: boolean
  backOrderDetailsMissing: boolean
  basis: MatchBasis
  lotRelation: LotRelation
}

export interface EventResult {
  scheduleId: string
  jobId: string
  phaseId: string
  date: string
  title: string
  stageType: 'DM' | 'HW'
  variant: string
  builderName: string
  jobCode: string
  community: string
  phaseCode: string
  building: string
  lots: string[]
  inWindow: boolean
  hwReportExcluded: boolean
  status: 'MATCHED' | 'REVIEW' | 'MISSING'
  pos: PoSummary[]
  lines: EventLine[]
  review: ReviewItem[]
}

interface ExceptionBase {
  scheduleId: string
  calendarDate: string
  calendarTitle: string
  community: string
  phaseBuilding: string
  lots: string
  vendor: string
  poNumber: string
  material: string
  vendorDate: string
  receivedDate: string
  note: string
  row: number
}

export interface DmGapException extends ExceptionBase {
  daysBeforeDm: number
  recommendation: DeliveryRecommendation | null
  sundayDm: boolean
}

export interface BackOrderException extends ExceptionBase {
  missingItem: string
  backOrderReceived: string
  backOrderStatus: string
  backOrderRow: number | null
}

export interface DatedException extends ExceptionBase {
  days: number
  issue: 'LATE_FOR_INSTALLATION' | 'OVERDUE_DELIVERY' | 'POSSIBLE_LATE'
}

export interface MissingRecordException {
  scheduleId: string
  calendarDate: string
  calendarTitle: string
  community: string
  phaseBuilding: string
  lots: string
}

export interface PurchasingCheckResult {
  today: string
  windowEnd: string
  possibleLateWindowEnd: string
  events: EventResult[]
  exceptions: {
    dmVendorDateGaps: DmGapException[]
    missingVendorDates: ExceptionBase[]
    activeBackOrders: BackOrderException[]
    possibleLatePos: DatedException[]
    lateMaterial: DatedException[]
    missingRecords: MissingRecordException[]
  }
  counts: Record<string, number>
}

function phaseBuilding(event: PurchasingEvent) {
  return [event.phaseCode ? `P${event.phaseCode}` : '', event.building ? `B${event.building}` : ''].filter(Boolean).join(' ')
}

function poSummary(event: PurchasingEvent, match: EventMatch): PoSummary {
  const { record } = match
  return {
    row: record.row,
    poNumber: record.poNumber,
    poConfirmed: record.poConfirmed,
    builder: record.builder,
    jobName: record.jobName,
    jobNumber: record.jobNumber.raw,
    lots: record.lots.raw,
    vendor: record.vendor,
    material: record.material,
    display: materialDisplay(event, record.material),
    vendorDate: record.vendorDate.raw,
    vendorDateValid: record.vendorDate.kind === 'date',
    receivedDate: record.receivedDate.raw,
    note: record.note,
    status: record.status,
    backOrderActive: record.backOrder.active,
    backOrderDetailsMissing: record.backOrder.detailsMissing,
    basis: match.basis,
    lotRelation: match.lotRelation,
  }
}

function exceptionBase(event: PurchasingEvent, record: PurchasingRecord): ExceptionBase {
  return {
    scheduleId: event.scheduleId,
    calendarDate: event.scheduledDate,
    calendarTitle: event.title,
    community: event.community,
    phaseBuilding: phaseBuilding(event),
    lots: record.lots.raw,
    vendor: record.vendor,
    poNumber: record.poNumber,
    material: record.material,
    vendorDate: record.vendorDate.raw,
    receivedDate: record.receivedDate.raw,
    note: record.note,
    row: record.row,
  }
}

/** Still waiting for the material: not complete, not cancelled and nothing received yet. */
function awaitingDelivery(record: PurchasingRecord) {
  return (record.status === 'PENDING' || record.status === 'BACK_ORDER') && record.receivedDate.kind !== 'date'
}

/**
 * A PO that only partly shares its lots with the event (OVERLAP) while another event of the same job and
 * kind holds more of them belongs to that other event: "9, 10, 10 ADU, 11, 1 ADU, 9 ADU" reaches Lots 1-5
 * through "1 ADU" alone (most likely a typo for 11 ADU), and the other five are another phase's. It is not
 * taken here; the event waits for review instead, so its lines are never written with it. A PO that covers
 * this event's lots and more (LARGER) or lies within them (SPLIT) is not affected.
 */
function withoutLotsElsewhere(
  event: PurchasingEvent,
  result: EventMatchResult,
  allEvents: readonly PurchasingEvent[],
  aliases: PurchasingAlias[],
): EventMatchResult {
  const base = jobBase(event.jobCode)
  const others = allEvents.filter((other) =>
    other.scheduleId !== event.scheduleId && other.stageType === event.stageType && jobBase(other.jobCode) === base
  )
  if (!others.length) return result
  const shared = (lots: Set<string>, record: PurchasingRecord) => record.lots.lots.filter((lot) => lots.has(lot)).length
  const here = eventLotSet(event)
  const kept: EventMatch[] = []
  const moved: Array<{ match: EventMatch; sharedHere: number; other: PurchasingEvent; sharedThere: number }> = []
  for (const match of result.matches) {
    if (match.lotRelation !== 'OVERLAP') {
      kept.push(match)
      continue
    }
    const sharedHere = shared(here, match.record)
    let best: { other: PurchasingEvent; sharedThere: number } | null = null
    for (const other of others) {
      const sharedThere = shared(eventLotSet(other), match.record)
      if (sharedThere > sharedHere && (!best || sharedThere > best.sharedThere)) best = { other, sharedThere }
    }
    if (best) moved.push({ match, sharedHere, ...best })
    else kept.push(match)
  }
  if (!moved.length) return result
  const eventAliases = aliases.filter((alias) => alias.jobId === event.jobId)
  const review: ReviewItem[] = [
    ...result.review,
    {
      kind: 'LOTS_ELSEWHERE',
      message: moved
        .map(({ match, sharedHere, other, sharedThere }) =>
          `PO ${match.record.poNumber || 'blank'} has ${sharedHere} of its ${match.record.lots.lots.length} lots in this event ` +
          `and ${sharedThere} in ${other.title}: check its lots in the Purchasing Log ("${match.record.lots.raw}").`
        )
        .join(' '),
      rows: moved.map(({ match }) => match.record.row),
      suggestion: null,
      records: reviewRecords(event, moved.map(({ match }) => match.record), eventAliases),
    },
  ]
  return { matches: kept, review }
}

export function runPurchasingCheck(input: PurchasingCheckInput): PurchasingCheckResult {
  const { today } = input
  const windowEnd = addDays(today, WINDOW_DAYS)
  const possibleLateWindowEnd = addDays(today, POSSIBLE_LATE_WINDOW_DAYS)
  const aliases = [...input.aliases]
  const byBase = indexRecordsByBase(input.records)

  const exceptions: PurchasingCheckResult['exceptions'] = {
    dmVendorDateGaps: [],
    missingVendorDates: [],
    activeBackOrders: [],
    possibleLatePos: [],
    lateMaterial: [],
    missingRecords: [],
  }
  const events: EventResult[] = []

  const sorted = input.events
    .filter((event) => isPurchasingEvent(event.stageType, event.variant) && event.scheduledDate >= today)
    .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.title.localeCompare(b.title))

  for (const event of sorted) {
    const inWindow = event.scheduledDate <= windowEnd
    // Beyond the 21-day window only DM events are read, for the DM Vendor-Date Gaps report.
    if (!inWindow && event.stageType !== 'DM') continue
    const matched = matchEvent(event, input.records, aliases, byBase)
    const { matches, review } = withoutLotsElsewhere(event, matched, input.events, aliases)
    const hwReportExcluded = event.stageType === 'HW' && isHwReportExcludedBuilder(event.builderName)
    const status: EventResult['status'] = matches.length ? 'MATCHED' : review.length ? 'REVIEW' : 'MISSING'
    events.push({
      scheduleId: event.scheduleId,
      jobId: event.jobId,
      phaseId: event.phaseId,
      date: event.scheduledDate,
      title: event.title,
      stageType: event.stageType,
      variant: event.variant,
      builderName: event.builderName,
      jobCode: event.jobCode,
      community: event.community,
      phaseCode: event.phaseCode,
      building: event.building,
      lots: event.lotNumbers,
      inWindow,
      hwReportExcluded,
      status,
      pos: matches.map((match) => poSummary(event, match)),
      lines: eventLines(event, matches),
      review,
    })

    const applicable = matches.filter((match) =>
      materialDisplay(event, match.record.material) && match.record.poConfirmed && match.record.status !== 'CANCELLED'
    )

    // DM Vendor-Date Gaps: every future DM, open INT/EXT POs delivered 14 or more days early.
    if (event.stageType === 'DM') {
      for (const { record } of applicable) {
        if (!awaitingDelivery(record) || record.vendorDate.kind !== 'date') continue
        const daysBeforeDm = daysBetween(record.vendorDate.date, event.scheduledDate)
        if (daysBeforeDm < DM_GAP_MIN_DAYS) continue
        exceptions.dmVendorDateGaps.push({
          ...exceptionBase(event, record),
          daysBeforeDm,
          recommendation: recommendDelivery({
            vendor: record.vendor,
            dmDate: event.scheduledDate,
            vendorDate: record.vendorDate.date,
            today,
          }),
          sundayDm: weekday(event.scheduledDate) === 0,
        })
      }
    }

    if (!inWindow) continue

    // Active Back Orders: every matched material, not only the event's own categories.
    for (const { record } of matches) {
      if (!record.backOrder.active) continue
      if (record.backOrder.detailsMissing) {
        exceptions.activeBackOrders.push({
          ...exceptionBase(event, record),
          missingItem: 'Back order details missing from the BACK ORDER tab',
          backOrderReceived: '',
          backOrderStatus: '',
          backOrderRow: null,
        })
        continue
      }
      for (const backOrder of record.backOrder.records) {
        for (const item of backOrder.items) {
          exceptions.activeBackOrders.push({
            ...exceptionBase(event, record),
            missingItem: item.missing,
            backOrderReceived: item.received,
            backOrderStatus: item.status,
            backOrderRow: backOrder.row,
          })
        }
      }
    }

    if (hwReportExcluded) continue

    if (status === 'MISSING') {
      exceptions.missingRecords.push({
        scheduleId: event.scheduleId,
        calendarDate: event.scheduledDate,
        calendarTitle: event.title,
        community: event.community,
        phaseBuilding: phaseBuilding(event),
        lots: event.lotNumbers.join(', '),
      })
    }

    for (const { record } of applicable) {
      if (!awaitingDelivery(record)) continue
      if (record.vendorDate.kind !== 'date') {
        exceptions.missingVendorDates.push(exceptionBase(event, record))
        continue
      }
      const daysBefore = daysBetween(record.vendorDate.date, event.scheduledDate)
      if (daysBefore < 0) {
        exceptions.lateMaterial.push({ ...exceptionBase(event, record), days: -daysBefore, issue: 'LATE_FOR_INSTALLATION' })
      } else if (record.vendorDate.date < today) {
        exceptions.lateMaterial.push({
          ...exceptionBase(event, record),
          days: daysBetween(record.vendorDate.date, today),
          issue: 'OVERDUE_DELIVERY',
        })
      }
      if ((daysBefore === 1 || daysBefore === 2) && event.scheduledDate <= possibleLateWindowEnd) {
        exceptions.possibleLatePos.push({ ...exceptionBase(event, record), days: daysBefore, issue: 'POSSIBLE_LATE' })
      }
    }
  }

  const inWindowEvents = events.filter((event) => event.inWindow)
  const counts = {
    events: inWindowEvents.length,
    futureDmEvents: events.filter((event) => event.stageType === 'DM').length,
    matched: inWindowEvents.filter((event) => event.status === 'MATCHED').length,
    review: events.filter((event) => event.review.length).length,
    missing: inWindowEvents.filter((event) => event.status === 'MISSING').length,
    lines: inWindowEvents.reduce((sum, event) => sum + event.lines.length, 0),
    completeLines: inWindowEvents.reduce((sum, event) => sum + event.lines.filter((line) => line.status === 'COMPLETE').length, 0),
    dmVendorDateGaps: exceptions.dmVendorDateGaps.length,
    missingVendorDates: exceptions.missingVendorDates.length,
    activeBackOrders: exceptions.activeBackOrders.length,
    possibleLatePos: exceptions.possibleLatePos.length,
    lateMaterial: exceptions.lateMaterial.length,
    missingRecords: exceptions.missingRecords.length,
  }
  return { today, windowEnd, possibleLateWindowEnd, events, exceptions, counts }
}
