import assert from 'node:assert/strict'
import test from 'node:test'
import { buildLedger, differenceItems, differenceOrders, invoiceMoney, shareOut } from '../src/features/ar/utils/arLedger.js'

// One Job with two Lots of $1,000 (Draw 1 600, Draw 2 400) and $50 of Options on Lot 1. Draw 1 of both is on invoice 15001.
export function sampleFacts(over = {}) {
  return {
    jobs: [{ id: 1, code: '1300', community: 'Sample Park', builderId: 7, builder: 'Sample Homes', optionsDraw: 2, draws: [{ number: 1 }, { number: 2 }] }],
    phases: [{ id: 10, jobId: 1, code: '1' }],
    lots: [{ id: 101, phaseId: 10, jobId: 1, number: '1' }, { id: 102, phaseId: 10, jobId: 1, number: '2' }],
    unbilled: [
      { lotId: 101, kind: 'DRAW', draw: 2, amount: 400 }, { lotId: 102, kind: 'DRAW', draw: 2, amount: 400 },
      { lotId: 101, kind: 'OPTIONS', amount: 50 },
    ],
    billed: [
      { packageId: 500, lotId: 101, phaseId: 10, kind: 'DRAW', draw: 1, amount: 600 },
      { packageId: 500, lotId: 102, phaseId: 10, kind: 'DRAW', draw: 1, amount: 600 },
    ],
    packages: [{ id: 500, number: 'DP-500', jobId: 1, phaseId: 10, type: 'DRAW', workflow: 'AWAITING_PAYMENT', invoiced: true, invoiceNumber: '15001', net: 1200, total: 1200, balance: 1200 }],
    changeOrders: [], options: [], allocations: [], adjustments: [], ...over,
  }
}
const paid = (balance, more = {}) => [{ ...sampleFacts().packages[0], balance, ...more }]
const line = (over) => ({ id: 1, checkId: 1, checkNumber: '900', jobId: 1, phaseId: 10, paidBefore: 0, ...over })
const order = (over) => ({ id: 30, number: 'CO-0030', jobId: 1, treatment: 'EXTRA', lines: [{ id: 301, lotId: 101, amount: 100 }], ...over })
const money = ({ expected, received, removed, left, toBill, open, difference, state }) => ({ expected, received, removed, left, toBill, open, difference, state })
const lot = (ledger, id = 101) => ledger.lotById.get(id)

test('cents are shared exactly', () => {
  assert.deepEqual(shareOut(100, [1, 1, 1]), [33, 34, 33])
  assert.deepEqual(shareOut(1200, [600, 600]), [600, 600])
  assert.deepEqual(shareOut(-50, [100, -20]).reduce((a, b) => a + b), -50)
  assert.deepEqual(shareOut(10, [0, 0]), [5, 5])
})

test('with nothing paid, a Lot is split between its invoice and what is still to bill', () => {
  const ledger = buildLedger(sampleFacts())
  assert.deepEqual(money(lot(ledger)), { expected: 105000, received: 0, removed: 0, left: 105000, toBill: 45000, open: 60000, difference: 0, state: 'INVOICED' })
  assert.deepEqual(money(ledger.jobById.get(1)), { expected: 205000, received: 0, removed: 0, left: 205000, toBill: 85000, open: 120000, difference: 0, state: 'INVOICED' })
})

test('the same payment in a check and in QuickBooks counts once', () => {
  const check = (amount, paidBefore = 0, inQuickbooks = false) => ({ amount, paidBefore, inQuickbooks })
  assert.equal(invoiceMoney(0, [check(500)]), 500, 'QuickBooks does not know yet')
  assert.equal(invoiceMoney(500, [check(500)]), 500, 'QuickBooks caught up')
  assert.equal(invoiceMoney(300, [check(200, 300)]), 500, 'a second payment, still not in QuickBooks')
  assert.equal(invoiceMoney(500, [check(200, 300)]), 500, 'and once it is')
  assert.equal(invoiceMoney(0, [check(300), check(200)]), 500, 'two checks, QuickBooks knows of none')
  assert.equal(invoiceMoney(300, [check(300, 300, true)]), 300, 'it was in QuickBooks before')
})

test('an invoice paid in full pays its Lots, by QuickBooks or by a check', () => {
  for (const facts of [sampleFacts({ packages: paid(0) }), sampleFacts({ allocations: [line({ kind: 'INVOICE', packageId: 500, amount: 1200 })] })]) {
    const ledger = buildLedger(facts)
    assert.deepEqual([lot(ledger).received, lot(ledger).open, lot(ledger).difference, lot(ledger).state], [60000, 0, 0, 'IN_PROGRESS'])
    assert.equal(ledger.packageById.get(500).left, 0)
  }
})

test('a partial payment is spread, until a check says which Lot it was', () => {
  const spread = buildLedger(sampleFacts({ packages: paid(200) }))
  assert.deepEqual([lot(spread).difference, lot(spread, 102).difference], [10000, 10000])
  assert.equal(lot(spread).parts[0].money[0].spread, true)
  const told = buildLedger(sampleFacts({
    packages: paid(200),
    allocations: [line({ kind: 'DRAW', lotId: 101, draw: 1, packageId: 500, amount: 600 }), line({ id: 2, kind: 'DRAW', lotId: 102, draw: 1, packageId: 500, amount: 400 })],
  }))
  assert.deepEqual([lot(told).difference, lot(told, 102).difference], [0, 20000])
  assert.equal(lot(told, 102).parts[0].state, 'SHORT')
})

test('money for a Draw with no invoice counts, and is not lost or doubled when the invoice comes', () => {
  const allocation = line({ kind: 'DRAW', lotId: 101, draw: 2, amount: 400 })
  const before = buildLedger(sampleFacts({ allocations: [allocation] }))
  assert.deepEqual([lot(before).received, lot(before).toBill], [40000, 5000])
  const facts = sampleFacts({
    allocations: [allocation],
    unbilled: sampleFacts().unbilled.filter((row) => !(row.lotId === 101 && row.draw === 2)),
    billed: [...sampleFacts().billed, { packageId: 501, lotId: 101, phaseId: 10, kind: 'DRAW', draw: 2, amount: 400 }],
    packages: [...sampleFacts().packages, { id: 501, jobId: 1, phaseId: 10, workflow: 'AWAITING_PAYMENT', invoiced: true, net: 400, total: 400, balance: 0 }],
  })
  assert.equal(lot(buildLedger(facts)).received, 40000)
})

test('an extra adds to what is owed; one that pays a difference does not', () => {
  const short = { packages: paid(200), allocations: [line({ kind: 'DRAW', lotId: 101, draw: 1, packageId: 500, amount: 500 }), line({ id: 2, kind: 'DRAW', lotId: 102, draw: 1, packageId: 500, amount: 500 })] }
  const extra = buildLedger(sampleFacts({ ...short, changeOrders: [order()] }))
  assert.deepEqual([lot(extra).expected, lot(extra).difference], [115000, 10000])
  assert.deepEqual([...differenceOrders(extra, 1)], [[30, { phaseId: null }]], 'it is for exactly what came short')

  const settles = buildLedger(sampleFacts({ ...short, changeOrders: [order({ treatment: 'DIFFERENCE' })] }))
  assert.deepEqual([lot(settles).expected, lot(settles).difference], [105000, 10000], 'still short until it is paid')
  const settled = buildLedger(sampleFacts({
    ...short, changeOrders: [order({ treatment: 'DIFFERENCE' })],
    allocations: [...short.allocations, line({ id: 3, checkId: 2, kind: 'CHANGE_ORDER', lotId: 101, changeOrderId: 30, amount: 100 })],
  }))
  assert.deepEqual([lot(settled).difference, lot(settled).left], [0, 45000])
  assert.equal(differenceOrders(settled, 1).size, 0)
})

test('an Extra / CO with no Lot goes to the Phase chosen for it', () => {
  const loose = order({ lines: [{ id: 301, location: 'Office', amount: 100 }] })
  const none = buildLedger(sampleFacts({ changeOrders: [loose] }))
  assert.deepEqual([none.phaseById.get(10).expected, none.jobById.get(1).expected], [205000, 215000])
  const placed = buildLedger(sampleFacts({ changeOrders: [{ ...loose, phaseId: 10 }] }))
  assert.deepEqual([placed.phaseById.get(10).expected, placed.jobById.get(1).expected], [215000, 215000])
})

test('a removed difference leaves nothing missing', () => {
  const facts = sampleFacts({ packages: paid(200) })
  const items = differenceItems(buildLedger(facts).phaseById.get(10))
  assert.deepEqual(items.map((item) => [item.lotId, item.kind, item.drawNumber, item.amount]), [[101, 'DRAW', 1, 100], [102, 'DRAW', 1, 100]])
  const ledger = buildLedger({ ...facts, adjustments: items.map((item, id) => ({ ...item, id, draw: item.drawNumber })) })
  assert.deepEqual([ledger.phaseById.get(10).difference, lot(ledger).parts[0].state], [0, 'REMOVED'])
})

test('retention is held apart, and a line added on the invoice stays on the Phase', () => {
  const ledger = buildLedger(sampleFacts({
    billed: sampleFacts().billed.map((row) => ({ ...row, amount: 540, retention: 60 })),
    packages: [{ ...sampleFacts().packages[0], net: 1080, total: 1090, balance: 0 }],
  }))
  assert.deepEqual(lot(ledger).parts.map((part) => [part.label, part.left]), [['Draw 1', 0], ['Draw 2', 40000], ['Options', 5000], ['Retention', 6000]])
  assert.deepEqual(ledger.phaseById.get(10).parts.map((part) => [part.label, part.received]), [['Invoice 15001 extra line', 1000]])
})

test('a Package closed by hand is paid, and the money of a cancelled invoice stays on the Phase', () => {
  const closed = buildLedger(sampleFacts({ packages: [{ ...sampleFacts().packages[0], invoiced: false, balance: undefined, total: undefined, workflow: 'PAID_CLOSED' }] }))
  assert.deepEqual([lot(closed).received, lot(closed).parts[0].money[0].via], [60000, 'CLOSED'])
  const gone = buildLedger(sampleFacts({ packages: [], billed: [], allocations: [line({ kind: 'INVOICE', amount: 1200 })] }))
  assert.deepEqual([gone.phaseById.get(10).received, gone.phaseById.get(10).parts[0].kind], [120000, 'PHASE'])
})

test('whatever the payments, the parts always add up', () => {
  let seed = 7
  const random = (max) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % max }
  for (let round = 0; round < 200; round += 1) {
    const balance = random(1201)
    const ledger = buildLedger(sampleFacts({
      packages: paid(balance), changeOrders: [order({ treatment: random(2) ? 'EXTRA' : 'DIFFERENCE' })],
      allocations: [
        line({ kind: 'INVOICE', packageId: 500, amount: 1 + random(600), paidBefore: random(1200 - balance + 1) }),
        line({ id: 2, checkId: 2, kind: 'DRAW', lotId: 102, draw: 1, packageId: 500, amount: 1 + random(700) }),
        line({ id: 3, checkId: 3, kind: 'CHANGE_ORDER', changeOrderId: 30, amount: 1 + random(150) }),
      ],
    }))
    const job = ledger.jobById.get(1)
    assert.equal(job.left, job.toBill + job.open + job.difference)
    assert.equal(job.left, job.expected - job.received - job.removed)
    const onInvoice = [...ledger.parts.values()].flatMap((part) => part.sources).filter((source) => source.packageId === 500)
    assert.equal(onInvoice.reduce((sum, source) => sum + source.received, 0), ledger.packageById.get(500).received)
  }
})
