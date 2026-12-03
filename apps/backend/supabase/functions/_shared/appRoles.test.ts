import { assertEquals } from '@std/assert'
import { hasAnyRole, rolesOf } from './appRoles.ts'

Deno.test('the roles of a user are the main one first and then the extra ones, once each', () => {
  assertEquals(rolesOf({ role: 'SCHEDULING', extra_roles: ['CHANGE_ORDERS', 'SCHEDULING'] }), ['SCHEDULING', 'CHANGE_ORDERS'])
  assertEquals(rolesOf({ role: 'ACCOUNTING' }), ['ACCOUNTING'])
  assertEquals(rolesOf({ role: 'ACCOUNTING', extra_roles: null }), ['ACCOUNTING'])
  assertEquals(rolesOf(null), [])
})

Deno.test('a user is let in when any of their roles is allowed', () => {
  const schedulerWithCos = { role: 'SCHEDULING', extra_roles: ['CHANGE_ORDERS'] }
  assertEquals(hasAnyRole(schedulerWithCos, ['ADMIN', 'CHANGE_ORDERS']), true)
  assertEquals(hasAnyRole(schedulerWithCos, ['ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING']), true)
  assertEquals(hasAnyRole(schedulerWithCos, ['ADMIN', 'ACCOUNTING', 'DRAW_INVOICE']), false)
  assertEquals(hasAnyRole({ role: 'READ_ONLY', extra_roles: [] }, ['ADMIN']), false)
  assertEquals(hasAnyRole(undefined, ['ADMIN']), false)
})
