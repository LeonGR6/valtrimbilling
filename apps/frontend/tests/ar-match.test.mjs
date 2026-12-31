import assert from 'node:assert/strict'
import test from 'node:test'
import { buildLedger } from '../src/features/ar/utils/arLedger.js'
import { guessBuilder, invoicesThatAddUp, proposeLines, referenceNumbers } from '../src/features/ar/utils/arMatch.js'

// Phase 1 of Sample Park: Lots 1 and 2, Draw 1 on invoice 15001. Phase 2: Lots 11 and 12, nothing billed. Another Builder has a Lot 1 too.
const draws = (lotId, one, two) => [{ lotId, kind: 'DRAW', draw: 1, amount: one }, { lotId, kind: 'DRAW', draw: 2, amount: two }]
const facts = (over = {}) => ({
  jobs: [
    { id: 1, code: '1300', community: 'Sample Park', builderId: 7, builder: 'Sample Homes', optionsDraw: 2, draws: [] },
    { id: 2, code: '1400', community: 'Other Place', builderId: 8, builder: 'Example Builders', optionsDraw: 2, draws: [] },
  ],
  phases: [{ id: 10, jobId: 1, code: '1' }, { id: 20, jobId: 1, code: '2' }, { id: 30, jobId: 2, code: '1' }],
  lots: [
    { id: 101, phaseId: 10, jobId: 1, number: '1' }, { id: 102, phaseId: 10, jobId: 1, number: '2' },
    { id: 111, phaseId: 20, jobId: 1, number: '011' }, { id: 112, phaseId: 20, jobId: 1, number: '012' },
    { id: 201, phaseId: 30, jobId: 2, number: '1' },
  ],
  unbilled: [
    { lotId: 101, kind: 'DRAW', draw: 2, amount: 400 }, { lotId: 102, kind: 'DRAW', draw: 2, amount: 430 },
    ...draws(111, 700, 300), { lotId: 111, kind: 'OPTIONS', amount: 55 }, ...draws(112, 710, 310), ...draws(201, 900, 100),
  ],
  billed: [{ packageId: 500, lotId: 101, phaseId: 10, kind: 'DRAW', draw: 1, amount: 600 }, { packageId: 500, lotId: 102, phaseId: 10, kind: 'DRAW', draw: 1, amount: 620 }],
  packages: [{ id: 500, number: 'DP-500', jobId: 1, phaseId: 10, workflow: 'AWAITING_PAYMENT', invoiced: true, invoiceNumber: '15001', net: 1220, total: 1220, balance: 1220 }],
  changeOrders: [{ id: 30, number: 'CO-0030', poNumber: '77120', jobId: 1, treatment: 'EXTRA', lines: [{ id: 301, lotId: 101, amount: 80 }, { id: 302, location: 'Office', amount: 20 }] }],
  options: [{ lotId: 111, code: 'BD100', name: 'Base', amount: 55 }], allocations: [], adjustments: [], ...over,
})
const line = (over) => ({ text: '', invoice: null, order: null, changeOrder: null, job: null, community: null, phase: null, lots: [], draw: null, option: null, ...over })
const run = (lines, more = {}) => proposeLines({
  ledger: buildLedger(facts(more.facts)), builderId: 7, references: more.references ?? [],
  reading: { amount: more.amount ?? lines.reduce((sum, item) => sum + item.amount, 0), memo: more.memo ?? null, lines: lines.map(line) },
})
const brief = (lines) => lines.map(({ kind, lotId, draw, packageId, changeOrderId, amount, level }) => [kind, lotId ?? packageId ?? changeOrderId, draw, amount, level])

test('an invoice by its number: in full, short, and by Lot', () => {
  assert.deepEqual(brief(run([{ invoice: 'INV-15001'.replace('INV-', ''), amount: 1220 }])), [['INVOICE', 500, null, 1220, 'SURE']])
  const [short] = run([{ text: 'Your ref 15001 trim', amount: 1200 }])
  assert.deepEqual([short.kind, short.level, short.reason], ['INVOICE', 'CHECK', 'Invoice 15001: $20.00 less than it owes'])
  const byLot = run([{ invoice: '15001', lots: ['2'], amount: 620 }])
  assert.deepEqual(brief(byLot), [['DRAW', 102, 1, 620, 'SURE']])
  assert.equal(byLot[0].packageId, 500)
})

test('without an invoice, the Lot and the amount say which Draw and Options it is', () => {
  const at = { community: 'Sample Park', phase: 'Phase 2' }
  assert.deepEqual(brief(run([{ ...at, lots: ['11'], amount: 700 }])), [['DRAW', 111, 1, 700, 'SURE']])
  assert.deepEqual(brief(run([{ ...at, lots: ['11'], amount: 355 }])), [['DRAW', 111, 2, 300, 'SURE'], ['OPTIONS', 111, null, 55, 'SURE']])
  assert.deepEqual(brief(run([{ ...at, lots: ['11'], option: 'BD-100', amount: 55 }])), [['OPTIONS', 111, null, 55, 'SURE']])
  assert.deepEqual(brief(run([{ ...at, lots: ['11', '12'], draw: 1, amount: 1410 }])), [['DRAW', 111, 1, 700, 'SURE'], ['DRAW', 112, 1, 710, 'SURE']])
})

test('the Job can be only in the memo, and a Draw can come with its Options', () => {
  const lines = [{ text: 'Ph 2 lot 11 - 1st draw + options', phase: '2', lots: ['11'], draw: 1, amount: 755 }]
  assert.deepEqual(brief(run(lines, { memo: 'Job 1300 Ph 2' })), [['DRAW', 111, 1, 700, 'SURE'], ['OPTIONS', 111, null, 55, 'SURE']])
  assert.equal(guessBuilder(buildLedger(facts()), { payer: 'Sold To Someone LLC', memo: 'JOB #1400', lines: [] }), 8)
})

test('a different amount is proposed, but has to be looked at', () => {
  const [item] = run([{ job: '1300', lots: ['11'], draw: 1, amount: 690 }])
  assert.deepEqual([item.lotId, item.draw, item.amount, item.level], [111, 1, 690, 'CHECK'])
  const filled = run([{ job: '1300', lots: ['11'], amount: 150 }])
  assert.deepEqual(brief(filled), [['DRAW', 111, 1, 150, 'CHECK']])
})

test('a Draw that was already paid is not changed for another one', () => {
  const paid = { packages: [{ ...facts().packages[0], balance: 0 }] }
  const [item] = run([{ job: '1300', lots: ['1'], draw: 1, amount: 500 }], { facts: paid })
  assert.deepEqual([item.lotId, item.draw, item.level, item.reason], [101, 1, 'CHECK', 'Lot 1: Draw 1 was already paid'])
})

test('two lines never pay the same Draw', () => {
  const lines = run([{ job: '1300', lots: ['11'], amount: 700 }, { job: '1300', lots: ['11'], amount: 300 }])
  assert.deepEqual(brief(lines), [['DRAW', 111, 1, 700, 'SURE'], ['DRAW', 111, 2, 300, 'SURE']])
})

test('the order numbers of KB Home, Hyphen and the Extras / COs', () => {
  const kb = [{ key: '175307748', source: 'KB', jobId: 1, lotId: 112, draw: 2 }]
  assert.deepEqual(brief(run([{ order: '175307748', amount: 310 }], { references: kb })), [['DRAW', 112, 2, 310, 'SURE']])
  const co = [{ key: '77120', source: 'CHANGE_ORDER', jobId: 1, changeOrderId: 30 }]
  assert.deepEqual(brief(run([{ changeOrder: '77120', amount: 100 }], { references: co })), [['CHANGE_ORDER', 30, null, 100, 'SURE']])
  assert.deepEqual(brief(run([{ changeOrder: '77120', lots: ['1'], amount: 80 }], { references: co }))[0].slice(0, 2), ['CHANGE_ORDER', 101])
})

test('an amount alone points to something only when just one thing has it', () => {
  assert.deepEqual(brief(run([], { amount: 1220 })), [['INVOICE', 500, null, 1220, 'CHECK']])
  assert.deepEqual(brief(run([], { amount: 610 })), [['DRAW', 111, 2, 300, 'CHECK'], ['DRAW', 112, 2, 310, 'CHECK']])
  assert.deepEqual(brief(run([], { amount: 999 })), [['UNASSIGNED', null, null, 999, 'NONE']])
  const entry = (amount) => ({ amount })
  assert.deepEqual(invoicesThatAddUp([entry(5), entry(7), entry(11)], 12), [entry(7), entry(5)])
  assert.equal(invoicesThatAddUp([entry(5), entry(7), entry(6), entry(6)], 12), null, 'two ways')
})

test('a Lot number of two Phases names none, and a deduction stays to be told', () => {
  const twice = { lots: [...facts().lots, { id: 113, phaseId: 20, jobId: 1, number: '1' }] }
  assert.equal(run([{ job: '1300', lots: ['1'], amount: 400 }], { facts: twice })[0].kind, 'UNASSIGNED')
  assert.deepEqual(brief(run([{ text: 'Cleanup', amount: -45 }])), [['UNASSIGNED', null, null, -45, 'NONE']])
})

test('a deduction comes off what the check pays, wherever it is printed', () => {
  const lines = [{ job: '1300', phase: '2', lots: ['11'], amount: -75 }, { job: '1300', phase: '2', lots: ['11', '12'], draw: 1, amount: 1410 }]
  const found = run(lines)
  assert.deepEqual(brief(found), [['DRAW', 111, 1, -75, 'CHECK'], ['DRAW', 111, 1, 700, 'SURE'], ['DRAW', 112, 1, 710, 'SURE']])
  assert.equal(found[0].reason, 'Lot 011, Draw 1: $75.00 taken off')
  const invoice = run([{ invoice: '15001', amount: 1220 }, { text: 'Less 15001 back charge', amount: -20 }])
  assert.deepEqual([invoice[1].kind, invoice[1].amount, invoice[1].reason], ['INVOICE', -20, 'Invoice 15001: $20.00 taken off'])
  // Nothing was paid on that Lot: a person says where it goes, and its money is never lost.
  assert.deepEqual(brief(run([{ job: '1300', phase: '2', lots: ['12'], amount: -30 }])), [['UNASSIGNED', null, null, -30, 'NONE']])
})

test('a line that names no Lot of Valtrim can still be told by its amount', () => {
  // Draw 1 and Options of Phase 2, the only ones that add up to it; then the same with the cents rounded another way.
  const [first, ...rest] = run([{ text: '4410011-20 Example St', amount: 1465 }])
  assert.deepEqual([first.kind, first.lotId, first.level, rest.length], ['DRAW', 111, 'CHECK', 2])
  assert.equal(first.reason, 'Only Draw 1 + Options of Phase 2 of Job 1300 adds up to this amount')
  assert.equal(run([{ text: '4410011-20 Example St', amount: 1465.4 }])[0].reason, 'Draw 1 + Options of Phase 2 of Job 1300 is $0.40 less: it can be the rounding')
  assert.equal(run([{ text: '4410011-20 Example St', amount: 1467 }])[0].kind, 'UNASSIGNED')
})

test('the address of a house is its Lot, and the first Lot of a building can stand for all of it', () => {
  const housed = { lots: facts().lots.map((lot) => (lot.id === 111 ? { ...lot, address: '20 Example Street, Sampletown, CA' } : lot)) }
  assert.deepEqual(brief(run([{ text: 'PO 04958 20 EXAMPLE ST', amount: 700 }], { facts: housed })), [['DRAW', 111, 1, 700, 'SURE']])
  const all = run([{ text: '4410011-20 Example St', amount: 2075 }], { facts: housed })
  assert.deepEqual([all.length, all.reduce((sum, item) => sum + item.amount, 0), all[0].reason],
    [5, 2075, 'Only Draw 1 + Draw 2 + Options of Phase 2 of Job 1300 adds up to this amount. It only names Lot 011'])
  const [other] = run([{ text: '4410011-20 Example St', amount: 1900 }], { facts: housed })
  // Draw 1 + Draw 2 is $120 away and with the Options $175: too alike to choose one.
  assert.deepEqual([other.kind, other.phaseId, other.reason], ['PHASE', 20, 'Phase 2: it names Lot 011, but it is more than that Lot owes'])
})

test('a building paid at another price is the Draw that comes closest, with the difference to see', () => {
  const lots = facts().lots.map((lot) => (lot.id === 111 ? { ...lot, address: '20 Example Street, Sampletown, CA' } : lot))
  const priced = (one, two) => ({ lots, unbilled: [...draws(111, one, two), ...draws(112, one, two)] })
  const pay = (amount, one, two) => run([{ text: '4410011-20 Example St', amount }], { facts: priced(one, two) })
  const more = pay(1060, 500, 300)
  assert.deepEqual(brief(more), [['DRAW', 111, 1, 530, 'CHECK'], ['DRAW', 112, 1, 530, 'CHECK']])
  assert.equal(more[0].reason, 'Draw 1 of Phase 2 of Job 1300 is the closest, and the check pays $60.00 more. It only names Lot 011')
  assert.match(pay(940, 500, 100)[0].reason, /^Draw 1 of Phase 2 .* the check pays \$60\.00 less/)
  // More than 15% away, nothing is proposed. Without a Lot of the Phase on the line, neither.
  assert.equal(pay(1300, 500, 300)[0].kind, 'PHASE')
  assert.equal(run([{ text: 'Trim work', amount: 1060 }], { facts: priced(500, 300) })[0].kind, 'UNASSIGNED')
})

test('a whole check can be one invoice, also one that was already paid', () => {
  const lines = [{ text: 'House A', amount: 1000.5 }, { text: 'House B', amount: 234.5 }, { text: 'Expedited fee', amount: -15 }]
  assert.deepEqual(brief(run(lines)), [['INVOICE', 500, null, 1220, 'CHECK']])
  const paid = run(lines, { facts: { packages: [{ ...facts().packages[0], balance: 0 }] } })
  assert.deepEqual([paid.length, paid[0].packageId, paid[0].reason], [1, 500, 'Invoice 15001 is for this amount and was already paid'])
  assert.equal(guessBuilder(buildLedger({ ...facts(), jobs: facts().jobs.map((job) => (job.id === 1 ? { ...job, builder: 'Sample Brothers' } : job)) }), { payer: 'Sample Bros., Inc', lines: [] }), 7)
})

test('the Builder, by what the check names or by its name', () => {
  const ledger = buildLedger(facts())
  assert.equal(guessBuilder(ledger, { payer: 'Unknown Escrow', lines: [line({ invoice: '15001', amount: 1 })] }), 7)
  assert.equal(guessBuilder(ledger, { payer: 'EXAMPLE BUILDERS OF CALIFORNIA, INC.', lines: [] }), 8)
  assert.equal(guessBuilder(ledger, { payer: 'Somebody Else', lines: [] }), null)
  assert.equal(guessBuilder(ledger, { payer: 'A Payment Service, LLC', amount: 1220, lines: [] }), 7, 'the only invoice of $1,220.00')
  assert.deepEqual(referenceNumbers({ memo: 'PO 9001', lines: [line({ order: '77-120', text: 'Lot 4 PO 175307748' })] }), ['77120', '175307748', '9001'])
})
