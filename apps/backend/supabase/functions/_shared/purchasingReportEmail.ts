// Purchasing Control (PO Check), stage 3: the purchasing exception reports as emails.
//
// Pure: builds the subject and the HTML of each report from a saved run (valtrim.purchasing_runs.result),
// as the outside PO Check automation sends them: one email per report, HTML tables with the columns every
// report referencing a PO carries plus the report's own, PO numbers in blue, recommended delivery dates in
// bold red, the DM Vendor-Date Gaps split by vendor and the ordinary cells of a Sunday DM in blue. Every
// text from the Purchasing Log is escaped before it goes into the HTML. Styles are inline: email clients
// drop <style> blocks.

import type {
  BackOrderException,
  DatedException,
  DmGapException,
  MissingRecordException,
  PurchasingCheckResult,
} from './purchasingCheck.ts'
import { weekday } from './purchasingDates.ts'

export const REPORT_KEYS = [
  'dmVendorDateGaps',
  'missingVendorDates',
  'activeBackOrders',
  'possibleLatePos',
  'lateMaterial',
  'missingRecords',
  'calendarMaintenance',
] as const

export type ReportKey = typeof REPORT_KEYS[number]

export const REPORT_SUBJECTS: Record<ReportKey, string> = {
  dmVendorDateGaps: 'ValTrim DM Vendor-Date Gaps',
  missingVendorDates: 'ValTrim Missing Vendor Dates',
  activeBackOrders: 'ValTrim Active Back Orders',
  possibleLatePos: 'ValTrim Possible Late POs',
  lateMaterial: 'ValTrim Late Material',
  missingRecords: 'ValTrim Purchasing Log Missing Records',
  calendarMaintenance: 'ValTrim Calendar Note Maintenance Exceptions',
}

const REPORT_TITLES: Record<ReportKey, string> = {
  dmVendorDateGaps: 'DM Vendor-Date Gaps',
  missingVendorDates: 'Missing Vendor Dates',
  activeBackOrders: 'Active Back Orders',
  possibleLatePos: 'Possible Late POs',
  lateMaterial: 'Late Material',
  missingRecords: 'Purchasing Log Missing Records',
  calendarMaintenance: 'Calendar Note Maintenance Exceptions',
}

const REPORT_INTROS: Record<ReportKey, string> = {
  dmVendorDateGaps: 'Open INT and EXT purchase orders delivered 14 or more days before their DM, from all future DM events.',
  missingVendorDates: 'Open purchase orders of the next 21 days without a valid Vendor Date (the value in the Purchasing Log is shown as written).',
  activeBackOrders: 'Purchase orders of the next 21 days with at least one missing item still open, for every matched material.',
  possibleLatePos: 'Open purchase orders delivered 1 or 2 days before their installation, for events of the next 7 days.',
  lateMaterial: 'Open purchase orders delivered after their event (late for installation), or whose Vendor Date passed without a Received Date (overdue vendor delivery).',
  missingRecords: 'Events of the next 21 days with no Purchasing Log row in any material for their job, phase, building and lots.',
  calendarMaintenance: 'Events of the next 21 days whose purchasing lines could not be written in Google Calendar today. Google still shows their previous lines.',
}

const LATE_ISSUE: Record<DatedException['issue'], string> = {
  LATE_FOR_INSTALLATION: 'Late for installation',
  OVERDUE_DELIVERY: 'Overdue vendor delivery',
  POSSIBLE_LATE: 'Possible late',
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const COLORS = {
  text: '#1f2933',
  muted: '#5f6b7a',
  border: '#d0d7de',
  head: '#f3f4f6',
  po: '#1a56db',
  recommended: '#c81e1e',
  sunday: '#1d4ed8',
} as const

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;')
}

/** "2026-12-16" -> "12/16/2026", the date at the end of every report subject. */
export function subjectDate(day: string): string {
  const [year, month, date] = day.split('-')
  return `${month.padStart(2, '0')}/${date.padStart(2, '0')}/${year}`
}

export function reportSubject(key: ReportKey, day: string, test = false): string {
  return `${test ? '[TEST] ' : ''}${REPORT_SUBJECTS[key]} — ${subjectDate(day)}`
}

/** "2026-12-18" -> "Fri 12/18/2026". */
function calendarDay(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day)) return day
  const [year, month, date] = day.split('-').map(Number)
  return `${WEEKDAYS[weekday(day)]} ${month}/${date}/${year}`
}

const blank = (value: unknown) => {
  const text = String(value ?? '').trim()
  return text ? text : '—'
}

/** An event whose purchasing lines the Google sync could not write (stage 4). */
export interface MaintenanceException extends MissingRecordException {
  problem: string
  lastAttempt: string
}

type ReportRow = DmGapException | BackOrderException | DatedException | MissingRecordException | MaintenanceException

/** Any row of any report: the fields a report does not have are simply absent. */
type Row = MissingRecordException &
  Partial<Omit<DmGapException & BackOrderException & DatedException & MaintenanceException, 'scheduleId'>>

interface Column {
  label: string
  value: (row: Row) => unknown
  /** Already-escaped HTML for the cell, when the cell is more than text. */
  html?: (row: Row) => string
  po?: boolean
  align?: 'right'
  nowrap?: boolean
}

const BASE: Column[] = [
  { label: 'Calendar Date', value: (row) => calendarDay(row.calendarDate), nowrap: true },
  { label: 'Calendar Title', value: (row) => row.calendarTitle },
  { label: 'Job / Community', value: (row) => row.community },
  { label: 'Phase / Building', value: (row) => row.phaseBuilding, nowrap: true },
  { label: 'Lots', value: (row) => row.lots },
]

const PO_COLUMNS: Column[] = [
  ...BASE,
  { label: 'Vendor', value: (row) => row.vendor },
  { label: 'PO#', value: (row) => row.poNumber, po: true, nowrap: true },
  { label: 'Material', value: (row) => row.material },
  { label: 'Vendor Date', value: (row) => row.vendorDate, nowrap: true },
  { label: 'Received Date', value: (row) => row.receivedDate, nowrap: true },
  { label: 'Note', value: (row) => row.note },
]

function recommendationHtml(row: Row) {
  const recommendation = row.recommendation
  if (!recommendation) return escapeHtml('Not for this vendor')
  const text = escapeHtml(recommendation.label)
  return recommendation.date
    ? `<span style="color:${COLORS.recommended};font-weight:700;white-space:nowrap">${text}</span>`
    : `<span style="font-weight:600">${text}</span>`
}

const COLUMNS: Record<ReportKey, Column[]> = {
  dmVendorDateGaps: [
    ...PO_COLUMNS,
    { label: 'Days Before DM', value: (row) => row.daysBeforeDm, align: 'right' },
    { label: 'Recommended Delivery', value: (row) => row.recommendation?.label, html: recommendationHtml },
  ],
  missingVendorDates: PO_COLUMNS,
  activeBackOrders: [
    ...BASE,
    { label: 'Vendor', value: (row) => row.vendor },
    { label: 'BO Material', value: (row) => row.material },
    { label: 'PO#', value: (row) => row.poNumber, po: true, nowrap: true },
    { label: 'Vendor Date', value: (row) => row.vendorDate, nowrap: true },
    { label: 'Main Received', value: (row) => row.receivedDate, nowrap: true },
    { label: 'Main Note', value: (row) => row.note },
    { label: 'Missing Item', value: (row) => row.missingItem },
    { label: 'BO Received', value: (row) => row.backOrderReceived, nowrap: true },
    { label: 'BO Status', value: (row) => row.backOrderStatus },
  ],
  possibleLatePos: [...PO_COLUMNS, { label: 'Days Before Installation', value: (row) => row.days, align: 'right' }],
  lateMaterial: [
    ...PO_COLUMNS,
    { label: 'Issue', value: (row) => (row.issue ? LATE_ISSUE[row.issue] ?? row.issue : '') },
    { label: 'Days', value: (row) => row.days, align: 'right' },
  ],
  missingRecords: BASE,
  calendarMaintenance: [
    ...BASE,
    { label: 'Problem', value: (row) => row.problem },
    { label: 'Last Attempt', value: (row) => row.lastAttempt, nowrap: true },
  ],
}

export function reportRows(result: Pick<PurchasingCheckResult, 'exceptions'>, key: ReportKey): ReportRow[] {
  return ((result.exceptions as Record<string, ReportRow[] | undefined>)?.[key] ?? [])
}

const cellStyle = (extra = '') =>
  `border:1px solid ${COLORS.border};padding:6px 8px;vertical-align:top;${extra}`

function table(key: ReportKey, rows: ReportRow[]) {
  const columns = COLUMNS[key]
  const head = columns
    .map((column) =>
      `<th style="${cellStyle(`background:${COLORS.head};text-align:${column.align ?? 'left'};white-space:nowrap;font-weight:700`)}">` +
      `${escapeHtml(column.label)}</th>`
    )
    .join('')
  const body = (rows as Row[]).map((row) => {
    const sunday = key === 'dmVendorDateGaps' && Boolean(row.sundayDm)
    const cells = columns.map((column) => {
      const styles = [
        column.align ? `text-align:${column.align}` : '',
        column.nowrap ? 'white-space:nowrap' : '',
        column.po ? `color:${COLORS.po};font-weight:700` : sunday && !column.html ? `color:${COLORS.sunday}` : '',
      ].filter(Boolean).join(';')
      const content = column.html ? column.html(row) : escapeHtml(blank(column.value(row)))
      return `<td style="${cellStyle(styles)}">${content}</td>`
    }).join('')
    return `<tr>${cells}</tr>`
  }).join('')
  return `<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:13px;margin:0 0 16px">` +
    `<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`
}

function byVendor(rows: ReportRow[]) {
  const groups = new Map<string, ReportRow[]>()
  for (const row of rows) {
    const vendor = String((row as DmGapException).vendor ?? '').trim() || 'No vendor'
    groups.set(vendor, [...(groups.get(vendor) ?? []), row])
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))
}

export interface ReportEmail {
  key: ReportKey
  subject: string
  html: string
  rowCount: number
}

export interface ReportEmailOptions {
  /** The run's day (California), "2026-12-16". */
  day: string
  /** A test copy: says so at the top and in the subject. */
  test?: boolean
  /** Who the real report goes to, named in a test copy. */
  recipients?: string[]
}

/** The email of one report of a run; rowCount 0 means there is nothing to send. */
export function buildReportEmail(
  result: Pick<PurchasingCheckResult, 'exceptions'>,
  key: ReportKey,
  options: ReportEmailOptions,
): ReportEmail {
  const rows = reportRows(result, key)
  const subject = reportSubject(key, options.day, options.test)
  const testBanner = options.test
    ? `<p style="margin:0 0 16px;padding:10px 12px;background:#fff8e1;border:1px solid #f0c36d;color:${COLORS.text}">` +
      `<strong>Test copy.</strong> Sent only to you from the Purchasing (PO Check) page. ` +
      (options.recipients?.length
        ? `The real report goes to ${escapeHtml(options.recipients.join(', '))}.`
        : 'No report recipients are set yet.') +
      '</p>'
    : ''
  const tables = key === 'dmVendorDateGaps'
    ? byVendor(rows)
      .map(([vendor, group]) =>
        `<h3 style="margin:16px 0 8px;font-size:15px">${escapeHtml(vendor)} (${group.length})</h3>${table(key, group)}`
      )
      .join('')
    : table(key, rows)
  const html = '<!DOCTYPE html><html><body style="margin:0;padding:16px;font-family:Arial,Helvetica,sans-serif;' +
    `color:${COLORS.text}">` +
    testBanner +
    `<h2 style="margin:0 0 4px;font-size:18px">${escapeHtml(REPORT_TITLES[key])} — ${escapeHtml(subjectDate(options.day))}</h2>` +
    `<p style="margin:0 0 16px;color:${COLORS.muted};font-size:13px">${escapeHtml(REPORT_INTROS[key])} ` +
    `${rows.length} row${rows.length === 1 ? '' : 's'}.</p>` +
    tables +
    `<p style="margin:16px 0 0;color:${COLORS.muted};font-size:12px">Sent by the ValTrimBilling PO Check. ` +
    'The Purchasing Log is only read: nothing in it was changed.</p>' +
    '</body></html>'
  return { key, subject, html, rowCount: rows.length }
}
