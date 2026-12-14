import { assertEquals } from '@std/assert'
import { normalizedAccess, rolesProblem } from './user-access.ts'

Deno.test('the extra roles come in the order of the roles, once each, without the main role', () => {
  assertEquals(
    normalizedAccess({ role: 'SCHEDULING', extraRoles: ['CHANGE_ORDERS', 'SCHEDULING', 'ACCOUNTING', 'CHANGE_ORDERS'] }),
    { role: 'SCHEDULING', extraRoles: ['ACCOUNTING', 'CHANGE_ORDERS'], allProjects: true, projectAccess: [] },
  )
})

Deno.test('an Admin has no extra roles, and a payload without them leaves them as they are', () => {
  assertEquals(normalizedAccess({ role: 'ADMIN', extraRoles: ['ACCOUNTING'] }).extraRoles, [])
  assertEquals(normalizedAccess({ role: 'SCHEDULING' }).extraRoles, null)
  assertEquals(normalizedAccess({}).role, 'READ_ONLY')
})

Deno.test('an extra role limited to some projects lets the user be limited to them', () => {
  assertEquals(
    normalizedAccess({ role: 'ACCOUNTING', extraRoles: ['SCHEDULING'], allProjects: false, projectAccess: [3, 3, 4] }),
    { role: 'ACCOUNTING', extraRoles: ['SCHEDULING'], allProjects: false, projectAccess: [3, 4] },
  )
  assertEquals(
    normalizedAccess({ role: 'ACCOUNTING', extraRoles: ['DRAW_INVOICE'], allProjects: false, projectAccess: [3] }),
    { role: 'ACCOUNTING', extraRoles: ['DRAW_INVOICE'], allProjects: true, projectAccess: [] },
  )
})

Deno.test('Admin, Field and Read Only are never extra roles, and unknown roles are refused', () => {
  assertEquals(rolesProblem({ role: 'SCHEDULING', extraRoles: ['CHANGE_ORDERS'] }), null)
  assertEquals(rolesProblem({ role: 'SCHEDULING' }), null)
  assertEquals(rolesProblem({ role: 'SCHEDULING', extraRoles: ['ADMIN'] }), 'ADMIN cannot be an extra role.')
  assertEquals(rolesProblem({ role: 'SCHEDULING', extraRoles: ['READ_ONLY'] }), 'READ_ONLY cannot be an extra role.')
  // deno-lint-ignore no-explicit-any
  assertEquals(rolesProblem({ role: 'SCHEDULING', extraRoles: ['BOSS' as any] }), 'Unknown role: BOSS')
  // deno-lint-ignore no-explicit-any
  assertEquals(rolesProblem({ role: 'BOSS' as any }), 'Unknown role: BOSS')
  // deno-lint-ignore no-explicit-any
  assertEquals(rolesProblem({ role: 'SCHEDULING', extraRoles: 'ACCOUNTING' as any }), 'The extra roles must be a list.')
})
