// A user has a main role (`profile.role`) and may also work as other roles (`profile.extraRoles`);
// `profile.roles` holds them all, the main one first. Every check below takes one role, such a
// list or a profile, and lets the person in when any of their roles is allowed (the database
// checks the same way).

/** Every role in `value`: one role, a list of roles, a profile (its `roles`, else its role), or nothing. */
export function rolesOf(value) {
  if (Array.isArray(value)) return value.filter(Boolean)
  if (value && typeof value === 'object') {
    return Array.isArray(value.roles) ? rolesOf(value.roles) : profileRoles(value)
  }
  return value ? [value] : []
}

/**
 * The roles of a profile as the app reads them: the main role, the extra roles and, for a
 * Scheduling user with the personal access an ADMIN gave them in Users, CUSTOMER_SERVICE
 * too. That access counts only while the main role is SCHEDULING (the database says the same).
 */
export function profileRoles({ role, extraRoles, customerServiceAccess } = {}) {
  if (!role) return []
  const roles = [role, ...(extraRoles ?? [])]
  if (role === 'SCHEDULING' && customerServiceAccess === true) roles.push('CUSTOMER_SERVICE')
  return [...new Set(roles.filter(Boolean))]
}

/** Whether any of the roles is one of `roles`. */
export function hasAnyRole(roleOrRoles, roles) {
  return rolesOf(roleOrRoles).some((role) => roles.includes(role))
}

export function isRoleAllowed(role, allowedRoles) {
  return !allowedRoles?.length || hasAnyRole(role, allowedRoles)
}

// Who works in each area. ADMIN is in every list. These mirror the roles the
// database checks, so a button is only offered to someone who can use it.
export const PLANNING_ROLES = ['ADMIN', 'PROJECT_MANAGEMENT'] // Jobs, Plans & Options, Pricing
// Extras / Change Orders are written by Project Management and also by Scheduling, who owns the Calendar
// the approved ones are scheduled on, and by CHANGE_ORDERS, the role that runs them from start to end. Only
// ADMIN and CHANGE_ORDERS approve, move an approved one back to Draft or cancel it (the database says the same).
export const CHANGE_ORDER_ROLES = ['ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING', 'CHANGE_ORDERS']
export const CHANGE_ORDER_APPROVER_ROLES = ['ADMIN', 'CHANGE_ORDERS']
// Draw & Invoice: Packages, Documents, notes and the QuickBooks invoice of a Package.
// DRAW_INVOICE works only here; ACCOUNTING also owns Builder Setup and A/R.
export const DRAW_INVOICE_ROLES = ['ADMIN', 'ACCOUNTING', 'DRAW_INVOICE']
export const BILLING_ROLES = ['ADMIN', 'ACCOUNTING'] // Builder Setup, and the A/R tab of Draw & Invoice
export const SCHEDULING_ROLES = ['ADMIN', 'SCHEDULING'] // Calendar, Sequence Sheets
export const CUSTOMER_SERVICE_ROLES = ['ADMIN', 'CUSTOMER_SERVICE']
export const ADMIN_ROLES = ['ADMIN'] // People, Builder Contacts, Users
// The Valtrim Billing Assistant reads the whole database for its answers, so only Admins ask it for now. The
// database decides the same (private.can_use_billing_assistant): change both together.
export const ASSISTANT_ROLES = ['ADMIN']

// FIELD and READ_ONLY work in no area of their own; they open every page to
// look, except Customer Service, and the database lets them change nothing.
const OBSERVER_ROLES = ['FIELD', 'READ_ONLY']

// The roles that may open a page: the ones that work there, plus the observers.
export function pageRoles(...workingRoles) {
  return [...new Set([...workingRoles.flat(), ...OBSERVER_ROLES])]
}

export function canWork(role, workingRoles) {
  return isRoleAllowed(role, workingRoles)
}

// Who may open the pages of each area.
export const PAGE_ROLES = {
  planning: pageRoles(PLANNING_ROLES),
  changeOrders: pageRoles(CHANGE_ORDER_ROLES),
  drawInvoice: pageRoles(DRAW_INVOICE_ROLES),
  billing: pageRoles(BILLING_ROLES),
  scheduling: pageRoles(SCHEDULING_ROLES),
  // No observers: it holds homeowners' contact details, and the database refuses them.
  customerService: CUSTOMER_SERVICE_ROLES,
  admin: pageRoles(ADMIN_ROLES),
}

// Who sees what is owed: the A/R tab inside Draw & Invoice and the Home card. The
// billing roles and READ_ONLY, but not the Draw & Invoice role nor FIELD.
export const RECEIVABLES_ROLES = PAGE_ROLES.billing.filter((role) => role !== 'FIELD')

// Whether the role may open the pages of an area (a key of PAGE_ROLES). A link
// to a page a role cannot open only leads to "Access denied", so it is not shown.
export function canOpenPage(role, area) {
  return isRoleAllowed(role, PAGE_ROLES[area])
}

// Roles with no Home dashboard start on a page of their own: Home reads the
// Calendar, Jobs and collections, which they do not work with. The main role decides it.
const START_PAGES = { DRAW_INVOICE: '/draw-invoice', CHANGE_ORDERS: '/change-orders' }

export function startPageOf(role) {
  return START_PAGES[rolesOf(role)[0]] ?? '/'
}
