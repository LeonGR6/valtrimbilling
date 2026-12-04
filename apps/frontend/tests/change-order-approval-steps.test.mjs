import assert from 'node:assert/strict'
import test from 'node:test'

import {
  canAnnounceApproval,
  describeApprovalEmailHistory,
  describeApprovalEmailSent,
  toApprovalEmailRecord,
} from '../src/features/change-orders/services/changeOrderEmailRecord.js'
import {
  EVENT_MODES,
  describeEventLots,
  describeWaiting,
  distinctScopes,
  eachLineProblems,
  eventsCreatedNotice,
  groupUnscheduledByJob,
  toCreateEventsRpc,
  toUnscheduledChangeOrder,
} from '../src/features/change-orders/services/changeOrderEventRecord.js'
import {
  changeOrderPoNumbers,
  pdfPageUrl,
  poDocuments,
  poNumberKey,
} from '../src/features/change-orders/services/changeOrderPoDocuments.js'

// The email that announces an approval ---------------------------------------------------------------------

test('only an approved Extra / CO is announced as approved', () => {
  assert.equal(canAnnounceApproval('APPROVED'), true)
  for (const status of ['DRAFT', 'PENDING', 'CANCELLED']) assert.equal(canAnnounceApproval(status), false)
})

test('what was sent says to whom and from which mailbox', () => {
  assert.equal(
    describeApprovalEmailSent({ recipients: ['jo@x.com', 'sam@x.com'], sentFrom: 'office@x.com' }),
    'Email sent to jo@x.com, sam@x.com from office@x.com.',
  )
  assert.equal(describeApprovalEmailSent({ recipients: ['jo@x.com'] }), 'Email sent to jo@x.com.')
})

test('the record of the approval emails reads newest first', () => {
  const records = [
    { id: 'b', line_count: 3, recipients: ['jo@x.com'], subject: 'Approved', sent_from: 'office@x.com', sent_at: '2026-12-03T18:00:00Z' },
    { id: 'a', line_count: 3, recipients: ['sam@x.com'], subject: 'Approved', sent_from: 'office@x.com', sent_at: '2026-12-02T18:00:00Z' },
  ].map(toApprovalEmailRecord)
  assert.deepEqual(records[0], {
    id: 'b',
    lineCount: 3,
    recipients: ['jo@x.com'],
    subject: 'Approved',
    sentFrom: 'office@x.com',
    sentAt: '2026-12-03T18:00:00Z',
  })
  const when = (value) => value.slice(0, 10)
  assert.equal(describeApprovalEmailHistory(records, when), 'Emailed on 2026-12-03 to jo@x.com (1 earlier email)')
  assert.equal(describeApprovalEmailHistory(records.slice(0, 1), when), 'Emailed on 2026-12-03 to jo@x.com')
  assert.equal(describeApprovalEmailHistory([], when), '')
})

// One event for each line ----------------------------------------------------------------------------------

test('one event for each line needs one date, and none in the past', () => {
  const today = '2026-12-03'
  assert.deepEqual(
    eachLineProblems({ lineIds: ['1', '2'], dates: {}, note: '' }, { today }),
    [{ field: 'dates', message: 'Choose the date of at least one event.' }],
  )
  assert.deepEqual(eachLineProblems({ lineIds: ['1', '2'], dates: { 1: '2026-12-10' }, note: '' }, { today }), [])
  assert.deepEqual(
    eachLineProblems({ lineIds: ['1', '2'], dates: { 1: '2026-12-10', 2: '2026-12-01' }, note: '' }, { today }),
    [{ field: 'date:2', message: 'The date cannot be before today.' }],
  )
  assert.deepEqual(
    eachLineProblems({ lineIds: ['1'], dates: { 1: '12/10/2026' }, note: 'x'.repeat(501) }, { today })
      .map((problem) => problem.field),
    ['date:1', 'note'],
  )
})

test('each line with a date becomes its own event, in the order of the lines', () => {
  assert.deepEqual(
    toCreateEventsRpc('7', {
      lineIds: ['12', '10', '11'],
      dates: { 10: '2026-12-11', 12: '2026-12-10', 11: '' },
      note: '  Bring the ladder ',
    }),
    {
      p_change_order_id: 7,
      p_events: [
        { scheduled_date: '2026-12-10', line_ids: [12], note: 'Bring the ladder' },
        { scheduled_date: '2026-12-11', line_ids: [10], note: 'Bring the ladder' },
      ],
    },
  )
  assert.equal(toCreateEventsRpc(7, { lineIds: ['1'], dates: { 1: '2026-12-10' }, note: '' }).p_events[0].note, null)
  assert.deepEqual(Object.keys(EVENT_MODES), ['ONE', 'EACH'])
})

test('the notice of several events counts them', () => {
  assert.equal(eventsCreatedNotice(1), 'The CO event was created. It is on the Production Calendar.')
  assert.equal(eventsCreatedNotice(3), '3 CO events were created. They are on the Production Calendar.')
})

// The approved Extras / COs still waiting for an event -----------------------------------------------------

const waitingRow = (extra = {}) => ({
  change_order_id: 40,
  change_order_number: 'CO-0040',
  po_co_number: '4400102/247',
  approved_at: '2026-12-02T18:00:00Z',
  job_id: 3,
  job_code: '1295',
  community: 'Indigo',
  builder_id: 2,
  builder_name: 'Olson',
  lines: [
    { line_id: 101, lot_id: 11, phase_code: '2', building: '1', lot_number: '1', plan_code: 'A', location: null, scope_of_work: 'Attic ladder' },
    { line_id: 102, lot_id: 12, phase_code: '2', building: '1', lot_number: '2', plan_code: 'A', location: null, scope_of_work: 'Attic  ladder' },
    { line_id: 103, lot_id: null, phase_code: null, building: null, lot_number: null, plan_code: null, location: 'Sales Office', scope_of_work: 'Counter' },
  ],
  ...extra,
})

test('a waiting Extra / CO reads its lines like the lines of an event', () => {
  const order = toUnscheduledChangeOrder(waitingRow())
  assert.equal(order.id, 40)
  assert.equal(order.number, 'CO-0040')
  assert.equal(order.poCoNumber, '4400102/247')
  assert.deepEqual(order.lines[0], {
    id: 101, lotId: 11, isPlace: false, phase: '2', building: '1', lot: '1', plan: 'A', location: '', scope: 'Attic ladder',
  })
  assert.equal(order.lines[2].isPlace, true)
  // The same words the events use for what they hold.
  assert.equal(describeEventLots(order.lines), 'Phase 2, Building 1: Lots 1, 2 · Sales Office')
  assert.equal(describeWaiting(order.lines), '2 lots and 1 other line')
  assert.equal(describeWaiting(order.lines.slice(0, 1)), '1 lot')
  assert.equal(describeWaiting(order.lines.slice(2)), '1 line without a lot')
  assert.deepEqual(distinctScopes(order.lines), ['Attic ladder', 'Counter'])
})

test('the waiting Extras / COs are grouped by Job, oldest approval first', () => {
  const groups = groupUnscheduledByJob([
    toUnscheduledChangeOrder(waitingRow({ change_order_id: 41, change_order_number: 'CO-0041', approved_at: '2026-12-03T10:00:00Z' })),
    toUnscheduledChangeOrder(waitingRow({ change_order_id: 9, change_order_number: 'CO-0009', job_id: 8, job_code: '101', community: 'Oak Park' })),
    toUnscheduledChangeOrder(waitingRow()),
  ])
  assert.deepEqual(groups.map((group) => group.jobCode), ['101', '1295'])
  assert.deepEqual(groups[1].orders.map((order) => order.number), ['CO-0040', 'CO-0041'])
  assert.equal(groups[1].lineCount, 6)
  assert.equal(groups[0].community, 'Oak Park')
})

// The PDFs of the builder's POs -----------------------------------------------------------------------------

const file = (id, name) => ({ id, name, bucket: 'change-order-pos', storagePath: `jobs/3/${id}.pdf` })

const order = (id, fileId, number, pages = []) => ({ id, fileId, number, kindLabel: 'Field PO', pages })

const lotOnlyPo = { poId: 6, number: '4400102/247', kindLabel: 'Change Order', level: 'LOT', lots: ['3'], places: 0, file: file('f1', 'indigo.pdf') }

test('the PDFs to show are only the POs of the Extra / CO: behind its lines, then those with its number', () => {
  const documents = poDocuments({
    pos: [
      { poId: 5, number: '4400102/250', kindLabel: 'Change Order', level: 'NUMBER', lots: ['1', '2'], places: 0, file: file('f1', 'indigo.pdf') },
      // Another number that only shares Lot 3: another Extra / CO's, left out once this one has its own.
      lotOnlyPo,
      { poId: 9, number: '', kindLabel: 'Work Order', level: 'AMOUNT', lots: [], places: 1, file: file('f4', 'office.pdf') },
    ],
    orders: [
      order(5, 'f1', '4400102/250', [4, 3]),
      order(6, 'f1', '4400102/247', [1]),
      // Carries the PO number of a line, written another way: offered although no line matched it.
      order(7, 'f3', '50594102 ', [2]),
      // Another order of the Job: never offered.
      order(8, 'f2', '50594999'),
    ],
    files: [file('f1', 'indigo.pdf'), file('f2', 'other.pdf'), file('f3', 'lot 1.pdf'), file('f4', 'office.pdf')],
    numbers: changeOrderPoNumbers({ poCoNumber: '4400102 / 250', lines: [{ poNumber: '5059-4102' }] }),
  })
  assert.deepEqual(documents.map((item) => item.key), ['po-5', 'po-9', 'po-7'])
  assert.deepEqual(
    documents.map((item) => [item.title, item.subtitle, item.file.name, item.page, item.level]),
    [
      ['Change Order 4400102/250', 'Lots 1, 2', 'indigo.pdf', 3, 'NUMBER'],
      ['Work Order (no number printed)', '1 line with no Lot', 'office.pdf', 1, 'AMOUNT'],
      ['Field PO 50594102 ', 'Same number as this Extra / CO', 'lot 1.pdf', 2, 'NUMBER'],
    ],
  )
})

test('a PO that only shares a Lot is shown while the Extra / CO has none with its own number', () => {
  const documents = poDocuments({
    pos: [lotOnlyPo],
    orders: [order(6, 'f1', '4400102/247', [1])],
    files: [file('f1', 'indigo.pdf')],
    numbers: changeOrderPoNumbers({ poCoNumber: '', lines: [] }),
  })
  assert.deepEqual(documents.map((item) => [item.key, item.level]), [['po-6', 'LOT']])
})

test('an Extra / CO without a PO of its own offers no PDF, however many the Job has', () => {
  const files = [file('f1', 'a.pdf'), file('f2', 'b.pdf')]
  const orders = [order(1, 'f1', 'A-1'), order(2, 'f2', 'B-2')]
  assert.deepEqual(poDocuments({ pos: [], orders, files, numbers: [] }), [])
  assert.deepEqual(poDocuments({ pos: [], orders, files, numbers: ['C3'] }), [])
  assert.deepEqual(poDocuments(), [])
})

test('the numbers of an Extra / CO are its PO / CO # and its lines\' PO numbers, compared without spaces or signs', () => {
  assert.equal(poNumberKey(' 4400102/247 '), '4400102247')
  assert.equal(poNumberKey('fpo-778812'), 'FPO778812')
  assert.deepEqual(
    changeOrderPoNumbers({ poCoNumber: '4400102/247', lines: [{ poNumber: '4400102 247' }, { poNumber: 'X-9' }, {}] }),
    ['4400102247', 'X9'],
  )
  assert.deepEqual(changeOrderPoNumbers(null), [])
})

test('a PDF opens at the page of its order', () => {
  assert.equal(pdfPageUrl('blob:abc', 3), 'blob:abc#page=3&navpanes=0&view=FitH')
  assert.equal(pdfPageUrl('blob:abc', 1), 'blob:abc#navpanes=0&view=FitH')
  assert.equal(pdfPageUrl('blob:abc', null), 'blob:abc#navpanes=0&view=FitH')
})
