import test from 'node:test'
import assert from 'node:assert/strict'
import { packageEmailScope } from '../src/features/draw-invoice/utils/packageEmailScope.js'
import {
  MAX_MESSAGE_LENGTH,
  MAX_SUBJECT_LENGTH,
  defaultSubmissionMessage,
  defaultSubmissionSubject,
} from '../src/features/draw-invoice/services/packageSubmissionRecord.js'

const DRAW_NAMES = ['EXTERIOR FRAMES', 'MATERIAL DELIVERED', 'INSTALLED MATERIAL']
const drawLines = (lots, draws, place = {}) => lots.flatMap((lot) => draws.map((number) => ({
  phaseCode: '5', building: '5', lotId: Number(lot), drawId: number, lotNumber: String(lot),
  drawIndex: number - 1, drawName: DRAW_NAMES[number - 1], isUtilityBuilding: false, ...place,
})))
const email = (record, options, extra = {}) => {
  const context = {
    invoiceNumber: '15031', jobCode: '1323', community: 'EL MONTE', netAmount: 26653.95,
    scope: packageEmailScope({ packageNumber: 'DP-00000418', packageType: 'DRAW', ...record }, options), ...extra,
  }
  return { subject: defaultSubmissionSubject(context), message: defaultSubmissionMessage(context) }
}

test('the email names the community and Phase, and sums up the Building, Lots and Draws', () => {
  assert.deepEqual(email({ persistedDrawLines: drawLines([23, 24, 25, 26], [1, 2, 3]) }), {
    subject: 'EL MONTE Phase 5 - INVOICE 15031',
    message: [
      'Hello,', '',
      'Please find attached Invoice 15031 for EL MONTE (Job #1323).', '',
      'Phase 5 · Building 5',
      'Lots 23–26',
      'Draw 1 - EXTERIOR FRAMES',
      'Draw 2 - MATERIAL DELIVERED',
      'Draw 3 - INSTALLED MATERIAL', '',
      'Invoice amount: $26,653.95', '',
      'Thank you.',
    ].join('\n'),
  })
})

test('each Phase and Building has its own lines, and a Draw on only some Lots says which', () => {
  const { subject, message } = email({ persistedDrawLines: [
    ...drawLines([10], [1], { phaseCode: '10', building: null }),
    ...drawLines([1, 2, 3], [1], { phaseCode: '2', building: 'A' }),
    ...drawLines([3], [2], { phaseCode: '2', building: 'A' }),
  ] })

  assert.equal(subject, 'EL MONTE Phases 2, 10 - INVOICE 15031')
  assert.ok(message.includes(
    'Phase 2 · Building A\nLots 1–3\nDraw 1 - EXTERIOR FRAMES\nDraw 2 - MATERIAL DELIVERED: Lot 3\n\nPhase 10\nLot 10\nDraw 1',
  ))
})

test('Hardware and Utility billed by event, and Utility Buildings, are part of the summary', () => {
  const { message } = email({
    persistedDrawLines: [
      ...drawLines([1], [1]),
      ...drawLines(['UTILITY-1'], [1], { isUtilityBuilding: true, utilityLabel: 'Utility 1' }),
    ],
    persistedHardwareLines: [{ phaseCode: '5', building: '5', lotNumber: '1', hardwareEventType: 'EXT' }],
  })

  assert.match(message, /Lot 1 · Utility 1\nDraw 1 - EXTERIOR FRAMES\nHardware \(Exterior Frames\): Lot 1/)
})

test('an Extra / CO says its Lots or places and its Scope of Work', () => {
  const { subject, message } = email({ packageNumber: 'CP-00000423', packageType: 'CHANGE_ORDER' }, { changeOrderLines: [
    { isPlace: false, phase: '1', building: '1', lot: '3', scope: 'Install interior\n door' },
    { isPlace: true, phase: '', building: '', location: 'Clubhouse', scope: 'Replace trim' },
  ] })

  assert.equal(subject, 'EL MONTE Phase 1 - INVOICE 15031')
  assert.match(message, /Phase 1 · Building 1\nLot 3\nInstall interior door/)
  assert.match(message, /Clubhouse\nReplace trim/)
})

test('a Retention Release reads its Draws from the Packages that billed them', () => {
  const packages = [{ id: 7, packageNumber: 'DP-00000007', persistedDrawLines: drawLines([1, 2], [1, 2]) }]
  const sourceLines = [1, 2].map((lot) => ({ sourcePackageId: 7, sourceLotId: lot, sourceDrawId: 2 }))
  const { message } = email({ packageType: 'RETENTION_RELEASE', retentionRelease: { sourceLines } }, { packages })

  assert.match(message, /Phase 5 · Building 5\nLots 1, 2\nDraw 2 - MATERIAL DELIVERED\n/)
  assert.doesNotMatch(message, /Draw 1/)
})

test('Options and Price Adjustments say their Lots', () => {
  const line = { phaseCode: '3', building: '', lotNumber: '8' }
  assert.match(email({ packageType: 'OPTIONS', persistedOptionLines: [line, line] }).message, /Phase 3\nLot 8\n\n/)
  assert.match(
    email({ packageType: 'PRICE_ADJUSTMENT', priceAdjustment: { lines: [{ ...line, drawNumber: 2 }] } }).message,
    /Phase 3\nLot 8\nDraw 2\n/,
  )
})

test("the Package's own number is never in the email, with or without an invoice", () => {
  const record = { persistedDrawLines: drawLines([1], [1]) }
  const pending = email(record, {}, { invoiceNumber: null, netAmount: null })

  assert.equal(pending.subject, 'EL MONTE Phase 5 - INVOICE')
  assert.match(pending.message, /attached the invoice for/)
  assert.doesNotMatch(pending.message, /Invoice amount/)
  for (const { subject, message } of [pending, email(record)]) {
    assert.doesNotMatch(subject + message, /DP-|Package/)
  }
})

test('a very large Package still fits in the subject and the message', () => {
  const persistedDrawLines = Array.from({ length: 90 }, (_, index) => (
    drawLines([index + 1], [1, 2, 3], { phaseCode: String(index + 1), building: String(index + 1) })
  )).flat()
  const { subject, message } = email({ persistedDrawLines })

  assert.equal(subject, 'EL MONTE - INVOICE 15031')
  assert.ok(subject.length <= MAX_SUBJECT_LENGTH && message.length <= MAX_MESSAGE_LENGTH)
  assert.match(message, /Phase 90/)
})
