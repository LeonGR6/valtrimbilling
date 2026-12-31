import {
  canSavePartialImportedRequest,
  completedRequestEditSchema,
  importedRequestDraftSchema,
  importedRequestStandardEditSchema,
  isRequestPlanningLocked,
  newRequestDraftSchema,
  newRequestPrototypeSchema,
  requestAdministrativeEditSchema,
} from './newRequestPrototype.js'
import { effectiveRequestWorkflowStage, proposalQueueOf } from './requestInbox.js'

// The request window opens in 8 ways (M9 block 1, 7 Dec 2026). Every rule that depends on how
// it was opened lives here, so one test covers each way: its title, what can be edited, what
// a save checks and which buttons show. The window only reads the answer.
export const requestFormModes = Object.freeze({
  NEW: 'NEW', // New request
  RECOVER_EMAIL: 'RECOVER_EMAIL', // Recover email import
  COMPLETE_RECOVERY_PDF: 'COMPLETE_RECOVERY_PDF', // Complete recovery PDF · CS-…, request already saved
  REVIEW: 'REVIEW', // View of a request in Needs review, with Mark ready to propose
  VIEW: 'VIEW', // View request · CS-…, any other stage
  EDIT: 'EDIT', // Edit request · CS-…, Needs review or Ready to propose
  EDIT_PRIORITY_AND_NOTES: 'EDIT_PRIORITY_AND_NOTES', // a proposal or visit exists
  EDIT_INTERNAL_NOTES: 'EDIT_INTERNAL_NOTES', // the request is completed
})

// What a save checks. A view never saves, so its value is not used.
export const requestFormSchemas = Object.freeze({
  INTERNAL_NOTES: completedRequestEditSchema,
  PRIORITY_AND_NOTES: requestAdministrativeEditSchema,
  IMPORTED_DRAFT: importedRequestDraftSchema,
  IMPORTED_COMPLETE: importedRequestStandardEditSchema,
  DRAFT: newRequestDraftSchema,
  COMPLETE: newRequestPrototypeSchema,
})

// canEdit: the view was given Edit (a role or screen without it only reads the request).
export function requestFormMode({ request = null, emailImport = null, recoveryRequest = null, readOnly = false,
  canEdit = false } = {}) {
  const saved = Boolean(request)
  const viewOnly = saved && readOnly
  const stage = saved ? effectiveRequestWorkflowStage(request) : 'NEEDS_REVIEW'
  const completed = stage === 'COMPLETED'
  const planningLocked = isRequestPlanningLocked(request)
  const recoveryUpload = Boolean(emailImport?.requestId)
  const canSaveIncomplete = !saved || ['NEEDS_REVIEW', 'READY_TO_PROPOSE'].includes(stage)
  const canSavePartialImport = Boolean(emailImport) || canSavePartialImportedRequest(request)
  const editLabel = completed ? 'Edit internal notes' : planningLocked ? 'Edit priority & notes' : 'Edit request'
  const dataLocked = viewOnly || planningLocked || recoveryUpload

  const mode = viewOnly ? stage === 'NEEDS_REVIEW' ? requestFormModes.REVIEW : requestFormModes.VIEW
    : saved ? completed ? requestFormModes.EDIT_INTERNAL_NOTES
      : planningLocked ? requestFormModes.EDIT_PRIORITY_AND_NOTES : requestFormModes.EDIT
      : emailImport ? recoveryUpload ? requestFormModes.COMPLETE_RECOVERY_PDF : requestFormModes.RECOVER_EMAIL
        : requestFormModes.NEW

  return {
    mode,
    stage,
    // The stage label beside the title: Customer answered for a Ready to propose request the
    // customer answered, as in Proposal Workspace (9 Dec 2026).
    displayStage: saved ? proposalQueueOf(request) : stage,
    saved,
    viewOnly,
    completed,
    planningLocked,
    recoveryUpload,
    canSaveIncomplete,
    canSavePartialImport,
    title: viewOnly ? `View request · ${request.requestNumber}`
      : saved ? `${editLabel} · ${request.requestNumber}`
        : emailImport ? recoveryUpload ? `Complete recovery PDF · ${recoveryRequest?.requestNumber ?? ''}`
          : 'Recover email import'
          : 'New request',
    subtitle: !saved ? 'Saves the request in Supabase and privately retains its optional source PDF.'
      : !viewOnly ? 'Saves changes to this same request and preserves its folio and original source.'
        : !canEdit ? 'View the saved request. Request information is read-only in this workspace.'
          : !planningLocked ? 'Review the saved request. Select Edit request to complete or correct its information.'
            : completed ? 'View the completed request. Only internal notes can be edited.'
              : 'View the saved request. Only priority and internal notes can be edited.',
    requestSectionDescription: viewOnly ? 'Request identity, ownership and priority.'
      : planningLocked ? completed
        ? 'Only internal notes can be edited. The completed service record stays unchanged.'
        : 'Only priority and internal notes can be edited. Planning stays unchanged.'
        : saved ? 'Edit the operational details without changing the request identity.'
          : 'The request starts in Needs review. The five-business-day period is calculated from Reported on; '
            + 'Created on is recorded when the request is saved.',
    // The stage label beside the title.
    showsStage: viewOnly || planningLocked,
    // The Review request section with Mark ready to propose.
    showsReview: mode === requestFormModes.REVIEW,
    // Upload PDF / Email text: only a request typed by hand chooses its source.
    showsSourceChoice: !saved && !emailImport,
    locks: {
      // Everything the request says: dates, Builder and Job, location, customers, work items, planning.
      requestData: dataLocked,
      priority: viewOnly || completed || recoveryUpload,
      internalNotes: viewOnly,
      // From and Subject of the source email are kept as they arrived.
      sourceEmail: dataLocked || saved || Boolean(emailImport),
    },
    validation: completed ? 'INTERNAL_NOTES'
      : planningLocked ? 'PRIORITY_AND_NOTES'
        : canSavePartialImport ? 'IMPORTED_DRAFT'
          : request?.emailImportId ? 'IMPORTED_COMPLETE'
            : canSaveIncomplete ? 'DRAFT' : 'COMPLETE',
    buttons: {
      save: viewOnly ? null : saved ? 'Save changes' : 'Save for review',
      // Each one also needs the window to be given its action.
      edit: viewOnly ? editLabel : null,
      closeRequest: viewOnly,
      openProposal: viewOnly && stage === 'READY_TO_PROPOSE',
      dismiss: viewOnly ? 'Close' : 'Cancel',
    },
    closeLabel: viewOnly ? 'Close request view' : saved ? 'Close request editor' : 'Close new request',
    discard: saved
      ? { title: 'Discard changes?',
        text: 'This form has unsaved changes. Closing it will restore the request to the version shown before editing.' }
      : { title: 'Discard this request?',
        text: 'This form has unsaved changes. Closing it will discard your field edits, work items, uploaded source, '
          + 'and extracted OCR information.' },
  }
}
