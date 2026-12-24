import assert from 'node:assert/strict'
import test from 'node:test'
import {
  importedWorkItems,
  possiblyRepeatedWorkItems,
  repeatedWorkItemsText,
  workItemSources,
  workItemSourceText,
} from '../src/features/customer-service/utils/repeatedWorkItems.js'

const files = [
  { attachmentId: 'pdf-1', originalFilename: 'WO-4821.pdf', mimeType: 'application/pdf' },
  { attachmentId: 'photo-1', originalFilename: 'image002.jpg', mimeType: 'image/jpeg' },
]
const TEXT = 'email:body:1'
const PDF = 'attachment:pdf-1'
const PHOTO = 'attachment:photo-1'

// [source or sources, description, location, requested action]
function read(rows, excludedItemIndexes = []) {
  const provenance = {}
  rows.forEach(([source, description], index) => {
    provenance[`serviceItems.${index}.description`] = [source].flat()
      .map((sourceId) => ({ sourceId, value: description, sourcePage: null }))
  })
  return importedWorkItems({
    items: rows.map(([, description, location = null, requestedAction = null]) => ({ description, location, requestedAction })),
    excludedItemIndexes, provenance, files,
  })
}
const saved = (imported) => imported.map((item, index) => ({ id: String(index + 1), itemNumber: String(index + 1), description: item.text }))
const groups = (rows, excluded) => {
  const imported = read(rows, excluded)
  const items = saved(imported)
  return possiblyRepeatedWorkItems(items, workItemSources(items, imported)).map((group) => group.map((item) => item.itemNumber))
}

test('one door described in the text, the PDF and a photo is one group, and the other work stays out', () => {
  const imported = read([
    [TEXT, 'The bedroom door will not close', 'Bedroom'],
    [PDF, 'Door does not latch. Adjust strike plate and check the gap on the latch side.', 'Primary bedroom'],
    [PDF, 'Replace damaged baseboard, about 8 feet, next to the pantry.', 'Kitchen'],
    [PDF, 'Faucet is leaking under the sink.', 'Hall bathroom'],
    [PHOTO, "Gap at latch side, door won't close"],
  ], [3])
  const items = saved(imported)
  assert.equal(items.length, 4, 'the work of another vendor is not in the request')
  const found = possiblyRepeatedWorkItems(items, workItemSources(items, imported))
  assert.equal(found.length, 1)
  assert.equal(repeatedWorkItemsText(found[0]), 'Item 1 (email text), item 2 (WO-4821.pdf) and item 4 (photo image002.jpg)')
})

test('the repeated works that already arrived are found', () => {
  assert.deepEqual(groups([
    [TEXT, 'The primary bedroom door does not stay closed if the door is pushed open the door opens.', 'Primary bedroom', 'Adjustment'],
    [PDF, 'Primary bedroom door does not stay locked when pulling door it opens.', 'Bedroom, Primary'],
  ]), [['1', '2']])
  assert.deepEqual(groups([
    [TEXT, 'The pantry door at the kitchen the right side needs an adjustment it looks crooked.', 'Kitchen pantry door (right side)', 'Adjustment'],
    [PDF, 'Kitchen pantry door right side needs an adjustment currently is crooked.', 'Kitchen', 'Adjustment'],
  ]), [['1', '2']])
})

test('different rooms, a single word in common and works of the same source are not repeated', () => {
  assert.deepEqual(groups([[TEXT, 'Kitchen door will not close'], [PDF, 'Master bath door does not close']]), [])
  assert.deepEqual(groups([[TEXT, 'Please adjust the door'], [PDF, 'Adjust the garage door'], [PHOTO, 'Broken shelf']]), [])
  assert.deepEqual(groups([
    [PDF, 'Bedroom 2 door does not latch'], [PDF, 'Bedroom 3 door does not latch'], [TEXT, 'Weatherstrip is torn'],
  ]), [])
})

test('the names builders use for one room count as the same room', () => {
  assert.deepEqual(groups([[TEXT, 'Master bath door rubs'], [PDF, 'Primary bathroom door is rubbing at the top']]), [['1', '2']])
  assert.deepEqual(groups([[TEXT, 'Front door drags'], [PDF, 'Entry door is dragging']]), [['1', '2']])
})

test('two works of the text go each with its own work of the PDF', () => {
  assert.deepEqual(groups([
    [TEXT, 'Kitchen pantry door is crooked'], [TEXT, 'Garage door casing is loose'],
    [PDF, 'Garage: casing of the door separated'], [PDF, 'Pantry door crooked'],
  ]), [['1', '4'], ['2', '3']])
})

test('where each work was read shows only when the email has more than one source', () => {
  const single = read([[PDF, 'Adjust door'], [PDF, 'Replace casing']])
  assert.equal(workItemSources(saved(single), single).size, 0)
  const joined = read([[[TEXT, PDF], 'Adjust door'], [PDF, 'Replace casing']])
  const found = workItemSources(saved(joined), joined)
  assert.equal(workItemSourceText(found.get('1')), 'email text and WO-4821.pdf')
  assert.equal(workItemSourceText(found.get('2')), 'WO-4821.pdf')
})

test('a work that was rewritten or added by hand has no source and is not compared', () => {
  const imported = read([[TEXT, 'Kitchen pantry door is crooked'], [PDF, 'Pantry door crooked']])
  const items = [...saved(imported), { id: 'new', itemNumber: '3', description: 'Pantry door is crooked too' }]
  items[0] = { ...items[0], description: 'Reviewed by phone: pantry door' }
  const found = workItemSources(items, imported)
  assert.equal(found.has('1'), false)
  assert.equal(found.has('new'), false)
  assert.deepEqual(possiblyRepeatedWorkItems(items, found), [])
})

test('text typed now is compared, so correcting or deleting one clears the warning', () => {
  const imported = read([[TEXT, 'Kitchen pantry door is crooked'], [PDF, 'Pantry door crooked']])
  const items = saved(imported)
  const sources = workItemSources(items, imported)
  assert.equal(possiblyRepeatedWorkItems(items, sources).length, 1)
  assert.equal(possiblyRepeatedWorkItems([items[1]], sources).length, 0)
  assert.equal(possiblyRepeatedWorkItems([{ ...items[0], description: 'Garage shelf is loose' }, items[1]], sources).length, 0)
})

test('an import without an analysis, or an incomplete one, shows nothing', () => {
  assert.deepEqual(importedWorkItems({ items: null, excludedItemIndexes: null, provenance: null, files: null }), [])
  assert.deepEqual(importedWorkItems({ items: [{ description: 'Adjust door' }], provenance: {} }), [])
  assert.equal(workItemSources([{ id: '1', description: 'Adjust door' }], []).size, 0)
})
