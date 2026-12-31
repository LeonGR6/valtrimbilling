import test from 'node:test'
import assert from 'node:assert/strict'
import { createUserSchema } from '../src/features/users/schemas/userSchema.js'
import { extraRoleOptions, extraRolesFor, hasScopedRole } from '../src/features/users/data/users.js'

function validUser(overrides = {}) {
  return {
    name: 'Project User',
    email: 'project.user@example.com',
    phone: '',
    phoneCountry: 'US',
    role: 'PROJECT_MANAGEMENT',
    allProjects: false,
    projectAccess: [12, 19],
    isActive: true,
    ...overrides,
  }
}

test('user access stores real numeric community ids', () => {
  const result = createUserSchema([], null).parse(validUser())
  assert.deepEqual(result.projectAccess, [12, 19])
})

test('a scoped user needs at least one community', () => {
  const result = createUserSchema([], null).safeParse(validUser({ projectAccess: [] }))
  assert.equal(result.success, false)
  assert.ok(result.error.issues.some(({ path }) => path.includes('projectAccess')))
})

test('the current user can keep their email while another user cannot reuse it', () => {
  const users = [{ id: 'existing-id', email: 'project.user@example.com' }]
  assert.equal(createUserSchema(users, 'existing-id').safeParse(validUser()).success, true)
  assert.equal(createUserSchema(users, null).safeParse(validUser()).success, false)
})

test('Customer Service is given as an extra role, with no separate switch', () => {
  const saved = createUserSchema([], null).parse(
    validUser({ role: 'SCHEDULING', allProjects: true, extraRoles: ['CUSTOMER_SERVICE'], customerServiceAccess: true }),
  )
  assert.deepEqual(saved.extraRoles, ['CUSTOMER_SERVICE'])
  assert.equal('customerServiceAccess' in saved, false)
})

test('the extra roles are kept without the main role, and an Admin has none', () => {
  const schema = createUserSchema([], null)
  assert.deepEqual(
    schema.parse(validUser({ role: 'SCHEDULING', allProjects: true, extraRoles: ['CHANGE_ORDERS', 'SCHEDULING'] })).extraRoles,
    ['CHANGE_ORDERS'],
  )
  assert.deepEqual(schema.parse(validUser({ role: 'ADMIN', allProjects: true, extraRoles: ['ACCOUNTING'] })).extraRoles, [])
  assert.deepEqual(schema.parse(validUser({ allProjects: true })).extraRoles, [])
})

test('Admin, Field / Foreman and Read Only cannot be extra roles', () => {
  const schema = createUserSchema([], null)
  for (const role of ['ADMIN', 'FIELD', 'READ_ONLY', 'BOSS']) {
    assert.equal(schema.safeParse(validUser({ extraRoles: [role] })).success, false, role)
  }
  assert.deepEqual(
    extraRoleOptions.map((option) => option.value),
    ['ACCOUNTING', 'DRAW_INVOICE', 'PROJECT_MANAGEMENT', 'SCHEDULING', 'CHANGE_ORDERS', 'CUSTOMER_SERVICE'],
  )
})

test('an extra role that can be limited to projects asks for them', () => {
  assert.equal(hasScopedRole('ACCOUNTING', ['SCHEDULING']), true)
  assert.equal(hasScopedRole('ACCOUNTING', ['DRAW_INVOICE']), false)
  assert.equal(hasScopedRole('ADMIN', ['SCHEDULING']), false)
  const result = createUserSchema([], null).safeParse(
    validUser({ role: 'ACCOUNTING', extraRoles: ['SCHEDULING'], allProjects: false, projectAccess: [] }),
  )
  assert.equal(result.success, false)
  assert.deepEqual(extraRolesFor('SCHEDULING', ['CHANGE_ORDERS', 'SCHEDULING', 'ACCOUNTING']), ['ACCOUNTING', 'CHANGE_ORDERS'])
})
