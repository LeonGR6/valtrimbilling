import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CHANGE_ORDER_RELEASE,
  CONDITIONAL_FINAL_TYPE,
  CONDITIONAL_PROGRESS_TYPE,
  buildChangeOrderFinalNote,
  chooseRelease,
  startingChangeOrderRelease,
} from '../src/features/release-templates/services/packageRelease.js'
import { pickStoredBundleDocuments } from '../src/features/draw-invoice/services/packageBundle.js'
import {
  describeChangeOrderPo,
  pageIndexesToKeep,
  pickChangeOrderPos,
} from '../src/features/change-orders/utils/changeOrderPackagePos.js'
import { changeOrderPackageStage, changeOrderPackageWarnings } from '../src/features/change-orders/utils/packageOrders.js'

const templates = [
  { releaseType: CONDITIONAL_PROGRESS_TYPE, id: 'progress' },
  { releaseType: CONDITIONAL_FINAL_TYPE, id: 'final' },
]
const changeOrderValues = {
  packageType: 'CHANGE_ORDER',
  finalRelease: { applicable: false, isFinal: false, reason: null, scopes: [] },
}

test('the Package of an Extra / CO uses the Release the person chose, Progress unless Final is chosen', () => {
  const progress = chooseRelease(changeOrderValues, templates)
  assert.equal(progress.state, 'ready')
  assert.equal(progress.template.id, 'progress')
  assert.equal(progress.changeOrder, true)
  assert.equal(progress.isFinal, false)

  const final = chooseRelease(changeOrderValues, templates, { changeOrderReleaseType: CHANGE_ORDER_RELEASE.FINAL })
  assert.equal(final.template.id, 'final')
  assert.equal(final.isFinal, true)

  const missing = chooseRelease(changeOrderValues, templates.slice(0, 1), { changeOrderReleaseType: CHANGE_ORDER_RELEASE.FINAL })
  assert.equal(missing.state, 'missing_template')
})

test('a Draw Package still gets its Release from the Builder setup', () => {
  const values = { packageType: 'DRAW', finalRelease: { applicable: true, isFinal: true, reason: null, scopes: [] } }
  assert.equal(chooseRelease(values, templates, { changeOrderReleaseType: CHANGE_ORDER_RELEASE.PROGRESS }).template.id, 'final')
})

test('an Extra / CO Package starts with the Release already generated, and its Final says what it is for', () => {
  const label = (type) => (type === CONDITIONAL_FINAL_TYPE ? 'Conditional Final' : 'Conditional Progress')
  assert.equal(startingChangeOrderRelease([], label), CHANGE_ORDER_RELEASE.PROGRESS)
  assert.equal(startingChangeOrderRelease([{ label: 'Conditional Final' }], label), CHANGE_ORDER_RELEASE.FINAL)
  assert.equal(
    buildChangeOrderFinalNote({ poCoNumber: ' 62275 OP-001 ' }),
    'Final release for Extra / Change Order 62275 OP-001',
  )
  // Our own number never reaches the Builder.
  assert.equal(
    buildChangeOrderFinalNote({ changeOrderNumber: 'CO-0073' }),
    'Final release for this Extra / Change Order',
  )
})

test('the POs of an Extra / CO: the surest of each line, once each, by number', () => {
  const match = (poId, lineId, isBest, number = `CO #${poId}`) => ({
    poId, lineId, isBest, number, kindLabel: 'Change Order', file: { id: `f${poId}`, name: `${poId}.pdf`, storagePath: `p/${poId}.pdf` },
  })
  const pos = pickChangeOrderPos([match(10, 1, true), match(10, 2, true), match(3, 3, true), match(7, 1, false)])
  assert.deepEqual(pos.map((po) => [po.poId, po.lineCount]), [[3, 1], [10, 2]])
})

test('only the pages of the order are kept, all of them when they were not read', () => {
  assert.deepEqual(pageIndexesToKeep([3, 2, 3], 5), [1, 2])
  assert.deepEqual(pageIndexesToKeep([], 3), [0, 1, 2])
  assert.deepEqual(pageIndexesToKeep([9], 3), [0, 1, 2])
  assert.match(
    describeChangeOrderPo({ kindLabel: 'Change Order', number: '3', pages: [2], file: { name: 'CO #3.pdf' } }),
    /page 2 of CO #3\.pdf/u,
  )
})

test('a generated Extra / CO Package is joined Release, invoice, then its POs', () => {
  const parts = pickStoredBundleDocuments({
    hasInvoice: true,
    releases: [{ completedAt: '2026-12-07', file: { id: 'r' } }],
    purchaseOrders: [{ poId: 3, file: { id: 'po' } }],
    releaseFirst: true,
  })
  assert.deepEqual(parts.map((part) => part.key), ['release', 'invoice', 'purchase-order'])
  assert.equal(parts[2].order.poId, 3)

  const draw = pickStoredBundleDocuments({ hasInvoice: true, releases: [{ completedAt: 'x', file: {} }] })
  assert.deepEqual(draw.map((part) => part.key), ['invoice', 'release'])
})

test('where the Package of an Extra / CO stands', () => {
  const base = { status: 'APPROVED', invoicePackageId: null }
  assert.equal(changeOrderPackageStage(base).stage, 'NOT_INVOICED')
  assert.equal(changeOrderPackageStage({ ...base, status: 'CANCELLED' }), null)
  assert.equal(changeOrderPackageStage({ ...base, invoicePackageId: 5, invoiceQuickbooksStatus: 'NOT_CREATED' }).stage, 'CREATED')
  assert.equal(changeOrderPackageStage({ ...base, invoicePackageId: 5, invoiceQuickbooksStatus: 'CREATED' }).stage, 'INVOICED')
  const generated = changeOrderPackageStage(
    { ...base, invoicePackageId: 5, invoiceQuickbooksStatus: 'CREATED', packageRelease: { label: 'Conditional Final', completedAt: '2026-12-07T10:00:00Z' } },
    { formatDate: (value) => `on ${value}` },
  )
  assert.equal(generated.stage, 'GENERATED')
  assert.equal(generated.detail, 'Final · on 2026-12-07')
})

test('what the Package PDF of an Extra / CO would miss is told before its dialog opens', () => {
  const keys = (readiness) => changeOrderPackageWarnings(readiness).map((warning) => warning.key)
  assert.deepEqual(keys(null), [])
  assert.deepEqual(keys({ releaseTypes: [CONDITIONAL_PROGRESS_TYPE], hasPo: true }), [])
  assert.deepEqual(keys({ releaseTypes: [CONDITIONAL_FINAL_TYPE], hasPo: false }), ['po'])
  assert.deepEqual(keys({ releaseTypes: ['SomethingElse'], hasPo: true }), ['release'])
  assert.deepEqual(keys({ releaseTypes: [], hasPo: false }), ['release', 'po'])
})
