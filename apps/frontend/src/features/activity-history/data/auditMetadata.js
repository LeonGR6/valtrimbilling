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
  CHANGE_ORDER_CREATED: { label: 'Extra / CO created', color: 'info', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_UPDATED: { label: 'Extra / CO updated', color: 'primary', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_SENT_FOR_APPROVAL: { label: 'Extra / CO sent for approval', color: 'info', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_APPROVED: { label: 'Extra / CO approved', color: 'success', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_BACK_TO_DRAFT: { label: 'Extra / CO back to Draft', color: 'warning', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_CANCELLED: { label: 'Extra / CO cancelled', color: 'error', module: 'CHANGE_ORDERS' },
  CHANGE_ORDER_DELETED: { label: 'Extra / CO deleted', color: 'error', module: 'CHANGE_ORDERS' },
  AR_CHECK_APPLIED: { label: 'Check applied', color: 'success', module: 'AR' },
  AR_CHECK_REOPENED: { label: 'Check opened again', color: 'warning', module: 'AR' },
  AR_CHECK_VOIDED: { label: 'Check voided', color: 'error', module: 'AR' },
  AR_DIFFERENCE_REMOVED: { label: 'Difference removed', color: 'warning', module: 'AR' },
  AR_DIFFERENCE_RESTORED: { label: 'Difference put back', color: 'info', module: 'AR' },
  AR_CHANGE_ORDER_SET: { label: 'Extra / CO counted in AR', color: 'primary', module: 'AR' },
  JOB_CREATED: { label: 'Job created', color: 'info', module: 'JOBS' },
  JOB_UPDATED: { label: 'Job updated', color: 'primary', module: 'JOBS' },
  JOB_REACTIVATED: { label: 'Job reactivated', color: 'success', module: 'JOBS' },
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
  BUILDER_CONTACT_CREATED: { label: 'Builder contact created', color: 'info', module: 'BUILDER_CONTACTS' },
  BUILDER_CONTACT_UPDATED: { label: 'Builder contact updated', color: 'primary', module: 'BUILDER_CONTACTS' },
  BUILDER_CONTACT_DEACTIVATED: { label: 'Builder contact deactivated', color: 'error', module: 'BUILDER_CONTACTS' },
  BUILDER_CONTACT_REACTIVATED: { label: 'Builder contact reactivated', color: 'success', module: 'BUILDER_CONTACTS' },
  SUPERVISOR_CREATED: { label: 'Supervisor created', color: 'info', module: 'PEOPLE' },
  SUPERVISOR_UPDATED: { label: 'Supervisor updated', color: 'primary', module: 'PEOPLE' },
  SUPERVISOR_DEACTIVATED: { label: 'Supervisor deactivated', color: 'error', module: 'PEOPLE' },
  SUPERVISOR_REACTIVATED: { label: 'Supervisor reactivated', color: 'success', module: 'PEOPLE' },
}

// In the order of the Module filter.
export const auditModuleDetails = {
  BILLING: { label: 'Packages & Invoices' },
  CHANGE_ORDERS: { label: 'Extra / Change Orders' },
  AR: { label: 'AR' },
  JOBS: { label: 'Jobs & Lots' },
  PRICING: { label: 'Plans, Options & Prices' },
  CALENDAR: { label: 'Calendar' },
  CUSTOMER_SERVICE: { label: 'Customer Service' },
  BUILDERS: { label: 'Builders' },
  BUILDER_CONTACTS: { label: 'Builder Contacts' },
  PEOPLE: { label: 'Crews & Foremen' },
  USERS: { label: 'Users & Roles' },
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
