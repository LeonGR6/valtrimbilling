import assert from 'node:assert/strict'
import test from 'node:test'
import { filterBillableOrders } from '../src/features/change-orders/utils/packageOrders.js'
import { packageNumberForms, withShortPackageNumbers } from '../src/features/draw-invoice/utils/packageNumber.js'

test('a Package number loses the zeros in front, and nothing else does', () => {
  assert.equal(withShortPackageNumbers('CP-00000424'), 'CP-424')
  assert.equal(withShortPackageNumbers('see dp-00000100 and RP-92'), 'see dp-100 and RP-92')
  assert.equal(withShortPackageNumbers('CO-0019 PO 000230 #0012'), 'CO-0019 PO 000230 #0012')
  assert.equal(withShortPackageNumbers(null), '')
})

test('the history is searched with both ways to write it', () => {
  assert.deepEqual(packageNumberForms(' dp-427 '), ['dp-427', 'dp-00000427'])
  assert.deepEqual(packageNumberForms('DP-00000427'), ['DP-427', 'DP-00000427'])
  assert.equal(packageNumberForms('CO-0019'), null)
  assert.equal(packageNumberForms('dp-427,id.eq.1'), null)
  assert.equal(packageNumberForms(''), null)
})

test('an Extra / CO is found by its Package, written either way', () => {
  const orders = [{ id: 1, number: 'CO-0019', status: 'APPROVED', invoicePackageNumber: 'CP-424' }]
  for (const search of ['CP-424', 'cp-00000424', '424', 'co-0019']) assert.equal(filterBillableOrders(orders, { search }).length, 1, search)
  assert.equal(filterBillableOrders(orders, { search: 'CP-00000425' }).length, 0)
})
