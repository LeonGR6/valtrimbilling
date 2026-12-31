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
  assert.equal(getAuditModuleLabel('PEOPLE'), 'Crews & Foremen')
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
  const sql = await readFile(new URL(
    '../../backend/supabase/migrations/20270108137510_activity_history_billing_jobs_calendar.sql',
    import.meta.url,
  ), 'utf8')
  const written = new Set(sql.match(
    /'(?:PACKAGE|INVOICE|CHANGE_ORDER|JOB|PHASE|PRICES|PLANS|CALENDAR)_(?:EVENT_|DATE_|OPTIONS_|DIFFERENCE_|STATUS_)?(?:CREATED|UPDATED|CHANGED|DELETED|REACTIVATED|APPLIED|PAID|VOIDED|SENT|EDITED|APPROVED|CANCELLED|BACK_TO_DRAFT|PARTIALLY_PAID|SENT_FOR_APPROVAL)'/g,
  ).map((code) => code.slice(1, -1)))
  assert.ok(written.size >= 30, `only ${written.size} found`)
  assert.deepEqual([...written].filter((code) => !auditActionDetails[code]), [])
})
