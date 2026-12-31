import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequestedWorkItem } from '../src/features/customer-service/utils/newRequestPrototype.js'
import {
  autoDurationFor,
  duplicateWorkItemsText,
  durationHelperText,
  expandedIndexAfterRemoval,
  withWorkItemChanged,
  withoutWorkItem,
  workItemDescriptionCounter,
} from '../src/features/customer-service/utils/requestWorkItems.js'

// The work items of the request window and the duration they suggest (M9 block 5, 8 Dec 2026).
const items = (...descriptions) => descriptions.map((description, index) => createRequestedWorkItem({
  itemNumber: index + 1, description,
}))

test('a General fix follows the described items until someone types a duration', () => {
  const seven = items('a', 'b', 'c', 'd', 'e', 'f', 'g', '  ')
  assert.equal(autoDurationFor(seven, { serviceTask: 'GENERAL_FIX', manualDuration: false }), 45,
    'seven described items, a blank one does not count')
  assert.equal(autoDurationFor(items('a'), { serviceTask: 'GENERAL_FIX', manualDuration: false }), 30)
  assert.equal(autoDurationFor(seven, { serviceTask: 'GENERAL_FIX', manualDuration: true }), null)
  assert.equal(autoDurationFor(seven, { serviceTask: 'SHELVING', manualDuration: false }), null)
  assert.equal(autoDurationFor(seven, { serviceTask: '', manualDuration: false }), null)
})

test('changing an item touches only that item', () => {
  const list = items('Door', 'Shelf')
  const changed = withWorkItemChanged(list, 1, { description: 'Shelf bracket', chargeable: true })
  assert.equal(changed[0], list[0])
  assert.deepEqual(changed[1], { ...list[1], description: 'Shelf bracket', chargeable: true })
  assert.equal(list[1].description, 'Shelf', 'the original list is not changed')
})

test('deleting an item renumbers the rest and keeps a sensible item open', () => {
  const remaining = withoutWorkItem(items('Door', 'Shelf', 'Rod'), 1)
  assert.deepEqual(remaining.map((item) => [item.itemNumber, item.description]), [['1', 'Door'], ['2', 'Rod']])

  // Three items, the second deleted.
  assert.equal(expandedIndexAfterRemoval(1, 1, 2), 1, 'the open one deleted: the next takes its place')
  assert.equal(expandedIndexAfterRemoval(2, 2, 2), 1, 'the last one deleted: the one before opens')
  assert.equal(expandedIndexAfterRemoval(2, 1, 2), 1, 'an open item after it moves up')
  assert.equal(expandedIndexAfterRemoval(0, 1, 2), 0, 'an open item before it stays')
  assert.equal(expandedIndexAfterRemoval(null, 1, 2), null, 'nothing open stays closed')
  assert.equal(expandedIndexAfterRemoval(0, 0, 0), null, 'no items left')
})

test('the item counter, the duplicate warning and the duration help read as before', () => {
  assert.equal(workItemDescriptionCounter('x'.repeat(1000)), '1,000 / 1,000')
  assert.equal(workItemDescriptionCounter(''), '0 / 1,000')
  assert.equal(duplicateWorkItemsText([{ itemNumbers: [1, 3] }, { itemNumbers: [2, 4, 5] }]), 'items 1, 3; items 2, 4, 5')

  const help = (values) => durationHelperText({
    planningLocked: false, serviceTask: 'GENERAL_FIX', manualDuration: false, describedCount: 1, ...values,
  })
  assert.equal(help({}), '30 minutes for 1 described item · updates automatically · Max 110 so work and pickup fit the arrival window')
  assert.equal(help({ manualDuration: true, describedCount: 10 }),
    'Manual duration · 60 minutes suggested for 10 described items · Max 110 so work and pickup fit the arrival window')
  assert.equal(help({ serviceTask: 'SHELVING' }),
    'Suggested by the selected task · editable · Max 110 so work and pickup fit the arrival window')
  assert.equal(help({ planningLocked: true }), 'Locked · existing planning is preserved')
})
