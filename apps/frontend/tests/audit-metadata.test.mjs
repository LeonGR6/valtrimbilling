import test from 'node:test'
import assert from 'node:assert/strict'
import {
  auditActionDetails,
  formatChangeValue,
  auditModuleDetails,
  getAuditActionDetails,
  getAuditActionOptions,
  getAuditModuleLabel,
  hasChangeList,
} from '../src/features/activity-history/data/auditMetadata.js'

test('known audit codes use user-facing labels', () => {
  assert.equal(getAuditActionDetails('ROLE_CHANGED').label, 'Role changed')
  assert.equal(
    getAuditActionDetails('BUILDER_CONTACT_DEACTIVATED').label,
    'Builder contact deactivated',
  )
  assert.equal(getAuditActionDetails('BUILDER_CREATED').label, 'Builder created')
  assert.equal(
    getAuditActionDetails('SUPERVISOR_REACTIVATED').label,
    'Supervisor reactivated',
  )
  assert.equal(getAuditModuleLabel('USERS'), 'Users & Roles')
  assert.equal(getAuditModuleLabel('BUILDERS'), 'Builders')
  assert.equal(getAuditModuleLabel('BUILDER_CONTACTS'), 'Builder Contacts')
  assert.equal(getAuditModuleLabel('PEOPLE'), 'Company Contacts')
  assert.equal(getAuditModuleLabel('CUSTOMER_SERVICE'), 'Customer Service')
})

test('future audit codes receive readable fallback labels', () => {
  assert.equal(getAuditActionDetails('JOB_STATUS_CHANGED').label, 'Job status changed')
  assert.equal(getAuditModuleLabel('SEQUENCE_SHEETS'), 'Sequence sheets')
})

test('the module filter only lists modules that record something', () => {
  assert.deepEqual(
    Object.keys(auditModuleDetails).toSorted(),
    [...new Set(Object.values(auditActionDetails).map(({ module }) => module))].toSorted(),
  )
})

test('the action filter follows the chosen module', () => {
  assert.equal(getAuditActionOptions('all').length, Object.keys(auditActionDetails).length)
  assert.deepEqual(
    getAuditActionOptions('JOBS').map(({ value }) => value),
    [
      'JOB_CREATED', 'JOB_UPDATED', 'JOB_BILLING_SETUP_CHANGED', 'JOB_DEACTIVATED', 'JOB_REACTIVATED',
      'JOB_COMMUNITY_ALIAS_ADDED', 'JOB_COMMUNITY_ALIAS_REMOVED',
    ],
  )
  const customerService = getAuditActionOptions('CUSTOMER_SERVICE').map(({ value }) => value)
  assert.ok(customerService.includes('SERVICE_REQUEST_CREATED'))
  assert.ok(!customerService.includes('BUILDER_CREATED'))
  const labels = getAuditActionOptions('all').map(({ label }) => label)
  assert.equal(new Set(labels).size, labels.length, 'Two actions share a label')
})

test('a change shows amounts as money, and NA and codes as they are', () => {
  assert.equal(formatChangeValue(1000.5), '$1,000.50')
  assert.equal(formatChangeValue(0), '$0.00')
  assert.equal(formatChangeValue('NA'), 'NA')
  assert.equal(formatChangeValue(null), 'None')
})

test('Plans, prices, Packages and the Builder Setup list each record; a new order keeps its two lists', () => {
  assert.ok(hasChangeList({ module: 'PRICING', action: 'PRICES_CHANGED' }))
  assert.ok(hasChangeList({ module: 'PLANS', action: 'PLANS_OPTIONS_DELETED' }))
  assert.ok(hasChangeList({ module: 'BUILDER_SETUP', action: 'BUILDER_SETUP_CHANGED' }))
  assert.ok(hasChangeList({ module: 'PACKAGES', action: 'PACKAGE_CREATED' }))
  assert.ok(hasChangeList({ module: 'QUICKBOOKS', action: 'QUICKBOOKS_CONNECTED' }))
  assert.ok(!hasChangeList({ module: 'PLANS', action: 'PLANS_REORDERED' }))
  assert.ok(!hasChangeList({ module: 'JOBS', action: 'JOB_UPDATED' }))
})

test('the invoice of a Package is under Draw & Invoice, and the connection under QuickBooks', () => {
  assert.equal(getAuditModuleLabel('QUICKBOOKS'), 'QuickBooks')
  assert.ok(getAuditActionOptions('PACKAGES').some(({ value }) => value === 'INVOICE_CREATED'))
  assert.ok(getAuditActionOptions('QUICKBOOKS').every(({ value }) => value.startsWith('QUICKBOOKS_')))
})
