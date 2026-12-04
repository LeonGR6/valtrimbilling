// What a user may reach: the main role, the roles they also work as, and the projects of the roles limited to some.
// The database keeps the same rules (app_users_extra_roles_allowed and its trigger); these give the admin a clear
// message before the write.

export const ROLES = [
  'ADMIN',
  'ACCOUNTING',
  'DRAW_INVOICE',
  'PROJECT_MANAGEMENT',
  'SCHEDULING',
  'CHANGE_ORDERS',
  'CUSTOMER_SERVICE',
  'FIELD',
  'READ_ONLY',
] as const

export type Role = (typeof ROLES)[number]

// The roles a user may have besides the main one. ADMIN already reaches everything, and FIELD and READ_ONLY add
// nothing to another role.
export const EXTRA_ROLES: readonly Role[] = [
  'ACCOUNTING',
  'DRAW_INVOICE',
  'PROJECT_MANAGEMENT',
  'SCHEDULING',
  'CHANGE_ORDERS',
  'CUSTOMER_SERVICE',
]

export const SCOPED_ROLES: readonly Role[] = [
  'PROJECT_MANAGEMENT',
  'SCHEDULING',
  'FIELD',
]

export interface AccessPayload {
  role?: Role
  extraRoles?: Role[]
  allProjects?: boolean
  projectAccess?: number[]
}

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && ROLES.includes(value as Role)
}

/**
 * The main role, the extra roles (in the order of ROLES, once each, without the main role; none for an Admin) and
 * the projects. `extraRoles` is null when the payload did not say them, so an update leaves them as they are.
 */
export function normalizedAccess(payload: AccessPayload) {
  const role: Role = payload.role ?? 'READ_ONLY'
  const extraRoles = payload.extraRoles === undefined
    ? null
    : role === 'ADMIN'
      ? []
      : ROLES.filter((item) => item !== role && payload.extraRoles!.includes(item))
  const scoped = [role, ...(extraRoles ?? [])].some((item) => SCOPED_ROLES.includes(item))
  const allProjects = scoped ? payload.allProjects ?? true : true
  const projectAccess = allProjects ? [] : [...new Set(payload.projectAccess ?? [])]

  return { role, extraRoles, allProjects, projectAccess }
}

/** What is wrong with the roles of a payload, or null. */
export function rolesProblem(payload: AccessPayload): string | null {
  if (payload.role && !isRole(payload.role)) return `Unknown role: ${payload.role}`
  if (payload.extraRoles === undefined) return null
  if (!Array.isArray(payload.extraRoles)) return 'The extra roles must be a list.'

  const unknown = payload.extraRoles.find((item) => !isRole(item))
  if (unknown !== undefined) return `Unknown role: ${unknown}`
  const notExtra = payload.extraRoles.find((item) => !EXTRA_ROLES.includes(item))
  if (notExtra) return `${notExtra} cannot be an extra role.`
  return null
}
