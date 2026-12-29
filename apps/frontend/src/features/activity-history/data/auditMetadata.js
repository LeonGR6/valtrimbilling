import { formatMoney } from '../../../utils/format.js'

// Every action the database or the users-admin function records today. A code missing
// here still shows with a readable label, but it cannot be picked in the filter.
export const auditActionDetails = {
  USER_INVITED: { module: 'USERS', label: 'User invited', color: 'info' },
  INVITATION_RESENT: { module: 'USERS', label: 'Invitation resent', color: 'info' },
  USER_UPDATED: { module: 'USERS', label: 'User updated', color: 'primary' },
  ROLE_CHANGED: { module: 'USERS', label: 'Role changed', color: 'warning' },
  PROJECT_ACCESS_CHANGED: { module: 'USERS', label: 'Project access changed', color: 'warning' },
  CUSTOMER_SERVICE_ACCESS_CHANGED: { module: 'USERS', label: 'Customer Service access changed', color: 'warning' },
  USER_DEACTIVATED: { module: 'USERS', label: 'User deactivated', color: 'error' },
  USER_REACTIVATED: { module: 'USERS', label: 'User reactivated', color: 'success' },
  ACTION_REJECTED: { module: 'USERS', label: 'Action rejected', color: 'error' },
  BUILDER_CREATED: { module: 'BUILDERS', label: 'Builder created', color: 'info' },
  BUILDER_UPDATED: { module: 'BUILDERS', label: 'Builder updated', color: 'primary' },
  BUILDER_DEACTIVATED: { module: 'BUILDERS', label: 'Builder deactivated', color: 'error' },
  BUILDER_REACTIVATED: { module: 'BUILDERS', label: 'Builder reactivated', color: 'success' },
  BUILDER_ALIAS_ADDED: { module: 'BUILDERS', label: 'Builder other name added', color: 'info' },
  BUILDER_ALIAS_REMOVED: { module: 'BUILDERS', label: 'Builder other name removed', color: 'warning' },
  BUILDER_CONTACT_CREATED: { module: 'BUILDER_CONTACTS', label: 'Builder contact created', color: 'info' },
  BUILDER_CONTACT_UPDATED: { module: 'BUILDER_CONTACTS', label: 'Builder contact updated', color: 'primary' },
  BUILDER_CONTACT_DEACTIVATED: { module: 'BUILDER_CONTACTS', label: 'Builder contact deactivated', color: 'error' },
  BUILDER_CONTACT_REACTIVATED: { module: 'BUILDER_CONTACTS', label: 'Builder contact reactivated', color: 'success' },
  SUPERVISOR_CREATED: { module: 'PEOPLE', label: 'Supervisor created', color: 'info' },
  SUPERVISOR_UPDATED: { module: 'PEOPLE', label: 'Supervisor updated', color: 'primary' },
  SUPERVISOR_DEACTIVATED: { module: 'PEOPLE', label: 'Supervisor deactivated', color: 'error' },
  SUPERVISOR_REACTIVATED: { module: 'PEOPLE', label: 'Supervisor reactivated', color: 'success' },
  BUILDER_SETUP_CREATED: { module: 'BUILDER_SETUP', label: 'Builder Setup created', color: 'info' },
  BUILDER_SETUP_CHANGED: { module: 'BUILDER_SETUP', label: 'Builder Setup changed', color: 'warning' },
  BUILDER_SETUP_DEACTIVATED: { module: 'BUILDER_SETUP', label: 'Builder Setup deactivated', color: 'error' },
  BUILDER_SETUP_REACTIVATED: { module: 'BUILDER_SETUP', label: 'Builder Setup set up again', color: 'success' },
  JOB_CREATED: { module: 'JOBS', label: 'Job created', color: 'info' },
  JOB_UPDATED: { module: 'JOBS', label: 'Job updated', color: 'primary' },
  JOB_BILLING_SETUP_CHANGED: { module: 'JOBS', label: 'Job Builder Setup changed', color: 'warning' },
  JOB_DEACTIVATED: { module: 'JOBS', label: 'Job deactivated', color: 'error' },
  JOB_REACTIVATED: { module: 'JOBS', label: 'Job reactivated', color: 'success' },
  JOB_COMMUNITY_ALIAS_ADDED: { module: 'JOBS', label: 'Job community name added', color: 'info' },
  JOB_COMMUNITY_ALIAS_REMOVED: { module: 'JOBS', label: 'Job community name removed', color: 'warning' },
  PLANS_OPTIONS_ADDED: { module: 'PLANS', label: 'Plans or Options added', color: 'info' },
  PLANS_OPTIONS_UPDATED: { module: 'PLANS', label: 'Plans or Options updated', color: 'primary' },
  PLANS_OPTIONS_DELETED: { module: 'PLANS', label: 'Plans or Options deleted', color: 'error' },
  PLANS_OPTIONS_RESTORED: { module: 'PLANS', label: 'Plans or Options restored', color: 'success' },
  PLANS_OPTIONS_CHANGED: { module: 'PLANS', label: 'Several Plan and Option changes', color: 'primary' },
  PLANS_REORDERED: { module: 'PLANS', label: 'Plans reordered', color: 'primary' },
  PRICES_CHANGED: { module: 'PRICING', label: 'Prices changed', color: 'warning' },
  PHASE_PRICES_UPDATED: { module: 'PRICING', label: 'Current prices given to Lots', color: 'warning' },
  PACKAGE_CREATED: { module: 'PACKAGES', label: 'Package created', color: 'info' },
  PACKAGE_EDITED: { module: 'PACKAGES', label: 'Package edited', color: 'primary' },
  PACKAGE_LOTS_MOVED: { module: 'PACKAGES', label: 'Lots moved between Packages', color: 'primary' },
  PACKAGE_PRICES_UPDATED: { module: 'PACKAGES', label: 'Package calculated with current prices', color: 'warning' },
  PACKAGE_AMOUNT_CHANGED: { module: 'PACKAGES', label: 'Package amount changed', color: 'warning' },
  PACKAGE_STATUS_CHANGED: { module: 'PACKAGES', label: 'Package status changed', color: 'primary' },
  PACKAGE_CANCELLED: { module: 'PACKAGES', label: 'Package cancelled', color: 'error' },
  PACKAGE_EMAILED: { module: 'PACKAGES', label: 'Package emailed', color: 'success' },
  PACKAGE_DOCUMENT_SAVED: { module: 'PACKAGES', label: 'Package document saved', color: 'info' },
  PACKAGE_DOCUMENT_REPLACED: { module: 'PACKAGES', label: 'Package document replaced', color: 'primary' },
  PACKAGE_DOCUMENT_REMOVED: { module: 'PACKAGES', label: 'Package document removed', color: 'warning' },
  INVOICE_CREATED: { module: 'PACKAGES', label: 'Invoice created in QuickBooks', color: 'success' },
  INVOICE_FAILED: { module: 'PACKAGES', label: 'Invoice not created in QuickBooks', color: 'error' },
  INVOICE_DIFFERENCE_CHANGED: { module: 'PACKAGES', label: 'Invoice additional line changed', color: 'warning' },
  INVOICE_UPDATED: { module: 'PACKAGES', label: 'Invoice updated in QuickBooks', color: 'primary' },
  INVOICE_UPDATE_FAILED: { module: 'PACKAGES', label: 'Invoice not updated in QuickBooks', color: 'error' },
  INVOICE_STATE_CHANGED: { module: 'PACKAGES', label: 'Invoice status changed in QuickBooks', color: 'primary' },
  INVOICE_PAID: { module: 'PACKAGES', label: 'Invoice paid', color: 'success' },
  INVOICE_VOIDED: { module: 'PACKAGES', label: 'Invoice voided', color: 'error' },
  INVOICE_CLEARED: { module: 'PACKAGES', label: 'Invoice taken off its Package', color: 'warning' },
  QUICKBOOKS_CONNECTED: { module: 'QUICKBOOKS', label: 'QuickBooks connected', color: 'success' },
  QUICKBOOKS_MODE_CHANGED: { module: 'QUICKBOOKS', label: 'QuickBooks mode changed', color: 'warning' },
  QUICKBOOKS_CUSTOMER_LINKED: { module: 'QUICKBOOKS', label: 'Builder linked to a QuickBooks Customer', color: 'info' },
  QUICKBOOKS_CUSTOMER_UNLINKED: { module: 'QUICKBOOKS', label: 'Builder unlinked from its QuickBooks Customer', color: 'warning' },
  SERVICE_REQUEST_CREATED: { module: 'CUSTOMER_SERVICE', label: 'Request created', color: 'info' },
  SERVICE_REQUEST_UPDATED: { module: 'CUSTOMER_SERVICE', label: 'Request updated', color: 'primary' },
  SERVICE_REQUEST_INTAKE_UPDATED: { module: 'CUSTOMER_SERVICE', label: 'Request details updated', color: 'primary' },
  SERVICE_REQUEST_READY_TO_PROPOSE: { module: 'CUSTOMER_SERVICE', label: 'Request ready to propose', color: 'success' },
  SERVICE_REQUEST_NOT_DUPLICATE: { module: 'CUSTOMER_SERVICE', label: 'Request marked as not a duplicate', color: 'primary' },
  SERVICE_REQUEST_COMPLETED: { module: 'CUSTOMER_SERVICE', label: 'Request completed', color: 'success' },
  SERVICE_REQUEST_CLOSED: { module: 'CUSTOMER_SERVICE', label: 'Request closed', color: 'error' },
  SERVICE_REQUEST_REOPENED: { module: 'CUSTOMER_SERVICE', label: 'Request reopened', color: 'warning' },
  SERVICE_PROPOSAL_SENT: { module: 'CUSTOMER_SERVICE', label: 'Proposal sent', color: 'info' },
  SERVICE_PROPOSAL_UPDATED: { module: 'CUSTOMER_SERVICE', label: 'Proposal updated', color: 'primary' },
  SERVICE_PROPOSAL_REMINDER_SENT: { module: 'CUSTOMER_SERVICE', label: 'Proposal reminder sent', color: 'info' },
  SERVICE_PROPOSAL_BUILDER_CONTACTED: { module: 'CUSTOMER_SERVICE', label: 'Builder contacted about a proposal', color: 'info' },
  SERVICE_PROPOSAL_ACCEPTED: { module: 'CUSTOMER_SERVICE', label: 'Proposal accepted', color: 'success' },
  SERVICE_PROPOSAL_COUNTER_PROPOSED: { module: 'CUSTOMER_SERVICE', label: 'Customer asked for another date', color: 'warning' },
  SERVICE_PROPOSAL_REJECTED: { module: 'CUSTOMER_SERVICE', label: 'Proposal rejected', color: 'error' },
  SERVICE_PROPOSAL_CANCELLED: { module: 'CUSTOMER_SERVICE', label: 'Proposal cancelled', color: 'error' },
  SERVICE_APPOINTMENT_REGISTERED: { module: 'CUSTOMER_SERVICE', label: 'Visit scheduled', color: 'success' },
  SERVICE_APPOINTMENT_UPDATED: { module: 'CUSTOMER_SERVICE', label: 'Visit updated', color: 'primary' },
  SERVICE_APPOINTMENT_RESCHEDULED: { module: 'CUSTOMER_SERVICE', label: 'Visit rescheduled', color: 'warning' },
  SERVICE_APPOINTMENT_MOVED: { module: 'CUSTOMER_SERVICE', label: 'Visit old date released', color: 'warning' },
  SERVICE_APPOINTMENT_COMPLETED: { module: 'CUSTOMER_SERVICE', label: 'Visit completed', color: 'success' },
  SERVICE_APPOINTMENT_CANCELLED: { module: 'CUSTOMER_SERVICE', label: 'Visit cancelled', color: 'error' },
  SERVICE_EMAIL_LINKED_BY_CONVERSATION: { module: 'CUSTOMER_SERVICE', label: 'Email linked to its request', color: 'info' },
  SERVICE_EMAIL_EXISTING_REQUEST_CONFIRMED: { module: 'CUSTOMER_SERVICE', label: 'Email confirmed as an existing request', color: 'primary' },
  SERVICE_EMAIL_NOT_A_REQUEST: { module: 'CUSTOMER_SERVICE', label: 'Email marked as not a request', color: 'warning' },
  SERVICE_EMAIL_IMPORT_RETRY_REQUESTED: { module: 'CUSTOMER_SERVICE', label: 'Email import retried', color: 'warning' },
  SERVICE_EMAIL_IMPORT_RECOVERED: { module: 'CUSTOMER_SERVICE', label: 'Email import recovered', color: 'success' },
  SERVICE_EMAIL_IMPORT_RECOVERY_COMPLETED: { module: 'CUSTOMER_SERVICE', label: 'Email import recovery completed', color: 'success' },
  SERVICE_EMAIL_GRAPH_SOURCE_RECOVERY: { module: 'CUSTOMER_SERVICE', label: 'Email downloaded again from Outlook', color: 'warning' },
  SERVICE_EMAIL_AUTOMATION_CONFIGURED: { module: 'CUSTOMER_SERVICE', label: 'Outlook reading configured', color: 'warning' },
  EMAIL_SYNC_CURSOR_RESET: { module: 'CUSTOMER_SERVICE', label: 'Outlook reading restarted', color: 'warning' },
}

// Only modules that record something: one without records is a filter that is always empty.
export const auditModuleDetails = {
  USERS: { label: 'Users & Roles' },
  BUILDERS: { label: 'Builders' },
  BUILDER_CONTACTS: { label: 'Builder Contacts' },
  PEOPLE: { label: 'Company Contacts' },
  BUILDER_SETUP: { label: 'Builder Setup' },
  JOBS: { label: 'Jobs' },
  PLANS: { label: 'Plans & Options' },
  PRICING: { label: 'Plan Pricing' },
  PACKAGES: { label: 'Draw & Invoice' },
  QUICKBOOKS: { label: 'QuickBooks' },
  CUSTOMER_SERVICE: { label: 'Customer Service' },
}

// The actions of one module, so the filter never offers a pair that cannot match.
export function getAuditActionOptions(module) {
  return Object.entries(auditActionDetails)
    .filter(([, details]) => module === 'all' || details.module === module)
    .map(([value, details]) => ({ value, label: details.label }))
}

// The actions that list their changes record by record instead of field by field.
export function hasChangeList(event) {
  return ['BUILDER_SETUP', 'PLANS', 'PRICING', 'PACKAGES', 'QUICKBOOKS'].includes(event.module) && event.action !== 'PLANS_REORDERED'
}

// Amounts come as numbers; codes, names and NA as text.
export function formatChangeValue(value) {
  if (value === null || value === undefined || value === '') return 'None'
  return typeof value === 'number' ? formatMoney(value) : String(value)
}

function titleFromCode(value) {
  return value
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/^./, (character) => character.toUpperCase())
}

export function getAuditActionDetails(action) {
  return auditActionDetails[action] ?? {
    label: titleFromCode(action),
    color: 'primary',
  }
}

export function getAuditModuleLabel(module) {
  return auditModuleDetails[module]?.label ?? titleFromCode(module)
}
