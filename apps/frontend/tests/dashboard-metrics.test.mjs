import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildCollectionMetrics,
  buildDashboardMetrics,
  localDateKey,
} from '../src/features/dashboard/utils/dashboardMetrics.js'
import { toReceivableRecord } from '../src/features/draw-invoice/services/receivablesRecord.js'
import {
  buildReceivableInvoices,
  totalReceivables,
} from '../src/features/draw-invoice/utils/receivablesAging.js'

const now = new Date(2026, 8, 15, 12)

function event(id, start, activityType, dateOwner = 'SUPERVISOR') {
  return {
    id,
    start,
    title: `${activityType} · ${id}`,
    extendedProps: { activityType, dateOwner },
  }
}

const today = '2026-09-15'

// A Package row as the A/R query returns it, with the QuickBooks reading of its invoice.
function receivableRow(id, dueDate, balance, sync = {}) {
  return {
    id,
    package_number: `DP-${id}`,
    builder_id: 3,
    job_id: 7,
    phase_id: 2,
    workflow_status: 'AWAITING_PAYMENT',
    quickbooks_reference: String(15000 + id),
    quickbooks_invoice_syncs: {
      qbo_due_date: dueDate, qbo_balance: balance, qbo_state: 'OPEN', ...sync,
    },
  }
}

function openInvoices(rows, reportDate = today) {
  return buildReceivableInvoices(rows.map(toReceivableRecord), { reportDate })
}

test('upcoming Production counts scheduled dates once per calendar event and respects the inclusive window', () => {
  const events = [
    event('ext', '2026-09-15', 'EXT', 'TENTATIVE'),
    event('dm-division', '2026-09-21', 'DM'),
    event('hw', '2026-09-22', 'HW'),
    event('past', '2026-09-14', 'EXT'),
  ]
  const result = buildDashboardMetrics(events, [], now, 7)

  assert.equal(result.startKey, '2026-09-15')
  assert.equal(result.endKey, '2026-09-21')
  assert.deepEqual(result.upcomingEvents.map(({ id }) => id), ['ext', 'dm-division'])
  assert.equal(result.tentativeCount, 1)
  assert.deepEqual(result.eventTypeCounts, { EXT: 1, DM: 1 })
  assert.equal(buildDashboardMetrics(events, [], now, 30).upcomingEvents.length, 3)
})

test('Packages are counted by status and their internal invoice says nothing about collection', () => {
  const packages = [
    { id: 1, status: 'DRAFT' },
    { id: 2, status: 'AWAITING_PAYMENT', persistedInvoice: { status: 'ISSUED', netAmount: 100 } },
    { id: 3, status: 'AWAITING_PAYMENT', persistedInvoice: { status: 'DRAFT', netAmount: 100 } },
    { id: 4, status: 'PAID_CLOSED' },
  ]
  const result = buildDashboardMetrics([], packages, now, 7)

  assert.equal(result.awaitingPaymentCount, 2)
  assert.deepEqual(result.packageStatusCounts, { DRAFT: 1, AWAITING_PAYMENT: 2, PAID_CLOSED: 1 })
  assert.equal('pendingBalance' in result, false)
})

test('collection adds up the QuickBooks balances and leaves settled invoices out', () => {
  const invoices = openInvoices([
    receivableRow(1, '2026-09-14', 80.1, { qbo_state: 'OVERDUE' }),
    receivableRow(2, '2026-09-20', '30.20', { qbo_state: 'PARTIALLY_PAID', qbo_total: 40 }),
    receivableRow(3, '2026-10-23', 30),
    receivableRow(4, '2026-09-10', 500, { qbo_state: 'VOIDED' }),
    receivableRow(5, '2026-09-10', 0, { qbo_state: 'PAID' }),
  ])
  const { pendingBalance, invoiceCount } = buildCollectionMetrics(invoices)

  assert.equal(invoiceCount, 3)
  assert.equal(pendingBalance, 140.3)
})

test('the collection groups are overdue, due this week, not yet due and no due date', () => {
  const { aging } = buildCollectionMetrics(openInvoices([
    receivableRow(1, '2026-09-14', 80),
    receivableRow(2, '2026-09-15', 40),
    receivableRow(3, '2026-09-21', 10),
    receivableRow(4, '2026-09-22', 50),
    receivableRow(5, null, 25),
  ]))

  assert.deepEqual(aging, {
    overdue: { count: 1, balance: 80 },
    dueSoon: { count: 2, balance: 50 },
    notDue: { count: 1, balance: 50 },
    noDueDate: { count: 1, balance: 25 },
  })
})

test('the collection total, count and overdue part are the ones A/R shows', () => {
  const invoices = openInvoices([
    receivableRow(1, '2026-05-01', 1000.05),
    receivableRow(2, '2026-07-10', 200.1),
    receivableRow(3, '2026-09-14', 80),
    receivableRow(4, '2026-09-15', 40),
    receivableRow(5, '2026-12-01', 50),
    receivableRow(6, null, 25),
  ])
  const ar = totalReceivables(invoices)
  const { pendingBalance, invoiceCount, aging } = buildCollectionMetrics(invoices)
  const inCents = (amount) => Math.round(amount * 100)

  assert.equal(inCents(pendingBalance), ar.totalCents)
  assert.equal(invoiceCount, ar.invoiceCount)
  assert.equal(inCents(aging.overdue.balance), ar.totalCents - ar.buckets.CURRENT)
  assert.equal(
    inCents(aging.dueSoon.balance + aging.notDue.balance + aging.noDueDate.balance),
    ar.buckets.CURRENT,
  )
  assert.equal(
    Object.values(aging).reduce((total, { count }) => total + count, 0),
    ar.invoiceCount,
  )
})

test('with no open invoices there is nothing to collect', () => {
  const { pendingBalance, invoiceCount, aging } = buildCollectionMetrics([])

  assert.equal(pendingBalance, 0)
  assert.equal(invoiceCount, 0)
  assert.deepEqual(aging.noDueDate, { count: 0, balance: 0 })
})

test('the Production timeline lays a week out by day and longer periods by week', () => {
  const events = [
    event('mon', '2026-09-15', 'EXT'),
    event('mon-dm', '2026-09-15', 'DM', 'TENTATIVE'),
    event('sat', '2026-09-19', 'HW'),
    event('next-week', '2026-09-23', 'SHUTTER'),
    event('far', '2026-10-01', 'EXT'),
  ]

  const week = buildDashboardMetrics(events, [], now, 7).timeline
  assert.equal(week.mode, 'days')
  assert.equal(week.buckets.length, 7)
  assert.deepEqual(week.buckets.map(({ events: dayEvents }) => dayEvents.length), [2, 0, 0, 0, 1, 0, 0])
  assert.deepEqual(week.buckets.map(({ isWeekend }) => isWeekend), [false, false, false, false, true, true, false])
  assert.equal(week.buckets[0].isToday, true)
  assert.deepEqual(week.typeCounts, { EXT: 1, SHUTTER: 0, DM: 1, HW: 1 })

  const month = buildDashboardMetrics(events, [], now, 30).timeline
  assert.equal(month.mode, 'weeks')
  assert.equal(month.buckets.length, 5)
  assert.deepEqual(month.buckets.map(({ total }) => total), [3, 1, 1, 0, 0])
  assert.deepEqual(month.typeCounts, { EXT: 2, SHUTTER: 1, DM: 1, HW: 1 })
  assert.equal(buildDashboardMetrics(events, [], now, 90).timeline.buckets.length, 13)
})

test('date keys use the local calendar day and advance across months', () => {
  assert.equal(localDateKey(now), '2026-09-15')
  assert.equal(buildDashboardMetrics([], [], now, 30).endKey, '2026-10-14')
})
