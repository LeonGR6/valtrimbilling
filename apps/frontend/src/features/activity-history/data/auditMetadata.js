// `module` says in which module each action happens, so the Action filter only offers the ones that fit.
export const auditActionDetails = {
  PACKAGE_CREATED: { label: 'Package created', color: 'info', module: 'BILLING' },
  PACKAGE_EDITED: { label: 'Package edited', color: 'primary', module: 'BILLING' },
  PACKAGE_SENT: { label: 'Package sent', color: 'info', module: 'BILLING' },
  PACKAGE_STATUS_CHANGED: { label: 'Package status changed', color: 'primary', module: 'BILLING' },
  PACKAGE_PAID: { label: 'Package paid / closed', color: 'success', module: 'BILLING' },
  PACKAGE_BACK_TO_DRAFT: { label: 'Package back to Draft', color: 'warning', module: 'BILLING' },
  PACKAGE_DELETED: { label: 'Package deleted', color: 'error', module: 'BILLING' },
  INVOICE_CREATED: { label: 'Invoice created', color: 'success', module: 'BILLING' },
  INVOICE_UPDATED: { label: 'Invoice updated', color: 'primary', module: 'BILLING' },
  INVOICE_DIFFERENCE_CHANGED: { label: 'Invoice difference changed', color: 'warning', module: 'BILLING' },
  INVOICE_PARTIALLY_PAID: { label: 'Invoice partially paid', color: 'info', module: 'BILLING' },
  INVOICE_VOIDED: { label: 'Invoice voided', color: 'error', module: 'BILLING' },
  INVOICE_CLEARED: { label: 'Invoice taken off its Package', color: 'warning', module: 'BILLING' },
  PACKAGE_DOCUMENT_SAVED: { label: 'Package document saved', color: 'info', module: 'BILLING' },
  PACKAGE_DOCUMENT_REMOVED: { label: 'Package document removed', color: 'warning', module: 'BILLING' },
  QUICKBOOKS_CONNECTED: { label: 'QuickBooks connected', color: 'success', module: 'QUICKBOOKS' },
  QUICKBOOKS_MODE_CHANGED: { label: 'QuickBooks mode changed', color: 'warning', module: 'QUICKBOOKS' },
  QUICKBOOKS_CUSTOMER_LINKED: { label: 'Builder linked to a QuickBooks Customer', color: 'info', module: 'QUICKBOOKS' },
  QUICKBOOKS_CUSTOMER_UNLINKED: { label: 'Builder unlinked from its QuickBooks Customer', color: 'warning', module: 'QUICKBOOKS' },
  CHANGE_ORDER_CREATED: { label: 'Extra / CO created', color: 'info', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_UPDATED: { label: 'Extra / CO updated', color: 'primary', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_SENT_FOR_APPROVAL: { label: 'Extra / CO sent for approval', color: 'info', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_APPROVED: { label: 'Extra / CO approved', color: 'success', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_BACK_TO_DRAFT: { label: 'Extra / CO back to Draft', color: 'warning', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_CANCELLED: { label: 'Extra / CO cancelled', color: 'error', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_DELETED: { label: 'Extra / CO deleted', color: 'error', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_EMAILED: { label: 'Extra / CO emailed', color: 'success', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_PO_UPLOADED: { label: 'Extra / CO Purchase Order uploaded', color: 'info', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_PO_ASSIGNED: { label: 'Extra / CO Purchase Order assigned to a Job', color: 'primary', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_PO_DELETED: { label: 'Extra / CO Purchase Order deleted', color: 'error', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_INVOICE_LIST_EMAILED: { label: 'List of Extras / COs to invoice emailed', color: 'success', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_INVOICE_LIST_CONFIGURED: { label: 'Weekly email of Extras / COs changed', color: 'warning', module: 'CHANGE_ORDERS' },
  JOB_CREATED: { label: 'Job created', color: 'info', module: 'JOBS' },
  JOB_UPDATED: { label: 'Job updated', color: 'primary', module: 'JOBS' },
  JOB_DOCUMENT_ADDED: { label: 'Job document added', color: 'info', module: 'JOBS' },
  JOB_DOCUMENT_REMOVED: { label: 'Job document removed', color: 'warning', module: 'JOBS' },
  JOB_REACTIVATED: { label: 'Job reactivated', color: 'success', module: 'JOBS' },
  JOB_COMMUNITY_ALIAS_ADDED: { label: 'Job community name added', color: 'info', module: 'JOBS' },
  JOB_COMMUNITY_ALIAS_REMOVED: { label: 'Job community name removed', color: 'warning', module: 'JOBS' },
  JOB_DELETED: { label: 'Job deleted', color: 'error', module: 'JOBS' },
  PHASE_CREATED: { label: 'Phase created', color: 'info', module: 'JOBS' },
  PHASE_UPDATED: { label: 'Phase / Lots updated', color: 'primary', module: 'JOBS' },
  PHASE_DELETED: { label: 'Phase deleted', color: 'error', module: 'JOBS' },
  PRICES_CHANGED: { label: 'Prices changed', color: 'warning', module: 'PRICING' },
  PRICES_APPLIED: { label: 'Prices applied to Lots', color: 'warning', module: 'PRICING' },
  PLANS_OPTIONS_CHANGED: { label: 'Plans / Options changed', color: 'primary', module: 'PRICING' },
  CALENDAR_EVENT_CREATED: { label: 'Calendar event created', color: 'info', module: 'CALENDAR' },
  CALENDAR_EVENT_UPDATED: { label: 'Calendar event updated', color: 'primary', module: 'CALENDAR' },
  CALENDAR_DATE_CHANGED: { label: 'Calendar date changed', color: 'warning', module: 'CALENDAR' },
  CALENDAR_EVENT_DELETED: { label: 'Calendar event deleted', color: 'error', module: 'CALENDAR' },
  CALENDAR_FOLLOW_UP_ANSWERED: { label: 'Superintendent answer recorded', color: 'info', module: 'CALENDAR' },
  SERVICE_REQUEST_CREATED: { label: 'Request created', color: 'info', module: 'CUSTOMER_SERVICE' },
  SERVICE_REQUEST_UPDATED: { label: 'Request updated', color: 'primary', module: 'CUSTOMER_SERVICE' },
  SERVICE_REQUEST_INTAKE_UPDATED: { label: 'Request details updated', color: 'primary', module: 'CUSTOMER_SERVICE' },
  SERVICE_REQUEST_READY_TO_PROPOSE: { label: 'Request ready to propose', color: 'success', module: 'CUSTOMER_SERVICE' },
  SERVICE_REQUEST_NOT_DUPLICATE: { label: 'Request marked as not a duplicate', color: 'primary', module: 'CUSTOMER_SERVICE' },
  SERVICE_REQUEST_COMPLETED: { label: 'Request completed', color: 'success', module: 'CUSTOMER_SERVICE' },
  SERVICE_REQUEST_CLOSED: { label: 'Request closed', color: 'error', module: 'CUSTOMER_SERVICE' },
  SERVICE_REQUEST_REOPENED: { label: 'Request reopened', color: 'warning', module: 'CUSTOMER_SERVICE' },
  SERVICE_PROPOSAL_SENT: { label: 'Proposal sent', color: 'info', module: 'CUSTOMER_SERVICE' },
  SERVICE_PROPOSAL_UPDATED: { label: 'Proposal updated', color: 'primary', module: 'CUSTOMER_SERVICE' },
  SERVICE_PROPOSAL_REMINDER_SENT: { label: 'Proposal reminder sent', color: 'info', module: 'CUSTOMER_SERVICE' },
  SERVICE_PROPOSAL_BUILDER_CONTACTED: { label: 'Builder contacted about a proposal', color: 'info', module: 'CUSTOMER_SERVICE' },
  SERVICE_PROPOSAL_ACCEPTED: { label: 'Proposal accepted', color: 'success', module: 'CUSTOMER_SERVICE' },
  SERVICE_PROPOSAL_COUNTER_PROPOSED: { label: 'Customer asked for another date', color: 'warning', module: 'CUSTOMER_SERVICE' },
  SERVICE_PROPOSAL_REJECTED: { label: 'Proposal rejected', color: 'error', module: 'CUSTOMER_SERVICE' },
  SERVICE_PROPOSAL_CANCELLED: { label: 'Proposal cancelled', color: 'error', module: 'CUSTOMER_SERVICE' },
  SERVICE_APPOINTMENT_REGISTERED: { label: 'Visit scheduled', color: 'success', module: 'CUSTOMER_SERVICE' },
  SERVICE_APPOINTMENT_UPDATED: { label: 'Visit updated', color: 'primary', module: 'CUSTOMER_SERVICE' },
  SERVICE_APPOINTMENT_RESCHEDULED: { label: 'Visit rescheduled', color: 'warning', module: 'CUSTOMER_SERVICE' },
  SERVICE_APPOINTMENT_MOVED: { label: 'Visit old date released', color: 'warning', module: 'CUSTOMER_SERVICE' },
  SERVICE_APPOINTMENT_COMPLETED: { label: 'Visit completed', color: 'success', module: 'CUSTOMER_SERVICE' },
  SERVICE_APPOINTMENT_CANCELLED: { label: 'Visit cancelled', color: 'error', module: 'CUSTOMER_SERVICE' },
  SERVICE_EMAIL_RESENT: { label: 'Email sent again', color: 'info', module: 'CUSTOMER_SERVICE' },
  SERVICE_EMAIL_LINKED_BY_CONVERSATION: { label: 'Email linked to its request', color: 'info', module: 'CUSTOMER_SERVICE' },
  SERVICE_EMAIL_EXISTING_REQUEST_CONFIRMED: { label: 'Email confirmed as an existing request', color: 'primary', module: 'CUSTOMER_SERVICE' },
  SERVICE_EMAIL_NOT_A_REQUEST: { label: 'Email marked as not a request', color: 'warning', module: 'CUSTOMER_SERVICE' },
  SERVICE_EMAIL_IMPORT_RETRY_REQUESTED: { label: 'Email import retried', color: 'warning', module: 'CUSTOMER_SERVICE' },
  SERVICE_EMAIL_IMPORT_RECOVERED: { label: 'Email import recovered', color: 'success', module: 'CUSTOMER_SERVICE' },
  SERVICE_EMAIL_IMPORT_RECOVERY_COMPLETED: { label: 'Email import recovery completed', color: 'success', module: 'CUSTOMER_SERVICE' },
  SERVICE_EMAIL_GRAPH_SOURCE_RECOVERY: { label: 'Email downloaded again from Outlook', color: 'warning', module: 'CUSTOMER_SERVICE' },
  SERVICE_EMAIL_AUTOMATION_CONFIGURED: { label: 'Outlook reading configured', color: 'warning', module: 'CUSTOMER_SERVICE' },
  EMAIL_SYNC_CURSOR_RESET: { label: 'Outlook reading restarted', color: 'warning', module: 'CUSTOMER_SERVICE' },
  USER_INVITED: { label: 'User invited', color: 'info', module: 'USERS' },
  INVITATION_RESENT: { label: 'Invitation resent', color: 'info', module: 'USERS' },
  USER_UPDATED: { label: 'User updated', color: 'primary', module: 'USERS' },
  ROLE_CHANGED: { label: 'Role changed', color: 'warning', module: 'USERS' },
  PROJECT_ACCESS_CHANGED: { label: 'Project access changed', color: 'warning', module: 'USERS' },
  CUSTOMER_SERVICE_ACCESS_CHANGED: { label: 'Customer Service access changed', color: 'warning', module: 'USERS' },
  USER_DEACTIVATED: { label: 'User deactivated', color: 'error', module: 'USERS' },
  USER_REACTIVATED: { label: 'User reactivated', color: 'success', module: 'USERS' },
  ACTION_REJECTED: { label: 'Action rejected', color: 'error', module: 'USERS' },
  BUILDER_CREATED: { label: 'Builder created', color: 'info', module: 'BUILDERS' },
  BUILDER_UPDATED: { label: 'Builder updated', color: 'primary', module: 'BUILDERS' },
  BUILDER_DEACTIVATED: { label: 'Builder deactivated', color: 'error', module: 'BUILDERS' },
  BUILDER_REACTIVATED: { label: 'Builder reactivated', color: 'success', module: 'BUILDERS' },
  BUILDER_ALIAS_ADDED: { label: 'Builder other name added', color: 'info', module: 'BUILDERS' },
  BUILDER_ALIAS_REMOVED: { label: 'Builder other name removed', color: 'warning', module: 'BUILDERS' },
  BUILDER_SETUP_CREATED: { label: 'Builder Setup created', color: 'info', module: 'BUILDER_SETUP' },
  BUILDER_SETUP_CHANGED: { label: 'Builder Setup changed', color: 'warning', module: 'BUILDER_SETUP' },
  BUILDER_SETUP_DEACTIVATED: { label: 'Builder Setup deactivated', color: 'error', module: 'BUILDER_SETUP' },
  BUILDER_SETUP_REACTIVATED: { label: 'Builder Setup set up again', color: 'success', module: 'BUILDER_SETUP' },
  BUILDER_CONTACT_CREATED: { label: 'Builder contact created', color: 'info', module: 'BUILDER_CONTACTS' },
  BUILDER_CONTACT_UPDATED: { label: 'Builder contact updated', color: 'primary', module: 'BUILDER_CONTACTS' },
  BUILDER_CONTACT_DEACTIVATED: { label: 'Builder contact deactivated', color: 'error', module: 'BUILDER_CONTACTS' },
  BUILDER_CONTACT_REACTIVATED: { label: 'Builder contact reactivated', color: 'success', module: 'BUILDER_CONTACTS' },
  PURCHASING_CORRECTION_APPROVED: { label: 'PO Check correction approved', color: 'info', module: 'PURCHASING' },
  PURCHASING_CORRECTION_REMOVED: { label: 'PO Check correction removed', color: 'warning', module: 'PURCHASING' },
  PURCHASING_SETTINGS_CHANGED: { label: 'PO Check settings changed', color: 'warning', module: 'PURCHASING' },
  PURCHASING_REPORT_EMAILED: { label: 'PO Check report emailed', color: 'success', module: 'PURCHASING' },
  HYPHEN_MESSAGE_REVIEWED: { label: 'Hyphen message reviewed', color: 'success', module: 'HYPHEN' },
  HYPHEN_MESSAGE_REVIEW_CHANGED: { label: 'Hyphen message review changed', color: 'warning', module: 'HYPHEN' },
  HYPHEN_COMMUNITY_LINKED: { label: 'Hyphen community linked to a Job', color: 'primary', module: 'HYPHEN' },
  HYPHEN_ACCOUNT_LINKED: { label: 'Hyphen account linked to a Builder', color: 'primary', module: 'HYPHEN' },
  HYPHEN_MARKED_AS_SEEN: { label: 'Hyphen changes marked as seen', color: 'info', module: 'HYPHEN' },
  HYPHEN_ORDER_DISMISSED: { label: 'Hyphen order set aside', color: 'warning', module: 'HYPHEN' },
  HYPHEN_ORDER_RESTORED: { label: 'Hyphen order put back', color: 'info', module: 'HYPHEN' },
  KB_ORDERS_REVIEWED: { label: 'KB orders reviewed', color: 'success', module: 'KB_ORDERS' },
  KB_LOT_CHECKED: { label: 'KB Lot checked', color: 'success', module: 'KB_ORDERS' },
  KB_LOT_UNCHECKED: { label: 'KB Lot no longer checked', color: 'warning', module: 'KB_ORDERS' },
  KB_RULE_ADDED: { label: 'KB rule added', color: 'info', module: 'KB_ORDERS' },
  KB_RULE_STOPPED: { label: 'KB rule stopped', color: 'warning', module: 'KB_ORDERS' },
  KB_COMMUNITY_LINKED: { label: 'KB community linked to a Job', color: 'primary', module: 'KB_ORDERS' },
  KB_LAYOUT_APPROVED: { label: 'KB list format approved', color: 'primary', module: 'KB_ORDERS' },
  KB_SETTINGS_CHANGED: { label: 'KB settings changed', color: 'warning', module: 'KB_ORDERS' },
  KB_NOTICE_EMAILED: { label: 'KB email sent', color: 'info', module: 'KB_ORDERS' },
  USER_SIGNED_IN: { label: 'User signed in', color: 'info', module: 'SIGN_INS' },
  CONTACT_CREATED: { label: 'Company Contact created', color: 'info', module: 'PEOPLE' },
  CONTACT_UPDATED: { label: 'Company Contact updated', color: 'primary', module: 'PEOPLE' },
  CONTACT_DEACTIVATED: { label: 'Company Contact deactivated', color: 'error', module: 'PEOPLE' },
  CONTACT_REACTIVATED: { label: 'Company Contact reactivated', color: 'success', module: 'PEOPLE' },
  // Recorded until Dec 2026; since then a Supervisor is one more Company Contact.
  SUPERVISOR_CREATED: { label: 'Supervisor created', color: 'info', module: 'PEOPLE' },
  SUPERVISOR_UPDATED: { label: 'Supervisor updated', color: 'primary', module: 'PEOPLE' },
  SUPERVISOR_DEACTIVATED: { label: 'Supervisor deactivated', color: 'error', module: 'PEOPLE' },
  SUPERVISOR_REACTIVATED: { label: 'Supervisor reactivated', color: 'success', module: 'PEOPLE' },
}

// In the order of the Module filter.
export const auditModuleDetails = {
  BILLING: { label: 'Packages & Invoices' },
  QUICKBOOKS: { label: 'QuickBooks' },
  CHANGE_ORDERS: { label: 'Extra / Change Orders' },
  JOBS: { label: 'Jobs & Lots' },
  PRICING: { label: 'Plans, Options & Prices' },
  CALENDAR: { label: 'Calendar' },
  PURCHASING: { label: 'Purchasing (PO Check)' },
  HYPHEN: { label: 'Hyphen Orders' },
  KB_ORDERS: { label: 'KB Orders' },
  CUSTOMER_SERVICE: { label: 'Customer Service' },
  BUILDERS: { label: 'Builders' },
  BUILDER_SETUP: { label: 'Builder Setup' },
  BUILDER_CONTACTS: { label: 'Builder Contacts' },
  PEOPLE: { label: 'Company Contacts' },
  USERS: { label: 'Users & Roles' },
  SIGN_INS: { label: 'Sign-ins' },
}

// The actions the filter offers for a module ("all" for every one), grouped by module.
export function auditActionGroups(module = 'all') {
  return Object.entries(auditModuleDetails)
    .filter(([value]) => module === 'all' || value === module)
    .map(([value, details]) => ({
      module: value,
      label: details.label,
      actions: Object.entries(auditActionDetails)
        .filter(([, action]) => action.module === value)
        .map(([action, { label }]) => ({ value: action, label })),
    }))
    .filter((group) => group.actions.length > 0)
}

export function auditActionFitsModule(action, module) {
  return action === 'all' || module === 'all' || auditActionDetails[action]?.module === module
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
