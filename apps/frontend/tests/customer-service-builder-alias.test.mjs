import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCustomerServiceBuilderOptions } from '../src/features/customer-service/data/customerServiceJobCatalog.js'
import { builderAliasOffer, isGenericBuilderName } from '../src/features/customer-service/utils/builderAliasOffer.js'

// Remembering the Builder name an email used (finding 3, 8 Dec 2026).
const options = buildCustomerServiceBuilderOptions([
  { id: 295, code: 'PUL', name: 'Pulte Homes', isActive: true, builderAliases: [{ id: 1, alias: 'Pulte' }] },
  { id: 10, code: 'KBH', name: 'KB Home', isActive: true, builderAliases: [{ id: 2, alias: 'KB Homes' }] },
], [])
const pulte = options.find((option) => option.builderId === '295')
const offerFor = (extractedName, builderOption = pulte) =>
  builderAliasOffer({ extractedName, builderOption, builderOptions: options })

test('a Builder name the catalog does not know is offered for the chosen Builder', () => {
  assert.deepEqual(offerFor('  PulteGroup   Inc '), { status: 'OFFER', name: 'PulteGroup Inc', key: 'pultegroup inc' })
})

test('a name the Builder already answers to is not offered again', () => {
  for (const name of ['Pulte', 'PULTE HOMES', 'pul', 'Pulte-Homes']) {
    assert.equal(offerFor(name), null, name)
  }
})

test('a name of another Builder is never remembered for this one', () => {
  const offer = offerFor('KB Homes')
  assert.equal(offer.status, 'TAKEN')
  assert.deepEqual(offer.otherBuilders.map((option) => option.label), ['KBH · KB Home'])
})

test('generic names, addresses and email addresses are never offered', () => {
  for (const name of ['Homes', 'N/A', 'The Builder', 'LLC', 'Unknown', '2603', 'H', '1520 Main St',
    'Pulte 92584', 'warranty@pulte.com', 'www.pulte.com']) {
    assert.equal(offerFor(name), null, name)
  }
  assert.equal(isGenericBuilderName('KB', 'kb'), false, 'a short real name like KB is allowed')
})

test('nothing is offered without a name, a Builder or within the length limit', () => {
  assert.equal(offerFor(''), null)
  assert.equal(offerFor('PulteGroup Inc', null), null)
  assert.equal(offerFor(`Pulte ${'x'.repeat(120)}`), null)
})
