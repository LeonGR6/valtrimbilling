// The roles of a user of the app: the main one (app_users.role) and the ones they also work as
// (app_users.extra_roles). A function that checks who is calling reads both and lets the person in when any of
// their roles is allowed, the way private.has_app_role does in the database.

/** The columns of app_users to select to know someone's roles. */
export const ROLE_COLUMNS = 'role, extra_roles'

export interface RoleProfile {
  role?: string | null
  extra_roles?: readonly string[] | null
}

/** Every role of a profile, the main one first, without repeats. */
export function rolesOf(profile: RoleProfile | null | undefined): string[] {
  if (!profile) return []
  return [...new Set([profile.role, ...(profile.extra_roles ?? [])].filter((role): role is string => Boolean(role)))]
}

/** Whether any role of the profile is one of `allowed`. */
export function hasAnyRole(profile: RoleProfile | null | undefined, allowed: readonly string[]): boolean {
  return rolesOf(profile).some((role) => allowed.includes(role))
}
