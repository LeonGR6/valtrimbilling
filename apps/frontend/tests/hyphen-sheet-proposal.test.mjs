import assert from 'node:assert/strict'
import test from 'node:test'

import {
  FIELD_STATE,
  attentionOf,
  communitiesOf,
  confirmedForms,
  hyphenPhaseCode,
  learnFromMatches,
  lotKey,
  lotWork,
  matchOption,
  matchPlan,
  orderOptions,
  optionsToWrite,
  proposeCommunity,
  readableLocation,
  suggestPhase,
  toSheetOrder,
} from '../src/features/hyphen-orders/services/hyphenSheetProposal.js'

// Sample values, no real house or person.
const option = (id, code, description = code, price = 100) => ({ id, code, description, price })
const options = (base) => [
  option(base + 1, 'BATH01', 'Powder Room Bath - Black', 129),
  option(base + 2, 'BATH02', 'Secondary Bath - Black', 180),
  option(base + 3, 'DOOR01-01', 'Door Hardware - LADERA ROUND ROSETTE BLACK', 136),
  option(base + 4, 'DOOR01-02', 'Door Hardware - LADERA ROUND ROSETTE SATIN NICKEL', 136),
  option(base + 5, 'DOOR01-05', 'Door Hardware - LADERA SQUARE ROSETTE BLACK', 136),
]
const plans = [
  { id: 1, code: '4D', name: 'AD7', options: options(100) },
  { id: 2, code: '4E', name: 'AD7', options: options(200) },
  { id: 3, code: '2B', name: '2B', options: [] },
  { id: 4, code: '2', name: '2048', options: [] },
]
const line = (description, total, itemOptions = null, quantity = 1) => ({ description, total, quantity, item_options: itemOptions })
const place = (code, location, preferences = null) => [{ optionName: code, locations: [{ location, quantity: '0', preferences }] }]
const lines = [
  line('Finish Carpentry - Lot: 0025 - POWDERRM', 129, place('BATH01', 'POWDERRM')),
  line('Finish Carpentry - Lot: 0025 - BED2BATH', 180, place('BATH02', 'BED2BATH')),
  line('Finish Carpentry - Lot: 0025 - HALLBATH3RDFLR', 180, place('BATH02', 'HALLBATH3R')),
  line('Finish Carpentry - Lot: 0025 - PERPLAN', 138, place('DOOR01', 'PERPLAN', [
    { name: 'FIN', value: 'INDH-Satin Nickel' }, { name: 'STY', value: 'INDH-Ladera Lever Round Rosette' },
  ])),
  line('Finish Carpentry - Lot: 0025', 6000),
]
const order = (changes = {}) => ({
  orderId: 10, poNumber: 'PO-1', status: 'OPEN', builderId: 7, accountNumber: 'A', subdivision: 'Oak', jobId: 1,
  lot: '0025', plan: 'AD7 Tula', elevation: '38', swing: 'L', phase: 'Phase 001', address: '1 Sample St', lines, ...changes,
})
const lot = (changes = {}) => ({ id: 50, lotNumber: '25', planId: 2, reverse: false, address: null, optionIds: [], ...changes })
const job = (lots, id = 1, phase = {}) => ({
  id, code: `J${id}`, sequenceSheet: { plans, phases: lots ? [{ id: id * 10, name: '1', building: '', lots, ...phase }] : [] },
})
// Another Job of the builder, already matched: elevation 38 is letter E.
const otherOrder = order({ orderId: 9, jobId: 2, lot: '7', subdivision: 'Elm' })
const otherJob = job([lot({ id: 70, lotNumber: '7' })], 2, { name: '5' })
const propose = (target, extra = {}) => proposeCommunity({
  orders: [order(extra), otherOrder], mine: [order(extra)], job: target, jobs: [target, otherJob],
}).lots[0]

test('Lot numbers, Phases and places are read the way the Sheets write them', () => {
  assert.equal(lotKey('0025'), '25')
  assert.equal(lotKey('SB1024'), 'SB1024')
  assert.equal(lotKey('0'), '0')
  assert.equal(hyphenPhaseCode('Phase 001'), '1')
  assert.equal(hyphenPhaseCode('Ph L1-22'), 'L1-22')
  assert.equal(hyphenPhaseCode('Phase 00 (Models)'), 'M')
  assert.equal(readableLocation('HALLBATH3RDFLR'), '3rd floor')
  assert.equal(readableLocation('BED2BATH'), 'Bed 2 Bath')
  assert.equal(readableLocation('POWDERRM'), '')
  assert.equal(readableLocation('LOFT'), 'LOFT')
})

test('the Plan comes from its code and elevation, its name, or an elevation learned from other Lots', () => {
  const nothing = learnFromMatches([])
  assert.equal(matchPlan(order({ plan: '2-3398 (2-3398 B)', elevation: 'B' }), plans, nothing).plan.code, '2B')
  assert.equal(matchPlan(order({ plan: '2-2048 (Plan 2-2048)', elevation: 'See Start' }), plans, nothing).plan.code, '2')
  assert.equal(matchPlan(order({ plan: '0002', elevation: 'B' }), plans, nothing).plan.code, '2B')

  const unknown = matchPlan(order(), plans, nothing)
  assert.equal(unknown.plan, null)
  assert.deepEqual(unknown.candidates.map((plan) => plan.code), ['4D', '4E'])
  const learned = learnFromMatches([{ builderId: 7, elevation: '38', planCode: '1XE' }])
  assert.equal(matchPlan(order(), plans, learned).plan.code, '4E')
  // Two Lots that teach different letters teach nothing.
  const mixed = learnFromMatches([{ builderId: 7, elevation: '38', planCode: '1E' }, { builderId: 7, elevation: '38', planCode: '1D' }])
  assert.equal(matchPlan(order(), plans, mixed).plan, null)
})

test('a Phase is only trusted after it was right on two different Phases and never wrong', () => {
  const match = (hyphenPhase, phaseCode) => ({ builderId: 7, planCode: '', elevation: '', hyphenPhase, phaseCode })
  assert.equal(learnFromMatches([match('Phase 001', '1')]).phaseIsReliable(7), false)
  assert.equal(learnFromMatches([match('Phase 02', '2'), match('Phase 03', '3')]).phaseIsReliable(7), true)
  assert.equal(learnFromMatches([match('Phase 02', '2'), match('Phase 03', '3'), match('Phase 001', '5')]).phaseIsReliable(7), false)
})

test('the Options of an order are counted by code, with their places and finish', () => {
  const { options: found, problems } = orderOptions(lines)
  assert.deepEqual(found.map(({ code, quantity, locations }) => [code, quantity, locations]), [
    ['BATH01', 1, []], ['BATH02', 2, ['Bed 2 Bath', '3rd floor']], ['DOOR01', 1, []],
  ])
  assert.deepEqual(problems, [])
  assert.equal(matchOption(found[2], plans[1].options).option.code, 'DOOR01-02')
  assert.equal(matchOption({ code: 'DOOR01', words: [], preferences: [] }, plans[1].options).option, null)
  assert.match(matchOption({ code: 'NOPE', words: [], preferences: [] }, plans[1].options).reason, /not an Option of this Plan/)
})

test('a line that takes something out cancels its original, or is told', () => {
  const minus = line(lines[0].description, -129, null, -1)
  assert.equal(orderOptions([lines[0], minus]).options.length, 0)
  assert.equal(orderOptions([lines[1], minus]).problems.length, 1)
})

test('what the Sheet lacks or has different is filled in, and a complete Lot asks for nothing', () => {
  const empty = propose(job([lot()]))
  assert.equal(empty.plan.state, FIELD_STATE.SAME)
  assert.equal(lotWork(empty), 'UPDATE')
  assert.deepEqual(optionsToWrite(empty).map((row) => row.code), ['BATH01', 'BATH02', 'DOOR01-02'])

  const full = propose(job([lot({
    address: { text: '1 sample st' }, optionIds: [201, 202, 204], optionDetails: { 202: { quantity: 2, locations: ['3RD FLOOR', 'Bed 2 Bath'] } },
  })]))
  assert.equal(lotWork(full), 'DONE')
  assert.deepEqual(attentionOf(full), [])

  // One unit in the Sheet, two in the order; and an Option only the Sheet has, which stays and is told.
  const different = propose(job([lot({ optionIds: [201, 202, 203, 204] })]))
  assert.deepEqual(optionsToWrite(different).map((row) => [row.code, row.today.quantity, row.quantity]), [['BATH02', 1, 2]])
  assert.deepEqual(attentionOf(different), ['DOOR01-01 is in the Sheet but not in the order. It stays.'])
})

test('billed Options, another Plan and a repeated Lot are told and never written', () => {
  const billed = propose(job([lot()]), { optionsBilled: true })
  assert.equal(lotWork(billed), 'DONE')
  assert.match(attentionOf(billed)[0], /already billed/)

  const other = propose(job([lot({ planId: 1 })]))
  assert.equal(lotWork(other), 'DONE')
  assert.match(attentionOf(other)[0], /The Sheet has Plan 4D and Hyphen says 4E/)

  const repeated = propose(job([lot(), lot({ id: 51 })]))
  assert.equal(lotWork(repeated), 'DONE')
  assert.match(attentionOf(repeated)[0], /2 times/)
})

test('a cancelled order and a building order fill nothing', () => {
  assert.deepEqual(communitiesOf([order({ status: 'CANCELLED' })], []), [])
  const building = order({ lot: 'SB1024', plan: 'BLDG10 (BLDG10 - 6 PLEX)' })
  const result = proposeCommunity({ orders: [building], mine: [building], job: job([]), jobs: [] })
  assert.deepEqual([result.lots.length, result.buildings.length], [0, 1])
})

// Lot 25 is in Phase 1; Lot 26 came with it, or later, and is not in the Sheet.
const batch = { issueDate: '2026-12-17', taskName: 'Finish Carpentry [A _ 1]' }
const twoLots = (late = {}) => {
  const target = job([lot()])
  const mine = [order(batch), order({ ...batch, orderId: 11, lot: '0026', taskName: 'Finish Carpentry [A _ 2]', ...late })]
  return { target, lots: proposeCommunity({ orders: [...mine, otherOrder], mine, job: target, jobs: [target, otherJob] }).lots }
}

test('new Lots go to the Phase of the Lots sent with them; otherwise a person chooses', () => {
  const together = twoLots()
  const { phases } = together.target.sequenceSheet
  assert.deepEqual(suggestPhase(together.lots, phases), { phaseId: 10, name: '', reason: 'batch' })
  assert.deepEqual(suggestPhase(twoLots({ issueDate: '2027-01-20' }).lots, phases), { phaseId: null, name: '', reason: null })
  assert.deepEqual(suggestPhase(twoLots({ taskName: 'Exterior Doors' }).lots, phases), { phaseId: null, name: '', reason: null })

  // A builder that is always right about its Phase: an existing one, a new one, or one with several Buildings.
  const reliable = [{ isNew: true, batches: [], proposedPhase: '2' }]
  assert.deepEqual(suggestPhase(reliable, [{ id: 5, name: '2' }]), { phaseId: 5, name: '', reason: 'hyphen' })
  assert.deepEqual(suggestPhase(reliable, []), { phaseId: null, name: '2', reason: 'hyphen' })
  assert.equal(suggestPhase(reliable, [{ id: 5, name: '2' }, { id: 6, name: '2' }]).reason, null)
})

test('confirming saves each Phase once: its Lots updated, the new ones after them, the rest as it was', () => {
  const { target, lots } = twoLots()
  const phase = target.sequenceSheet.phases[0]
  phase.lots[0] = { ...phase.lots[0], optionIds: [205], reverse: true, elevation: 'C' }
  phase.lots.push({ id: 60, lotNumber: '', utilityName: 'B1', planId: 4, reverse: false, optionIds: [], isUtilityBuilding: true })
  const all = { phases: [phase], lots, target: { phaseId: 10 } }

  const [{ form }, ...others] = confirmedForms({ ...all, included: new Set(['25', '26']), reversed: new Set(['26']) })
  assert.equal(others.length, 0)
  assert.deepEqual(form.lots.map((row) => [row.id, row.lotNumber, row.planId, row.reverse, row.optionIds]), [
    [50, '25', 2, true, [205, 201, 202, 204]],
    [60, '', 4, false, []],
    [undefined, '26', 2, true, [201, 202, 204]],
  ])
  assert.equal(form.lots[0].elevation, 'C')
  assert.equal(form.lots[1].utilityName, 'B1')
  assert.deepEqual(form.lots[2].optionDetails['202'], { quantity: 2, locations: ['Bed 2 Bath', '3rd floor'] })

  // A Lot left out is not touched, and nothing chosen saves nothing.
  assert.deepEqual(confirmedForms({ ...all, included: new Set(['26']) })[0].form.lots[0].optionIds, [205])
  assert.deepEqual(confirmedForms({ ...all, included: new Set() }), [])
  // A new Phase takes only the new Lots; Reverse is off unless a person says it.
  const separate = confirmedForms({ ...all, included: new Set(['25', '26']), target: { phaseId: null, name: '7', building: '' } })
  assert.deepEqual(separate.map((entry) => [entry.phase?.id ?? null, entry.form.phaseName, entry.form.lots.length]), [[10, '1', 2], [null, '7', 1]])
  assert.equal(separate[1].form.lots[0].reverse, false)
  // A Plan chosen by hand has other Options: none is written.
  assert.deepEqual(confirmedForms({ ...all, included: new Set(['26']), planIds: { 26: 1 } })[0].form.lots[2].optionIds, [])
})

test('an order without a Job shows its Lots with nothing to write', () => {
  const alone = order({ jobId: null })
  const { lots } = proposeCommunity({ orders: [alone], mine: [alone], job: null, jobs: [] })
  assert.deepEqual([lots[0].isNew, lots[0].plan.state, lots[0].address.proposed], [true, 'ASK', '1 Sample St'])
})

test('the order is read from the database row', () => {
  const read = toSheetOrder({ order_id: '5', job_id: null, po_number: 'P', lines: null })
  assert.deepEqual([read.orderId, read.jobId, read.lines], [5, null, []])
})

// --- Options written in the lines ------------------------------------------------------------------------

const codedPlans = [{ id: 1, code: '4D', name: 'AD7', options: [option(1, 'DOOR-FIN001', 'Hardware - Upg 1', 0), option(2, 'DOOR-FIN002', 'Hardware - Upg 2', 0), option(3, 'CLOS-OMIT01', 'Omit Shelves', -50), option(4, 'ROOM-NEXT01', 'Next room', 900)] }]
const codedLine = (code, description, total, quantity = 1) => line(`${code}_${code}: ${description}`, total, null, quantity)
const codedLot = (orders, lotChanges = {}) => {
  const target = { ...job([lot({ planId: 1, optionIds: [4], ...lotChanges })]) }
  target.sequenceSheet = { ...target.sequenceSheet, plans: codedPlans }
  const mine = orders.map((changes, index) => order({ orderId: 10 + index, plan: '4D', elevation: 'D', ...changes }))
  return { target, found: proposeCommunity({ orders: mine, mine, job: target, jobs: [target] }).lots[0] }
}

test('the Options of every order of the Lot are filled in together, and saved with what the Lot had', () => {
  const { target, found } = codedLot([
    { lines: [codedLine('CLOS-OMIT01', 'Omit Shelves', -50)] },
    { lines: [codedLine('DOOR-FIN002', 'Hardware - Upg 2', 0), codedLine('BATH-PKG000', 'Bathroom - Std', 0)] },
  ])
  assert.deepEqual(optionsToWrite(found).map((row) => row.code), ['DOOR-FIN002', 'CLOS-OMIT01'])
  // These orders list only a part: an Option that only the Sheet has is not a question.
  assert.deepEqual(attentionOf(found), [])
  const [{ form }] = confirmedForms({ phases: target.sequenceSheet.phases, lots: [found], included: new Set([found.key]) })
  assert.deepEqual([...form.lots[0].optionIds].sort(), [2, 3, 4])
})

test('another price, an Option out of the Plan or another finish on the Lot is asked and not written', () => {
  const { found } = codedLot([{
    lines: [codedLine('CLOS-OMIT01', 'Omit Shelves', -60), codedLine('HOUS-ADU002', 'Detached unit', 900), codedLine('DOOR-FIN002', 'Hardware - Upg 2', 0)],
  }], { optionIds: [1, 4] })
  assert.deepEqual(optionsToWrite(found), [])
  assert.deepEqual(attentionOf(found), [
    'CLOS-OMIT01 Omit Shelves, -$60.00: -$50.00 in Valtrim, and not on the Lot.',
    'HOUS-ADU002 Detached unit, $900.00: Not an Option of its Plan.',
    'DOOR-FIN002 Hardware - Upg 2, $0.00: The Lot has DOOR-FIN001.',
  ])
})

test('the newest order decides the finish, and a line taken out is not filled in', () => {
  const { found } = codedLot([
    { lines: [codedLine('DOOR-FIN001', 'Hardware - Upg 1', 0)] },
    { lines: [codedLine('DOOR-FIN002', 'Hardware - Upg 2', 0), codedLine('CLOS-OMIT01', 'Omit Shelves', -50), codedLine('CLOS-OMIT01', 'Omit Shelves', 50, -1)] },
  ])
  assert.deepEqual(optionsToWrite(found).map((row) => row.code), ['DOOR-FIN002'])
})

test('a different quantity is changed, and nothing is asked once the Lot has it all', () => {
  const twice = [{ lines: [codedLine('CLOS-OMIT01', 'Omit Shelves', -100, 2)] }]
  const [row] = optionsToWrite(codedLot(twice, { optionIds: [3] }).found)
  assert.deepEqual([row.state, row.quantity, row.today.quantity], [FIELD_STATE.CHANGE, 2, 1])
  const done = codedLot(twice, { optionIds: [3], optionDetails: { 3: { quantity: 2, locations: [] } } }).found
  assert.equal(lotWork(done), 'DONE')
})
