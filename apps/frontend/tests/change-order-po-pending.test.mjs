import assert from 'node:assert/strict'
import test from 'node:test'

import { formPoDocuments } from '../src/features/change-orders/services/changeOrderPoDocuments.js'
import { openOrderCount, pendingPoItems } from '../src/features/change-orders/utils/poImport.js'

const pdf = (key, fields) => ({ key, fresh: false, phase: 'ready', busy: false, jobId: 7, outcomes: {}, ...fields })

test('"To create" lists the PDFs waiting for their Job and the ones with orders still to create', () => {
  const items = [
    pdf('waiting', { jobId: null }),
    pdf('review', { outcomes: { 1: { state: 'review' }, 2: { state: 'created' } } }),
    pdf('ready', { outcomes: { 3: { state: 'ready' } } }),
    pdf('charged', { outcomes: { 4: { state: 'charged' } } }),
    pdf('done', { outcomes: { 5: { state: 'created' }, 6: { state: 'exists' } } }),
    pdf('unread', { phase: 'failed', jobId: null }),
    pdf('reading', { phase: 'reading', jobId: null }),
    pdf('uploading now', { fresh: true, jobId: null }),
    pdf('creating', { busy: true, outcomes: { 7: { state: 'creating' } } }),
  ]
  assert.deepEqual(pendingPoItems(items).map((item) => item.key), ['waiting', 'review', 'ready', 'charged'])
  assert.equal(openOrderCount(items[1]), 1)
  assert.equal(openOrderCount(items[4]), 0)
  assert.equal(openOrderCount({}), 0)
})

test('the form shows the PO it was filled from first, then the orders with its PO / CO #', () => {
  const files = [{ id: 'f1', name: 'CO #3.pdf' }, { id: 'f2', name: 'Other.pdf' }]
  const order = (id, fileId, number, pages = [1]) => ({ id, fileId, number, pages, kindLabel: 'Change Order' })
  const orders = [
    order(10, 'f1', 'CO-3', [2, 3]),
    order(11, 'f2', 'CO 3'),
    order(12, 'f2', 'Other'),
    order(13, 'missing', 'CO-3'),
  ]
  const documents = formPoDocuments({ orders, files, poCoNumber: 'co3', orderId: '12' })
  assert.deepEqual(documents.map((item) => [item.poId, item.page, item.subtitle, item.file.name]), [
    [12, 1, 'Filled from this order', 'Other.pdf'],
    [10, 2, 'Same number as this Extra / CO', 'CO #3.pdf'],
    [11, 1, 'Same number as this Extra / CO', 'Other.pdf'],
  ])
  assert.deepEqual(formPoDocuments({ orders, files, poCoNumber: '', orderId: '' }), [])
  assert.equal(formPoDocuments({ orders: [order(14, 'f1', '')], files, orderId: '14' })[0].title, 'Change Order (no number printed)')
})
