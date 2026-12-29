import assert from 'node:assert/strict'
import test from 'node:test'
import {
  canBePoNumber,
  describePoMatches,
  packagesByPo,
} from '../src/features/draw-invoice/utils/packagePoMatches.js'
import { filterPackageCatalogContexts } from '../src/features/draw-invoice/utils/packageCatalog.js'

test('only a text with a digit and some length is looked for as a PO', () => {
  assert.equal(canBePoNumber('1274-C-000123'), true)
  assert.equal(canBePoNumber('W-9'), true)
  assert.equal(canBePoNumber('Oak Park'), false)
  assert.equal(canBePoNumber('9'), false)
  assert.equal(canBePoNumber(' - '), false)
})

test('the matches are told by Package, each number once', () => {
  const matches = packagesByPo([
    { package_id: 7, po_number: '100', source: 'OPTIONS' },
    { package_id: 7, po_number: '100', source: 'CHANGE_ORDER' },
    { package_id: 7, po_number: '200', source: 'KB_HOME' },
    { package_id: 8, po_number: '100', source: 'OPTIONS' },
  ])
  assert.deepEqual(matches.get('7'), ['PO 100', 'KB Home order 200'])
  assert.deepEqual(matches.get('8'), ['PO 100'])
  assert.equal(packagesByPo(null).size, 0)
})

test('a Package of many orders says the first ones and how many more', () => {
  assert.equal(describePoMatches(['PO 1', 'PO 2']), 'PO 1, PO 2')
  assert.equal(describePoMatches(['PO 1', 'PO 2', 'PO 3', 'PO 4']), 'PO 1, PO 2 and 2 more')
  assert.equal(describePoMatches(undefined), '')
})

test('a Package found by its PO is in the list, and the other filters still count', () => {
  const context = (id, builderId) => ({
    record: { id, builderId, packageNumber: `DP-${id}`, packageType: 'DRAW', status: 'DRAFT' },
    job: { code: '1401', builder: 'Sample Homes', community: 'Oak Park' },
    phase: { name: '1' },
  })
  const contexts = [context(1, 'A'), context(2, 'B'), context(3, 'A')]
  const poMatches = new Map([['1', ['PO 55555']], ['2', ['PO 55555']]])
  const ids = (filters) => filterPackageCatalogContexts(contexts, filters).map(({ record }) => record.id)
  assert.deepEqual(ids({ search: '55555', poMatches }), [1, 2])
  assert.deepEqual(ids({ search: '55555', poMatches, builderId: 'A' }), [1])
  assert.deepEqual(ids({ search: '55555' }), [])
  assert.deepEqual(ids({ search: '1401', poMatches: new Map() }), [1, 2, 3])
})
