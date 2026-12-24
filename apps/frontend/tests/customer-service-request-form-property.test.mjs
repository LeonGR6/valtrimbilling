import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCustomerServiceBuilderOptions } from '../src/features/customer-service/data/customerServiceJobCatalog.js'
import { builderAliasOffer } from '../src/features/customer-service/utils/builderAliasOffer.js'
import { formatLongDate } from '../src/features/customer-service/utils/dates.js'
import { calculatePrototypeDueDate } from '../src/features/customer-service/utils/newRequestPrototype.js'
import {
  aliasesToRemember,
  coordinatesHelperText,
  coordinatorField,
  previewDueOn,
  propertyAliasOffers,
  reportedAtHelperText,
  resolveRequestProperty,
  unknownSourceBuilder,
} from '../src/features/customer-service/utils/requestFormProperty.js'

// The Request, Property and Customer sections of the request window (M9 block 4, 8 Dec 2026).
const builders = [
  { id: 10, code: 'KBH', name: 'KB Home', isActive: true,
    builderAliases: [{ id: 5, alias: 'KB' }, { id: 6, alias: 'KB Homes' }] },
  { id: 7, code: 'BR', name: 'Brookfield Residential', isActive: true,
    builderAliases: [{ id: 1, alias: 'Brookfield' }] },
]
const jobs = [
  { id: 694, builderId: 10, code: 'KB-RM', community: 'Rancho Madrina',
    communityLatitude: 33.7, communityLongitude: -117.1, isActive: true,
    communityAliases: [{ id: 1, alias: 'Rancho Madrina Phase 2' }] },
  { id: 695, builderId: 10, code: 'KB-AR', community: 'Arroyo', isActive: true },
  { id: 101, builderId: 7, code: 'BR-MAG', community: 'Magnolia Townhomes',
    communityLatitude: 34.11, communityLongitude: -118, isActive: true },
]
const builderOptions = buildCustomerServiceBuilderOptions(builders, jobs)
const kb = builderOptions.find((option) => option.value === 'KB Home')
const rancho = kb.jobs.find((job) => job.id === '694')
const arroyo = kb.jobs.find((job) => job.id === '695')

test('the form finds its Builder and Job by name, id or the community a source read', () => {
  const byId = resolveRequestProperty({ builderOptions, builderName: 'KB Home', jobId: '694', community: '' })
  assert.equal(byId.builderOption.builderId, kb.builderId)
  assert.equal(byId.job.id, '694')
  assert.deepEqual(byId.jobOptions.map((option) => option.value), kb.jobs.map((job) => job.id))
  assert.deepEqual(byId.jobOptions[0], { value: kb.jobs[0].id, label: kb.jobs[0].label, aliases: kb.jobs[0].aliases })

  const byCommunity = resolveRequestProperty({
    builderOptions, builderName: 'KB Homes', jobId: '', community: 'rancho madrina phase 2',
  })
  assert.equal(byCommunity.builderOption.builderId, kb.builderId, 'a remembered Builder name finds the Builder')
  assert.equal(byCommunity.job.id, '694', 'a remembered community name finds the Job')

  const none = resolveRequestProperty({ builderOptions, builderName: 'Unknown Homes', jobId: '694', community: '' })
  assert.ok(!none.builderOption)
  assert.deepEqual(none.jobOptions, [])
  assert.equal(none.job, null, 'without a Builder there is no Job')
})

test('the review names the Builder of the email when the catalog does not know it (finding 19)', () => {
  const unknown = (over = {}) => unknownSourceBuilder({
    locked: false, sourceProperty: { builderName: 'Lennar', communityName: 'Arroyo' }, builderOption: null, builderOptions, ...over,
  })
  assert.equal(unknown(), 'Lennar')
  assert.equal(unknown({ sourceProperty: { builderName: 'KB Homes' } }), '', 'a saved name is known')
  assert.equal(unknown({ sourceProperty: { builderName: '' } }), '', 'the email names none')
  assert.equal(unknown({ builderOption: kb }), '', 'a Builder is already chosen')
  assert.equal(unknown({ locked: true }), '')
  assert.equal(unknown({ builderOptions: [] }), '', 'the catalog has not loaded')
})

test('a Builder name being remembered makes the community of that source offerable (finding 3)', () => {
  const sourceProperty = { builderName: 'KB Home Southern California', communityName: 'Rancho Madrina Village' }
  const expectedBuilderOffer = builderAliasOffer({
    extractedName: sourceProperty.builderName, builderOption: kb, builderOptions,
  })
  assert.equal(expectedBuilderOffer.status, 'OFFER')
  const offersWith = (rememberedBuilder, rememberedCommunity = '') => propertyAliasOffers({
    locked: false,
    canManageBuilderAliases: true,
    canManageCommunityAliases: true,
    sourceProperty,
    builderOption: kb,
    builderOptions,
    job: rancho,
    rememberedBuilder,
    rememberedCommunity,
  })

  const notChecked = offersWith('')
  assert.deepEqual(notChecked.builderOffer, expectedBuilderOffer)
  assert.equal(notChecked.builderOfferId, `${kb.builderId}|${expectedBuilderOffer.key}`)
  assert.equal(notChecked.rememberBuilder, false)
  assert.equal(notChecked.communityOffer, null, 'the source did not name a Builder the catalog knows')

  const checked = offersWith(notChecked.builderOfferId)
  assert.equal(checked.rememberBuilder, true)
  assert.equal(checked.communityOffer.status, 'OFFER')
  assert.equal(checked.communityOfferId, `694|${checked.communityOffer.key}`)
  assert.equal(checked.rememberCommunity, false)
  assert.equal(offersWith(checked.builderOfferId, checked.communityOfferId).rememberCommunity, true)
  assert.equal(offersWith(checked.builderOfferId, `695|${checked.communityOffer.key}`).rememberCommunity, false,
    'a check made for another Job does not count')
})

test('nothing is offered on a locked request or to someone who cannot add names', () => {
  const base = {
    sourceProperty: { builderName: 'KB Home Southern California', communityName: 'Rancho Madrina Village' },
    builderOption: kb, builderOptions, job: rancho, rememberedBuilder: '', rememberedCommunity: '',
  }
  const empty = {
    builderOffer: null, builderOfferId: '', rememberBuilder: false,
    communityOffer: null, communityOfferId: '', rememberCommunity: false,
  }
  assert.deepEqual(propertyAliasOffers({
    ...base, locked: true, canManageBuilderAliases: true, canManageCommunityAliases: true,
  }), empty)
  assert.deepEqual(propertyAliasOffers({
    ...base, locked: false, canManageBuilderAliases: false, canManageCommunityAliases: false,
  }), empty)
})

test('only the checked names are saved, and the community only for the Job being saved', () => {
  const offers = {
    builderOffer: { status: 'OFFER', name: 'KB Home SoCal', key: 'kb home socal' },
    rememberBuilder: true,
    communityOffer: { status: 'OFFER', name: 'Rancho Madrina Village', key: 'rancho madrina village' },
    rememberCommunity: true,
  }
  assert.deepEqual(aliasesToRemember({ offers, builderOption: kb, submittedJob: rancho, job: rancho }), {
    communityAlias: {
      jobId: '694', builderId: kb.builderId, jobLabel: rancho.label,
      alias: 'Rancho Madrina Village', aliasKey: 'rancho madrina village',
    },
    builderAlias: { builderId: kb.builderId, builderLabel: kb.label, alias: 'KB Home SoCal', aliasKey: 'kb home socal' },
  })
  assert.equal(aliasesToRemember({ offers, builderOption: kb, submittedJob: arroyo, job: rancho }).communityAlias, null)
  assert.deepEqual(aliasesToRemember({
    offers: { ...offers, rememberBuilder: false, rememberCommunity: false }, builderOption: kb, submittedJob: rancho, job: rancho,
  }), { communityAlias: null, builderAlias: null })
})

test('Reported on says where its date came from and the due date it gives', () => {
  assert.equal(previewDueOn(''), '')
  assert.equal(previewDueOn('13/45/2026'), '')
  const dueOn = previewDueOn('2026-12-08')
  assert.equal(dueOn, calculatePrototypeDueDate('2026-12-08'))
  assert.equal(reportedAtHelperText({ partialImport: false, reportedAt: '2026-12-08', source: 'EMAIL_SENT', dueOn }),
    `Original email date. Use MM/DD/YYYY. Five business days start after this date. Due on: ${formatLongDate(dueOn)}.`)
  assert.equal(reportedAtHelperText({ partialImport: false, reportedAt: '', source: 'SOMETHING_NEW', dueOn: '' }),
    'Manual or default date. Use MM/DD/YYYY. Five business days start after this date.')
  assert.equal(reportedAtHelperText({ partialImport: true, reportedAt: '', source: 'MANUAL', dueOn: '' }),
    'Date pending. Review the original source; no deadline is calculated until a date is provided.')
})

test('an imported request has no coordinator until someone takes it', () => {
  const imported = 'Created by the import process. No coordinator is assigned automatically.'
  assert.deepEqual(coordinatorField({ request: { emailImportId: 4 }, emailImport: null, currentUserName: 'Ana' }),
    { value: 'Not assigned', helperText: imported })
  assert.deepEqual(coordinatorField({ request: null, emailImport: { id: 4 }, currentUserName: 'Ana' }),
    { value: 'Not assigned', helperText: imported })
  assert.deepEqual(coordinatorField({ request: null, emailImport: null, currentUserName: 'Ana' }),
    { value: 'Ana', helperText: 'Taken from the authenticated account.' })
  assert.equal(coordinatorField({ request: { coordinatorName: 'Leon' }, emailImport: null, currentUserName: 'Ana' }).value, 'Leon')
  assert.equal(coordinatorField({ request: null, emailImport: null, currentUserName: '' }).value, 'Signed-in user')
})

test('Coordinates say whether the chosen Job supplies them', () => {
  assert.equal(coordinatesHelperText(null), 'Select a registered Project / Job to load its coordinates.')
  assert.equal(coordinatesHelperText(rancho), 'Loaded from the selected registered Project / Job.')
  assert.equal(coordinatesHelperText(arroyo),
    'This Job has no coordinates. Add them in Jobs → Edit job before continuing.')
})
