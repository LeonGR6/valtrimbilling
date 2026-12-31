import {
  ArPage,
  ArCheckPage,
  AssistantPage,
  CalendarPage,
  ChangeOrdersPage,
  NewChangeOrderPage,
  ChangeOrdersFromPoPage,
  ChangeOrderDetailPage,
  EditChangeOrderPage,
  BuilderDrawSchedulesPage,
  HomePage,
  HyphenOrdersPage,
  JobsPage,
  KbOrdersPage,
  OptionsPage,
  DrawAndInvoicePage,
  PeoplePage,
  PricingPage,
  PurchasingPage,
  SequenceSheetsPage,
  BuilderContactsPage,
  CustomerServicePage,
  UsersPage,
  ActivityHistoryPage,
  HyphenRequestsPage,
} from './lazyPages.jsx'
import { ADMIN_ROLES, ASSISTANT_ROLES, PAGE_ROLES, RECEIVABLES_ROLES, SCHEDULING_ROLES } from '../features/auth/authorization/roleAccess.js'
import StartPageGate from '../features/auth/context/StartPageGate.jsx'
import { CHANGE_ORDERS_ENABLED, HYPHEN_REQUESTS_ENABLED } from '../config/appConfig.js'

// Who may open each page: the roles that work there, plus the observers
// (FIELD, READ_ONLY) who only look. Home has no list, so everyone opens it,
// except the roles that start on a page of their own (see StartPageGate).
const {
  planning: planningPage,
  changeOrders: changeOrdersPage,
  drawInvoice: drawInvoicePage,
  billing: billingPage,
  scheduling: schedulingPage,
  customerService: customerServicePage,
  admin: adminPage,
} = PAGE_ROLES
// Scheduling opens the Plans of a Job and a Package from the page Options, to see them: what is edited there asks for the
// roles of each area.
const jobPlansPage = [...new Set([...planningPage, ...SCHEDULING_ROLES])]
const onePackagePage = [...new Set([...drawInvoicePage, ...SCHEDULING_ROLES])]

// Single source of truth for the app's navigable routes.
// Both AppRoutes and the Sidebar read from here.
const changeOrdersRoute = {
  path: '/change-orders',
  label: 'Extra / Change Orders',
  icon: 'change-orders',
  element: <ChangeOrdersPage />,
  allowedRoles: changeOrdersPage,
}

const changeOrdersContextualRoutes = [
  { path: '/change-orders/new', element: <NewChangeOrderPage />, allowedRoles: changeOrdersPage },
  // The builder's PO first: its Job is worked out and a Draft is created for every order in it.
  { path: '/change-orders/from-po', element: <ChangeOrdersFromPoPage />, allowedRoles: changeOrdersPage },
  // Draw & Invoice opens an Extra / CO from its Change Orders tab to see it and invoice it, and changes nothing
  // else of it. Scheduling works Extras / COs like Project Management (and opens one from a CO event of the Calendar).
  {
    path: '/change-orders/:changeOrderId',
    element: <ChangeOrderDetailPage />,
    allowedRoles: [...new Set([...changeOrdersPage, ...drawInvoicePage])],
  },
  { path: '/change-orders/:changeOrderId/edit', element: <EditChangeOrderPage />, allowedRoles: changeOrdersPage },
]

const hyphenRequestsRoute = {
  path: '/hyphen-requests',
  label: 'Hyphen Requests',
  icon: 'hyphen-requests',
  element: <HyphenRequestsPage />,
  allowedRoles: ADMIN_ROLES,
}

export const navigationRoutes = [
  {
    path: '/',
    label: 'Home',
    icon: 'home',
    element: <StartPageGate><HomePage /></StartPageGate>,
  },
  {
    path: '/assistant',
    label: 'Ask Valtrim',
    icon: 'assistant',
    element: <AssistantPage />,
    allowedRoles: ASSISTANT_ROLES,
  },
  {
    path: '/calendar',
    label: 'Calendar',
    icon: 'calendar',
    element: <CalendarPage />,
    allowedRoles: schedulingPage,
  },
  { path: '/jobs', label: 'Jobs', icon: 'jobs', element: <JobsPage />, allowedRoles: planningPage },
  {
    path: '/sequence-sheets',
    label: 'Sequence Sheets',
    icon: 'sequence-sheets',
    element: <SequenceSheetsPage />,
    allowedRoles: schedulingPage,
  },
  {
    path: '/draw-invoice',
    label: 'Draw & Invoice Packages',
    icon: 'draw-invoice',
    element: <DrawAndInvoicePage />,
    allowedRoles: drawInvoicePage,
  },
  ...(CHANGE_ORDERS_ENABLED ? [changeOrdersRoute] : []),
  // The checks received and what each Lot still owes. The database decides the same (private.can_read_ar).
  { path: '/ar', label: 'AR', icon: 'ar', element: <ArPage />, allowedRoles: RECEIVABLES_ROLES },
  {
    path: '/builder-draw-schedules',
    label: 'Builder Setup',
    icon: 'builder-draw-schedules',
    element: <BuilderDrawSchedulesPage />,
    allowedRoles: billingPage,
  },
  { path: '/people', label: 'Company Contacts', icon: 'people', element: <PeoplePage />, allowedRoles: adminPage },
  { path: '/pricing', label: 'Plan Pricing', icon: 'pricing', element: <PricingPage />, allowedRoles: planningPage },
  {
    path: '/history',
    label: 'Activity History',
    icon: 'activity-history',
    element: <ActivityHistoryPage />,
    allowedRoles: ['ADMIN'],
  },
  {
    path: '/users',
    label: 'Users & Roles',
    icon: 'users',
    element: <UsersPage />,
    allowedRoles: ADMIN_ROLES,
  },
  // The Options of both portals in one place, for Admins and Scheduling (private.require_option_reviewer).
  {
    path: '/options',
    label: 'Options',
    icon: 'options',
    element: <OptionsPage />,
    allowedRoles: SCHEDULING_ROLES,
  },
  // Hyphen SupplyPro orders. Admins see it all (private.can_read_spconnect); Scheduling only the Sequence Sheets
  // part (private.can_use_spconnect_sheets). The page shows each one its own.
  {
    path: '/hyphen-orders',
    label: 'Hyphen Orders',
    icon: 'hyphen-orders',
    element: <HyphenOrdersPage />,
    allowedRoles: SCHEDULING_ROLES,
  },
  // The orders of the KB Home portal. Admins only, decided by the database (private.require_kb_portal_admin).
  {
    path: '/kb-orders',
    label: 'KB Orders',
    icon: 'kb-orders',
    element: <KbOrdersPage />,
    allowedRoles: ADMIN_ROLES,
  },
  // Purchasing Control (PO Check), stage 1: preview only. Admins only, decided by the database
  // (valtrim.begin_purchasing_run and the RLS of valtrim.purchasing_runs).
  {
    path: '/purchasing',
    label: 'Purchasing (PO Check)',
    icon: 'purchasing',
    element: <PurchasingPage />,
    allowedRoles: ADMIN_ROLES,
  },
  {
    path: '/builder-contacts',
    label: 'Builder Contacts',
    icon: 'builder-contacts',
    element: <BuilderContactsPage />,
    allowedRoles: adminPage,
  },
  {
    path: '/customer-service',
    label: 'Customer Service',
    icon: 'customer-service',
    element: <CustomerServicePage />,
    allowedRoles: customerServicePage,
  },
  ...(HYPHEN_REQUESTS_ENABLED ? [hyphenRequestsRoute] : []),
  {
    path: '/customer-service/proposals',
    label: 'Customer Service Proposals',
    icon: 'customer-service',
    element: <CustomerServicePage />,
    allowedRoles: customerServicePage,
  },
  {
    path: '/customer-service/calendar',
    label: 'Customer Service Calendar',
    icon: 'customer-service',
    element: <CustomerServicePage />,
    allowedRoles: customerServicePage,
  },
  {
    path: '/customer-service/history',
    label: 'Customer Service History',
    icon: 'customer-service',
    element: <CustomerServicePage />,
    allowedRoles: customerServicePage,
  },

]

// Context routes keep the selected builder and Job in the URL while the
// sidebar continues to link to each module's general entry point. They answer
// to the same roles as the page they belong to.
export const contextualRoutes = [
  ...(CHANGE_ORDERS_ENABLED ? changeOrdersContextualRoutes : []),
  { path: '/ar/checks/:checkId', element: <ArCheckPage />, allowedRoles: RECEIVABLES_ROLES },
  { path: '/jobs/builder/:builderId', element: <JobsPage />, allowedRoles: planningPage },
  {
    path: '/jobs/builder/:builderId/job/:jobId/plans-options',
    element: <JobsPage />,
    allowedRoles: jobPlansPage,
  },
  {
    path: '/sequence-sheets/builder/:builderId/job/:jobId',
    element: <SequenceSheetsPage />,
    allowedRoles: schedulingPage,
  },
  {
    path: '/sequence-sheets/builder/:builderId/job/:jobId/phase/:phaseId',
    element: <SequenceSheetsPage />,
    allowedRoles: schedulingPage,
  },
  {
    path: '/pricing/builder/:builderId/job/:jobId',
    element: <PricingPage />,
    allowedRoles: planningPage,
  },
  {
    path: '/draw-invoice/builder/:builderId/job/:jobId',
    element: <DrawAndInvoicePage />,
    allowedRoles: drawInvoicePage,
  },
  {
    path: '/draw-invoice/builder/:builderId/job/:jobId/phase/:phaseId',
    element: <DrawAndInvoicePage />,
    allowedRoles: drawInvoicePage,
  },
  {
    path: '/draw-invoice/builder/:builderId/job/:jobId/phase/:phaseId/package/:packageId',
    element: <DrawAndInvoicePage />,
    allowedRoles: onePackagePage,
  },
]
