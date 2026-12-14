// Application users and their access level. Unlike features/people, these are
// internal users who sign in to the app — not builder-side contacts.
//
// A user has a main role (where the app starts) and may also work as other roles (`extraRoles`), so
// access can be combined: a Scheduling user who also approves Extras / Change Orders, for example.
//
// `scoped` marks the roles whose access is limited to specific projects. The
// rest see every community, so the project picker is hidden for them.
export const userRoleOptions = [
  {
    value: 'ADMIN',
    label: 'Admin',
    description: 'Full access to every module and setting.',
    scoped: false,
  },
  {
    value: 'ACCOUNTING',
    label: 'Accounting',
    description: 'Draw & Invoice (Packages, QuickBooks, payments, releases and notes, A/R) and Builder Setup.',
    adds: 'Draw & Invoice with A/R, and Builder Setup.',
    scoped: false,
  },
  {
    value: 'DRAW_INVOICE',
    label: 'Draw & Invoice',
    description: 'Only Draw & Invoice: Packages, Documents, notes and QuickBooks invoices. No A/R and no other module.',
    adds: 'Draw & Invoice: Packages, Documents, notes and QuickBooks invoices.',
    scoped: false,
  },
  {
    value: 'PROJECT_MANAGEMENT',
    label: 'Project Management',
    description: 'Jobs, Plans & Options, Plan Pricing, Purchase Orders and Change Orders.',
    adds: 'Jobs, Plans & Options, Plan Pricing, Purchase Orders and Extras / Change Orders.',
    scoped: true,
  },
  {
    value: 'SCHEDULING',
    label: 'Scheduling',
    description: 'Production Calendar, Sequence Sheets, and Extras / Change Orders up to approval.',
    adds: 'Production Calendar, Sequence Sheets, and Extras / Change Orders up to approval.',
    scoped: true,
  },
  {
    value: 'CHANGE_ORDERS',
    label: 'Extra / Change Orders',
    description: 'Extras / Change Orders from start to end: approving them, moving an approved one back to Draft and cancelling it included.',
    adds: 'Extras / Change Orders, approving them included.',
    scoped: false,
  },
  {
    value: 'CUSTOMER_SERVICE',
    label: 'Customer Service',
    description: 'The Customer Service module.',
    adds: 'The Customer Service module.',
    scoped: false,
  },
  {
    value: 'FIELD',
    label: 'Field / Foreman',
    description: 'Assigned work only. Marks jobs complete and never sees pricing.',
    scoped: true,
  },
  {
    value: 'READ_ONLY',
    label: 'Read Only',
    description: 'Reports only, with no ability to change anything.',
    scoped: false,
  },
]

// Only Scheduling can be given Customer Service person by person.
export function canHaveCustomerServiceAccess(role) {
  return role === 'SCHEDULING'
}

export function isScopedRole(role) {
  return Boolean(userRoleOptions.find((option) => option.value === role)?.scoped)
}

// The roles a user may have besides the main one. Admin already reaches everything, and Field / Foreman
// and Read Only add nothing to another role (the database refuses them too).
export const extraRoleValues = [
  'ACCOUNTING',
  'DRAW_INVOICE',
  'PROJECT_MANAGEMENT',
  'SCHEDULING',
  'CHANGE_ORDERS',
  'CUSTOMER_SERVICE',
]

// `adds` says what the role adds when it is an extra role of someone else.
export const extraRoleOptions = userRoleOptions.filter((option) => extraRoleValues.includes(option.value))

/** The extra roles a user with `role` as main role can have: none for an Admin, never the main role itself. */
export function extraRolesFor(role, extraRoles = []) {
  if (role === 'ADMIN') return []
  return extraRoleValues.filter((value) => value !== role && extraRoles.includes(value))
}

/** Whether any role of the user (main or extra) can be limited to some projects. */
export function hasScopedRole(role, extraRoles = []) {
  return [role, ...extraRolesFor(role, extraRoles)].some(isScopedRole)
}

// Placeholder project list. Replace with the communities table once the
// backend exists — project access will become a real foreign key.
export const projectOptions = [
  { value: 'ANDARA_P1', label: 'Andara Phase 1' },
  { value: 'ANDARA_P2', label: 'Andara Phase 2' },
  { value: 'CEDAR_GROVE', label: 'Cedar Grove' },
  { value: 'STONEBROOK', label: 'Stonebrook' },
  { value: 'SKY', label: 'Sky' },
]

export const projectLabels = Object.fromEntries(
  projectOptions.map(({ value, label }) => [value, label]),
)

export const userRoleLabels = Object.fromEntries(
  userRoleOptions.map(({ value, label }) => [value, label]),
)

export const userRoleDescriptions = Object.fromEntries(
  userRoleOptions.map(({ value, description }) => [value, description]),
)

export const userStatusOptions = [
  { value: 'PENDING_INVITE', label: 'Invitation pending', color: 'warning' },
  { value: 'NEVER_SIGNED_IN', label: 'Never signed in', color: 'info' },
  { value: 'ACTIVE', label: 'Active', color: 'success' },
  { value: 'INACTIVE', label: 'Inactive', color: 'error' },
]

export const userStatusByValue = Object.fromEntries(
  userStatusOptions.map((status) => [status.value, status]),
)

export const emptyUser = {
  name: '',
  email: '',
  phone: '',
  role: 'READ_ONLY',
  extraRoles: [],
  // When true the user reaches every community and projectAccess is ignored.
  allProjects: true,
  projectAccess: [],
  // Personal Customer Service access; only a Scheduling user can have it.
  customerServiceAccess: false,
  isActive: true,
}

export const initialUsers = [
  {
    id: 1,
    name: 'Leon Garcia',
    email: 'leon.garcia@valtrim.com',
    phone: '+19515550110',
    allProjects: true,
    projectAccess: [],
    role: 'ADMIN',
    isActive: true,
    lastLoginAt: '2026-08-18T15:42:00',
  },
  {
    id: 2,
    name: 'Marisol Vega',
    email: 'marisol.vega@valtrim.com',
    phone: '+19515550127',
    allProjects: true,
    projectAccess: [],
    role: 'ACCOUNTING',
    isActive: true,
    lastLoginAt: '2026-08-19T08:05:00',
  },
  {
    id: 3,
    name: 'Andres Salinas',
    email: 'andres.salinas@valtrim.com',
    phone: '+19515550143',
    allProjects: false,
    projectAccess: ['ANDARA_P1', 'ANDARA_P2'],
    role: 'PROJECT_MANAGEMENT',
    isActive: true,
    lastLoginAt: '2026-08-17T11:20:00',
  },
  {
    id: 4,
    name: 'Priya Nair',
    email: 'priya.nair@valtrim.com',
    phone: '+19515550158',
    allProjects: true,
    projectAccess: [],
    role: 'SCHEDULING',
    isActive: true,
    lastLoginAt: '2026-08-19T07:31:00',
  },
  {
    id: 5,
    name: 'Hector Ramos',
    email: 'hector.ramos@valtrim.com',
    phone: '+19515550166',
    allProjects: false,
    projectAccess: ['ANDARA_P1'],
    role: 'FIELD',
    isActive: true,
    lastLoginAt: '2026-08-18T06:12:00',
  },
  {
    id: 6,
    name: 'Dwayne Fletcher',
    email: 'dwayne.fletcher@valtrim.com',
    phone: '+19515550172',
    allProjects: false,
    projectAccess: ['STONEBROOK', 'SKY'],
    role: 'FIELD',
    isActive: true,
    lastLoginAt: null,
  },
  {
    id: 7,
    name: 'Karen Oyelaran',
    email: 'karen.oyelaran@valtrim.com',
    phone: '',
    allProjects: true,
    projectAccess: [],
    role: 'READ_ONLY',
    isActive: true,
    lastLoginAt: '2026-08-12T14:58:00',
  },
  {
    id: 8,
    name: 'Sofia Bianchi',
    email: 'sofia.bianchi@valtrim.com',
    phone: '+19515550189',
    allProjects: true,
    projectAccess: [],
    role: 'ACCOUNTING',
    isActive: false,
    lastLoginAt: '2026-05-30T16:44:00',
  },
  {
    id: 9,
    name: 'Dana Ortiz',
    email: 'dana.ortiz@valtrim.com',
    phone: '(951) 555-0195',
    // Service requests come in from every community, so the coordinator who
    // works them is not scoped to a subset of projects.
    allProjects: true,
    projectAccess: [],
    // Closest role in the catalog to what she actually does, which is booking
    // technician visits. A dedicated Customer Service role is a permissions
    // decision that belongs with RLS.
    role: 'SCHEDULING',
    isActive: true,
    lastLoginAt: '2026-08-28T07:58:00',
  },
]
