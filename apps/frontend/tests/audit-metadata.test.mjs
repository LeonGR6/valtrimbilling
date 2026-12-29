import test from 'node:test'
import assert from 'node:assert/strict'
import {
  auditActionDetails,
  auditActionFitsModule,
  auditActionGroups,
  auditModuleDetails,
  getAuditActionDetails,
  getAuditModuleLabel,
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
})

test('future audit codes receive readable fallback labels', () => {
  assert.equal(getAuditActionDetails('JOB_STATUS_CHANGED').label, 'Job status changed')
  assert.equal(getAuditModuleLabel('KB_PORTAL'), 'Kb portal')
})

test('the Action filter follows the module', () => {
  assert.ok(Object.values(auditActionDetails).every(({ module }) => auditModuleDetails[module]))
  assert.deepEqual(auditActionGroups('CALENDAR').map(({ module }) => module), ['CALENDAR'])
  assert.ok(auditActionGroups('CALENDAR')[0].actions.some(({ value }) => value === 'CALENDAR_DATE_CHANGED'))
  assert.equal(
    auditActionGroups().flatMap(({ actions }) => actions).length,
    Object.keys(auditActionDetails).length,
  )
  assert.equal(auditActionFitsModule('PACKAGE_PAID', 'CALENDAR'), false)
  assert.equal(auditActionFitsModule('PACKAGE_PAID', 'all'), true)
  assert.equal(auditActionFitsModule('all', 'CALENDAR'), true)
})

test('every action the database writes has its words', async () => {
  const { readFile } = await import('node:fs/promises')
  const files = [
    '20270108137510_activity_history_billing_jobs_calendar',
    '20270109105000_audit_builder_setup',
    '20270109109000_unify_activity_history',
    '20270109110000_activity_history_contacts_and_purchasing',
    '20270109111000_activity_history_hyphen_kb_and_resends',
  ]
  const sql = (await Promise.all(files.map((name) => readFile(
    new URL(`../../backend/supabase/migrations/${name}.sql`, import.meta.url), 'utf8',
  )))).join('\n')
  const written = new Set(sql.match(
    /'(?:PACKAGE|INVOICE|CHANGE_ORDER|JOB|PHASE|PRICES|PLANS|CALENDAR|BUILDER_SETUP|CONTACT|USER|PURCHASING|HYPHEN|KB|SERVICE)_(?:[A-Z]+_)*(?:CREATED|UPDATED|CHANGED|DELETED|DEACTIVATED|REACTIVATED|APPLIED|PAID|VOIDED|SENT|EDITED|APPROVED|CANCELLED|BACK_TO_DRAFT|SENT_FOR_APPROVAL|SAVED|REMOVED|CLEARED|ANSWERED|ADDED|EMAILED|SIGNED_IN|RESENT|REVIEWED|LINKED|SEEN|DISMISSED|RESTORED|CHECKED|UNCHECKED|STOPPED)'/g,
  ).map((code) => code.slice(1, -1)))
  assert.ok(written.size >= 66, `only ${written.size} found`)
  assert.deepEqual([...written].filter((code) => !auditActionDetails[code]), [])
})

test('every action has its own words', () => {
  const labels = Object.values(auditActionDetails).map(({ label }) => label)
  assert.equal(new Set(labels).size, labels.length)
})
