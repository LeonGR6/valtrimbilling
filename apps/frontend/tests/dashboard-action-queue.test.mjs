import assert from 'node:assert/strict'
import test from 'node:test'
import { buildActionQueue, summarizeActionQueue } from '../src/features/dashboard/utils/actionQueue.js'
import { buildReceivableInvoices } from '../src/features/draw-invoice/utils/receivablesAging.js'

const todayKey = '2026-10-21'
const job = {
  id: 7,
  code: '1042',
  builder: 'Highland Homes',
  community: 'Willow Creek',
  sequenceSheet: { phases: [{ id: 5 }] },
}
const jobsById = new Map([['7', job]])

function suggestion(code, cutoffDate, businessDaysRemaining) {
  return {
    job: { ...job, id: code, code },
    cutoffDate,
    businessDaysRemaining,
    isCutoffToday: cutoffDate === todayKey,
    selectionCount: 1,
    isReady: true,
    estimatedInvoiceAmount: 100,
  }
}

function invoice(id, dueDate, balance, details = {}) {
  return buildReceivableInvoices([{
    packageId: id,
    jobId: 7,
    builderId: 3,
    phaseId: 2,
    packageNumber: `DP-${id}`,
    invoiceNumber: String(15000 + id),
    dueDate,
    balance,
    paymentState: 'OPEN',
    ...details,
  }], { reportDate: todayKey, jobs: [job] })[0]
}

function phase(id, createdAt) {
  return {
    key: `7:${id}`,
    job,
    phase: { id, name: '2', building: 'A', createdAt },
    lotCount: 3,
  }
}

test('the queue orders overdue and cutoff-today work first, then soon-due work, then waiting Phases', () => {
  const items = buildActionQueue({
    cutoffSuggestions: [suggestion('1051', '2026-10-23', 2), suggestion('1042', todayKey, 0)],
    openInvoices: [
      invoice(1, '2026-10-14', 7990),
      invoice(2, '2026-10-19', 2160),
      invoice(3, '2026-10-23', 4300),
      invoice(4, '2026-10-28', 9999),
    ],
    unscheduledPhases: [phase(9, '2026-10-16'), phase(8, '2026-10-12')],
    jobsById,
    todayKey,
  })

  assert.deepEqual(items.map(({ id }) => id), [
    'invoice:1',
    'invoice:2',
    'cutoff:1042',
    'cutoff:1051',
    'invoice:3',
    'phase:7:8',
    'phase:7:9',
  ])
  assert.deepEqual(items.map(({ headline }) => headline), [
    '7 days late',
    '2 days late',
    'Cutoff today',
    '2 business days',
    'Due in 2 days',
    '9 days waiting',
    '5 days waiting',
  ])
  assert.deepEqual(items.map(({ tone }) => tone), ['late', 'late', 'soon', 'soon', 'soon', 'wait', 'wait'])
})

test('an invoice due today is not late, the 7th day is still soon, and later or undated ones stay out', () => {
  const items = buildActionQueue({
    openInvoices: [
      invoice(1, todayKey, 50.25),
      invoice(2, '2026-10-27', 60),
      invoice(3, '2026-10-28', 80),
      invoice(4, null, 90),
    ],
    jobsById,
    todayKey,
  })

  assert.deepEqual(items.map(({ id, headline, tone, amount }) => ({ id, headline, tone, amount })), [
    { id: 'invoice:1', headline: 'Due today', tone: 'soon', amount: 50.25 },
    { id: 'invoice:2', headline: 'Due in 6 days', tone: 'soon', amount: 60 },
  ])
})

test('an invoice with no Phase opens through the first Phase of its Job, and an unknown Job has a safe link', () => {
  const openInvoices = [
    invoice(1, '2026-10-14', 10, { phaseId: null }),
    invoice(2, '2026-10-15', 10, { jobId: 99, invoiceNumber: null }),
  ]
  const [known, unknown] = buildActionQueue({ openInvoices, jobsById, todayKey })

  assert.equal(known.to, '/draw-invoice/builder/3/job/7/phase/5/package/1')
  assert.equal(known.subtitle, 'Job #1042 · Willow Creek')
  assert.equal(unknown.to, '/draw-invoice')
  assert.equal(unknown.title, 'DP-2')
  assert.equal(unknown.subtitle, 'Package DP-2')
})

test('rows link to the Package, the invoice and the Calendar form of the Phase', () => {
  const [late, cutoff, waiting] = buildActionQueue({
    cutoffSuggestions: [suggestion('1042', todayKey, 0)],
    openInvoices: [invoice(1, '2026-10-14', 10)],
    unscheduledPhases: [phase(9, '2026-10-16')],
    jobsById,
    todayKey,
  })

  assert.equal(late.to, '/draw-invoice/builder/3/job/7/phase/2/package/1')
  assert.equal(late.title, 'Invoice 15001')
  assert.equal(cutoff.to, '/draw-invoice#package-suggestions')
  assert.equal(waiting.to, '/calendar?schedule=7%3A9')
  assert.equal(waiting.title, 'Job #1042 · Phase 2 · Building A')
})

test('the summary counts cutoffs, overdue invoices and unscheduled Phases', () => {
  const items = buildActionQueue({
    cutoffSuggestions: [suggestion('1042', todayKey, 0)],
    openInvoices: [invoice(1, '2026-10-14', 10), invoice(2, '2026-10-23', 10)],
    unscheduledPhases: [phase(9, null)],
    jobsById,
    todayKey,
  })

  assert.deepEqual(summarizeActionQueue(items), { cutoffs: 1, overdueInvoices: 1, phases: 1 })
  assert.equal(items.at(-1).headline, 'Not scheduled')
})
