import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  ADMIN_ROLES,
  BILLING_ROLES,
  CHANGE_ORDER_APPROVER_ROLES,
  CHANGE_ORDER_ROLES,
  CUSTOMER_SERVICE_ROLES,
  DRAW_INVOICE_ROLES,
  PAGE_ROLES,
  PLANNING_ROLES,
  RECEIVABLES_ROLES,
  SCHEDULING_ROLES,
  canOpenPage,
  canWork,
  hasAnyRole,
  isRoleAllowed,
  pageRoles,
  profileRoles,
  rolesOf,
  startPageOf,
} from '../src/features/auth/authorization/roleAccess.js'

const ROLES = [
  'ADMIN',
  'ACCOUNTING',
  'DRAW_INVOICE',
  'PROJECT_MANAGEMENT',
  'SCHEDULING',
  'CHANGE_ORDERS',
  'CUSTOMER_SERVICE',
  'FIELD',
  'READ_ONLY',
]

test('a route without configured roles remains available', () => {
  assert.equal(isRoleAllowed('FIELD'), true)
})

test('the users route accepts administrators', () => {
  assert.equal(isRoleAllowed('ADMIN', ['ADMIN']), true)
})

test('the users route rejects every other role', () => {
  for (const role of ROLES.filter((item) => item !== 'ADMIN')) {
    assert.equal(isRoleAllowed(role, ['ADMIN']), false, role)
  }
})

test('each role works in its own area and ADMIN works in all of them', () => {
  const areas = {
    PROJECT_MANAGEMENT: PLANNING_ROLES,
    DRAW_INVOICE: DRAW_INVOICE_ROLES,
    SCHEDULING: SCHEDULING_ROLES,
    CUSTOMER_SERVICE: CUSTOMER_SERVICE_ROLES,
  }

  for (const [role, own] of Object.entries(areas)) {
    for (const [, workingRoles] of Object.entries(areas)) {
      assert.equal(canWork(role, workingRoles), workingRoles === own, `${role} in ${workingRoles}`)
    }
    assert.equal(canWork(role, ADMIN_ROLES), false, `${role} is not an administrator`)
  }
  // ACCOUNTING works in Draw & Invoice like the Draw & Invoice role, and also in Builder Setup.
  assert.equal(canWork('ACCOUNTING', DRAW_INVOICE_ROLES), true)
  assert.equal(canWork('ACCOUNTING', BILLING_ROLES), true)
  assert.equal(canWork('DRAW_INVOICE', BILLING_ROLES), false)
  for (const workingRoles of [...Object.values(areas), ADMIN_ROLES]) {
    assert.equal(canWork('ADMIN', workingRoles), true)
  }
})

test('observers work in no area', () => {
  for (const role of ['FIELD', 'READ_ONLY', undefined, null]) {
    for (const workingRoles of [
      PLANNING_ROLES,
      DRAW_INVOICE_ROLES,
      BILLING_ROLES,
      SCHEDULING_ROLES,
      CUSTOMER_SERVICE_ROLES,
      ADMIN_ROLES,
    ]) {
      assert.equal(canWork(role, workingRoles), false, String(role))
    }
  }
})

test('a page is opened by the roles that work there and by the observers', () => {
  assert.deepEqual(
    [...pageRoles(['ADMIN', 'SCHEDULING'])].sort(),
    ['ADMIN', 'FIELD', 'READ_ONLY', 'SCHEDULING'],
  )
})

test('every role opens exactly its own pages and Home', () => {
  const opens = (role) => Object.entries(PAGE_ROLES)
    .filter(([, roles]) => isRoleAllowed(role, roles))
    .map(([area]) => area)
    .sort()

  const everyArea = ['admin', 'billing', 'changeOrders', 'customerService', 'drawInvoice', 'planning', 'scheduling']

  assert.deepEqual(opens('ADMIN'), everyArea)
  assert.deepEqual(opens('PROJECT_MANAGEMENT'), ['changeOrders', 'planning'])
  assert.deepEqual(opens('ACCOUNTING'), ['billing', 'drawInvoice'])
  assert.deepEqual(opens('DRAW_INVOICE'), ['drawInvoice'])
  assert.deepEqual(opens('SCHEDULING'), ['changeOrders', 'scheduling'])
  assert.deepEqual(opens('CHANGE_ORDERS'), ['changeOrders'])
  assert.deepEqual(opens('CUSTOMER_SERVICE'), ['customerService'])
  // The observers look at every page except Users, which is not an area page, and
  // Customer Service, which only ADMIN and CUSTOMER_SERVICE open.
  const observed = everyArea.filter((area) => area !== 'customerService')
  assert.deepEqual(opens('FIELD'), observed)
  assert.deepEqual(opens('READ_ONLY'), observed)
})

test('Scheduling works Extras / COs next to Project Management, and nothing else of planning', () => {
  assert.deepEqual(CHANGE_ORDER_ROLES, ['ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING', 'CHANGE_ORDERS'])
  for (const role of ['ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING', 'CHANGE_ORDERS']) {
    assert.equal(canWork(role, CHANGE_ORDER_ROLES), true, role)
  }
  for (const role of ['ACCOUNTING', 'DRAW_INVOICE', 'CUSTOMER_SERVICE', 'FIELD', 'READ_ONLY']) {
    assert.equal(canWork(role, CHANGE_ORDER_ROLES), false, role)
  }
  // Jobs, Plans & Options and Pricing stay with Project Management.
  assert.equal(canWork('SCHEDULING', PLANNING_ROLES), false)
  assert.equal(canOpenPage('SCHEDULING', 'planning'), false)
})

test('the Draw & Invoice role opens Draw & Invoice and no other page', () => {
  assert.equal(canOpenPage('DRAW_INVOICE', 'drawInvoice'), true)
  for (const area of ['billing', 'changeOrders', 'planning', 'scheduling', 'customerService', 'admin']) {
    assert.equal(canOpenPage('DRAW_INVOICE', area), false, area)
  }
  assert.equal(isRoleAllowed('DRAW_INVOICE', ADMIN_ROLES), false)
})

test('Builder Setup stays with Accounting: the Draw & Invoice role does not open it', () => {
  assert.equal(canOpenPage('ACCOUNTING', 'billing'), true)
  assert.equal(canOpenPage('DRAW_INVOICE', 'billing'), false)
})

test('what is owed is for the billing roles and READ_ONLY, not for FIELD or the Draw & Invoice role', () => {
  for (const role of ['ADMIN', 'ACCOUNTING', 'READ_ONLY']) {
    assert.equal(isRoleAllowed(role, RECEIVABLES_ROLES), true, role)
  }
  for (const role of ['FIELD', 'DRAW_INVOICE', 'PROJECT_MANAGEMENT', 'SCHEDULING', 'CUSTOMER_SERVICE']) {
    assert.equal(isRoleAllowed(role, RECEIVABLES_ROLES), false, role)
  }
  // Only what is owed is hidden: FIELD still opens the billing pages to look.
  assert.equal(canOpenPage('FIELD', 'billing'), true)
})

test('the Draw & Invoice and Extra / Change Orders roles start on their page, everyone else on Home', () => {
  assert.equal(startPageOf('DRAW_INVOICE'), '/draw-invoice')
  assert.equal(startPageOf('CHANGE_ORDERS'), '/change-orders')
  for (const role of ROLES.filter((item) => item !== 'DRAW_INVOICE' && item !== 'CHANGE_ORDERS')) {
    assert.equal(startPageOf(role), '/', role)
  }
  assert.equal(startPageOf(undefined), '/')
})

test('only Admin and Extra / Change Orders approve, and Extra / Change Orders works in no other area', () => {
  assert.deepEqual(CHANGE_ORDER_APPROVER_ROLES, ['ADMIN', 'CHANGE_ORDERS'])
  for (const role of ['PROJECT_MANAGEMENT', 'SCHEDULING', 'ACCOUNTING', 'DRAW_INVOICE', 'FIELD', 'READ_ONLY']) {
    assert.equal(canWork(role, CHANGE_ORDER_APPROVER_ROLES), false, role)
  }
  for (const workingRoles of [PLANNING_ROLES, DRAW_INVOICE_ROLES, BILLING_ROLES, SCHEDULING_ROLES, CUSTOMER_SERVICE_ROLES, ADMIN_ROLES]) {
    assert.equal(canWork('CHANGE_ORDERS', workingRoles), false)
  }
})

test('a user with several roles works wherever any of them works', () => {
  const schedulerWithCos = ['SCHEDULING', 'CHANGE_ORDERS']
  assert.deepEqual(rolesOf(schedulerWithCos), schedulerWithCos)
  assert.deepEqual(rolesOf('SCHEDULING'), ['SCHEDULING'])
  assert.deepEqual(rolesOf(undefined), [])
  assert.deepEqual(rolesOf([null, 'ACCOUNTING']), ['ACCOUNTING'])
  assert.equal(hasAnyRole(schedulerWithCos, CHANGE_ORDER_APPROVER_ROLES), true)
  assert.equal(canWork(schedulerWithCos, SCHEDULING_ROLES), true)
  assert.equal(canWork(schedulerWithCos, CHANGE_ORDER_APPROVER_ROLES), true)
  assert.equal(canWork(schedulerWithCos, PLANNING_ROLES), false)
  assert.equal(canWork(schedulerWithCos, ADMIN_ROLES), false)
  assert.equal(canOpenPage(schedulerWithCos, 'scheduling'), true)
  assert.equal(canOpenPage(schedulerWithCos, 'changeOrders'), true)
  assert.equal(canOpenPage(schedulerWithCos, 'drawInvoice'), false)
  assert.equal(canOpenPage(['ACCOUNTING', 'SCHEDULING'], 'billing'), true)
  assert.equal(canOpenPage(['ACCOUNTING', 'SCHEDULING'], 'scheduling'), true)
  assert.equal(isRoleAllowed([], ['ADMIN']), false)
  assert.equal(isRoleAllowed([], []), true)
})

test('the main role, the first one, decides the start page', () => {
  assert.equal(startPageOf(['SCHEDULING', 'CHANGE_ORDERS']), '/')
  assert.equal(startPageOf(['CHANGE_ORDERS', 'SCHEDULING']), '/change-orders')
  assert.equal(startPageOf(['DRAW_INVOICE', 'SCHEDULING']), '/draw-invoice')
  assert.equal(startPageOf([]), '/')
})

test('every page except Home says who may open it', () => {
  const source = readFileSync(new URL('../src/routes/navigation.jsx', import.meta.url), 'utf8')
  const pages = source.match(/\bpath: '/g)?.length ?? 0
  const guarded = source.match(/\ballowedRoles:/g)?.length ?? 0

  assert.ok(pages > 10)
  assert.equal(guarded, pages - 1, 'a page was added without allowedRoles')
})

test('every Draw & Invoice route answers to the Draw & Invoice roles, but one Package, and Builder Setup does not', () => {
  const source = readFileSync(new URL('../src/routes/navigation.jsx', import.meta.url), 'utf8')
  const accessOf = new Map(
    [...source.matchAll(/path: '(\/[^']*)'[\s\S]*?allowedRoles: (\w+)/g)].map(([, path, roles]) => [path, roles]),
  )
  const drawInvoicePaths = [...accessOf.keys()].filter((path) => path.startsWith('/draw-invoice'))

  assert.equal(drawInvoicePaths.length, 4, 'the page and its three contextual routes')
  // Scheduling opens one Package, from the page Options, and none of the lists.
  const onePackage = (path) => path.endsWith('/package/:packageId')
  for (const path of drawInvoicePaths) assert.equal(accessOf.get(path), onePackage(path) ? 'onePackagePage' : 'drawInvoicePage', path)
  assert.match(source, /const onePackagePage = \[\.\.\.new Set\(\[\.\.\.drawInvoicePage, \.\.\.SCHEDULING_ROLES\]\)\]/)
  assert.equal(accessOf.get('/builder-draw-schedules'), 'billingPage')
})

test('Hyphen Orders opens for Admins and Scheduling, and only Admins get the orders and messages', () => {
  const routes = readFileSync(new URL('../src/routes/navigation.jsx', import.meta.url), 'utf8')
  assert.match(routes, /path: '\/hyphen-orders',[\s\S]*?allowedRoles: SCHEDULING_ROLES,/)
  assert.deepEqual(ROLES.filter((role) => canWork(role, SCHEDULING_ROLES)), ['ADMIN', 'SCHEDULING'])

  const page = readFileSync(new URL('../src/features/hyphen-orders/components/HyphenOrders.jsx', import.meta.url), 'utf8')
  assert.match(page, /canWork\(profile\?\.roles, ADMIN_ROLES\) \? <AdminHyphenOrders \/> : <SchedulingHyphenOrders \/>/)
})

test('a Scheduling user with the personal access also opens Customer Service; the rest do not', () => {
  const opens = (profile, area) => isRoleAllowed(rolesOf(profile), PAGE_ROLES[area])
  const anelda = { role: 'SCHEDULING', customerServiceAccess: true }

  assert.deepEqual(rolesOf(anelda), ['SCHEDULING', 'CUSTOMER_SERVICE'])
  for (const area of ['customerService', 'scheduling', 'changeOrders']) {
    assert.equal(opens(anelda, area), true, area)
  }
  for (const area of ['planning', 'billing', 'drawInvoice', 'admin']) {
    assert.equal(opens(anelda, area), false, area)
  }

  assert.equal(opens({ role: 'SCHEDULING', customerServiceAccess: false }, 'customerService'), false)
  assert.equal(opens({ role: 'SCHEDULING' }, 'customerService'), false)
  // It counts for no other role, so it stops by itself when the role changes.
  for (const role of ['PROJECT_MANAGEMENT', 'ACCOUNTING', 'DRAW_INVOICE', 'FIELD', 'READ_ONLY']) {
    assert.deepEqual(rolesOf({ role, customerServiceAccess: true }), [role])
    assert.equal(opens({ role, customerServiceAccess: true }, 'customerService'), false, role)
  }
  assert.deepEqual(rolesOf(null), [])
  assert.equal(opens(null, 'customerService'), false)
})

test('a profile joins its extra roles and the personal Customer Service access', () => {
  const scheduler = { role: 'SCHEDULING', extraRoles: ['CHANGE_ORDERS'], customerServiceAccess: true }
  assert.deepEqual(profileRoles(scheduler), ['SCHEDULING', 'CHANGE_ORDERS', 'CUSTOMER_SERVICE'])
  assert.deepEqual(rolesOf(scheduler), ['SCHEDULING', 'CHANGE_ORDERS', 'CUSTOMER_SERVICE'])
  // The signed-in profile already carries `roles`: that list is the one read.
  assert.deepEqual(rolesOf({ ...scheduler, roles: ['SCHEDULING', 'CHANGE_ORDERS'] }), ['SCHEDULING', 'CHANGE_ORDERS'])
  // An extra CUSTOMER_SERVICE role opens Customer Service by itself, once.
  const accountant = { role: 'ACCOUNTING', extraRoles: ['CUSTOMER_SERVICE'], customerServiceAccess: true }
  assert.deepEqual(profileRoles(accountant), ['ACCOUNTING', 'CUSTOMER_SERVICE'])
  assert.equal(isRoleAllowed(rolesOf(accountant), PAGE_ROLES.customerService), true)
  assert.deepEqual(profileRoles({ role: 'SCHEDULING', extraRoles: ['CUSTOMER_SERVICE'], customerServiceAccess: true }),
    ['SCHEDULING', 'CUSTOMER_SERVICE'])
})
