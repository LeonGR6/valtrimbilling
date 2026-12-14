import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  Stack,
  Typography,
} from '@mui/material'
import AttachFileRoundedIcon from '@mui/icons-material/AttachFileRounded'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import EditOutlinedIcon from '@mui/icons-material/EditOutlined'
import FactCheckRoundedIcon from '@mui/icons-material/FactCheckRounded'
import PictureAsPdfRoundedIcon from '@mui/icons-material/PictureAsPdfRounded'
import { customerServiceTimeZone } from '../utils/dates.js'
import { failedEmailText } from '../utils/automationHealth.js'
import { failedEmailsHeading, readyToProposeNotice } from '../utils/requestFormStatus.js'
import { isRequestOverdue } from '../utils/requestInbox.js'
import { reviewResetNotice } from '../utils/requestReviewReset.js'
import Pill from './Pill.jsx'
import RequestEmailsButton from './RequestEmailsButton.jsx'
import RequestPhotos from './RequestPhotos.jsx'
import ResendReminderButton from './ResendReminderButton.jsx'
import { ReviewCheck, SectionHeading } from './RequestFormFields.jsx'

// The frame of the request window: its title, the notices above the form, Review request, the
// buttons and the confirmations (M9 block 6, 8 Dec 2026). Moved as they were; the window decides
// what each one shows.

export function RequestFormTitle({
  formMode, workflow, isCompleted, hasSourcePdf, sourcePanelHidden, onToggleSourcePanel, onClose, closeDisabled,
}) {
  return (
    <DialogTitle sx={{ pb: 1.5 }}>
      <Stack direction="row" spacing={2} sx={{ justifyContent: 'space-between' }}>
        <Box>
          <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <Typography id="request-form-title" variant="h6" sx={{ fontWeight: 800 }}>
              {formMode.title}
            </Typography>
            {/* The stage, in the same tinted label as the lists; a completed request in green
                with a check (decided 25 Nov 2026). */}
            {formMode.showsStage && (
              <Pill
                label={workflow.label}
                color={isCompleted ? 'success' : workflow.color}
                icon={isCompleted ? <CheckCircleRoundedIcon /> : null}
              />
            )}
          </Stack>
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
            {formMode.subtitle}
          </Typography>
        </Box>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', flexShrink: 0 }}>
        {hasSourcePdf && (
          <Button size="small" variant="outlined" startIcon={<PictureAsPdfRoundedIcon />}
            onClick={onToggleSourcePanel}>
            {sourcePanelHidden ? 'Show source PDF' : 'Hide source PDF'}
          </Button>
        )}
        <IconButton
          aria-label={formMode.closeLabel}
          onClick={onClose}
          disabled={closeDisabled}
          edge="end"
        >
          <CloseRoundedIcon />
        </IconButton>
        </Stack>
      </Stack>
    </DialogTitle>
  )
}

// Above the form and outside it: the recovery of an email import and the save error.
export function RequestSaveNotices({
  emailImport, isRecoveryUpload, recoveryRequest, saveError, saveErrorRef, savedSubmission,
}) {
  return (
    <>
    {emailImport && (
      <Alert severity="info" variant="outlined" sx={{ mb: 2 }}>
        {isRecoveryUpload
          ? 'This request already exists. Its saved fields are locked; choose the same recovery PDF to complete its upload. No second request will be created.'
          : 'Recovery of the same email import. Upload a valid PDF to extract its data or complete the form manually. A homeowner name and one described item are required; missing information can be completed in Needs review.'}
        {' '}The original email, rejected files and analysis are not replaced. Saving does not approve the request.
        {isRecoveryUpload && recoveryRequest?.sourceDocument?.recoveryPdf?.originalFilename
          && ` Pending PDF: ${recoveryRequest.sourceDocument.recoveryPdf.originalFilename}.`}
      </Alert>
    )}
    {saveError && (
      <Alert ref={saveErrorRef} tabIndex={-1} severity="error" variant="outlined" sx={{ mb: 2 }}>
        {saveError}
        {savedSubmission && ' The saved fields are locked while you retry. You may close this dialog; the request remains saved.'}
        {savedSubmission?.values.sourceDocument?.sourceType === 'PDF'
          && ' The original PDF can also be retried from its source viewer during this session.'}
      </Alert>
    )}
    </>
  )
}

// The notices at the top of the form: what saving needs, the stage, failed emails, duplicates,
// the fields to review and the planning lock.
export function RequestFormNotices({
  isReadOnlyMode, isEditMode, canSaveIncomplete, canSavePartialImport, workflowStage, hasSource, request,
  failedEmails, duplicateNotice, onViewSource, showValidationSummary, validationErrorSummary,
  onFocusValidationError, planningLocked, isCompleted,
}) {
  const ready = isReadOnlyMode && workflowStage === 'READY_TO_PROPOSE' ? readyToProposeNotice(request) : null
  return (
    <>
    {!isReadOnlyMode && canSaveIncomplete && (
      <Alert severity="info" variant="outlined">
        {canSavePartialImport ? 'Imported request: save requires the homeowner name and at least one described work item. Missing date, Job or contact details can be completed during review. Supplied values must still be valid.' : <>Save requires Reported on, Builder, Project / Job, coordinates, customer name,
        email or phone, and at least one described work item. Service task, duration and
        crew can still be completed during review.</>}
        {workflowStage === 'READY_TO_PROPOSE' && ` ${reviewResetNotice}`}
      </Alert>
    )}
    {/* Needs contact edits the same way as Ready to propose (finding H-02, 14 Dec 2026). */}
    {!isReadOnlyMode && isEditMode && !planningLocked && workflowStage === 'NEEDS_CONTACT' && (
      <Alert severity="info" variant="outlined">{reviewResetNotice}</Alert>
    )}
    {!isEditMode && !hasSource && (
      <Alert severity="warning" variant="outlined">
        No PDF or email text added. After saving, these cannot be added to this request.
        Later edits must be completed manually.
      </Alert>
    )}
    {ready?.showsReview && (
      <Alert severity="success" variant="outlined">
        Ready to propose. Review completed
        {request.review?.completedBy ? ` by ${request.review.completedBy}` : ''}
        {request.review?.completedAt
          ? ` on ${new Date(request.review.completedAt).toLocaleString('en-US', {
            timeZone: customerServiceTimeZone, timeZoneName: 'short',
          })}` : ''}.
        {ready.neverProposed && ' No appointment has been proposed or scheduled yet.'}
      </Alert>
    )}
    {/* The customer's last answer, as Proposal Workspace shows it (9 Dec 2026). */}
    {ready?.answer && (
      <Alert severity={ready.answer.severity} color={ready.answer.color} variant="outlined">
        <Typography variant="body2" sx={{ fontWeight: 700 }}>{ready.answer.title}</Typography>
        {ready.answer.detail}
        {ready.answer.note && (
          <Typography variant="body2" sx={{ mt: 0.5 }}>Customer note: {ready.answer.note}</Typography>
        )}
      </Alert>
    )}
    {isReadOnlyMode && workflowStage === 'NEEDS_CONTACT' && (
      <Alert severity="warning" variant="outlined">
        Contact the customer before continuing with a new proposal.
        {request.review?.completedAt && ' Request review is already complete.'}
        {request.customerAvailabilityNotes && (
          <Typography variant="body2" sx={{ mt: 0.5 }}>
            {request.customerAvailabilityNotes}
          </Typography>
        )}
      </Alert>
    )}
    {isReadOnlyMode && workflowStage === 'AWAITING_CUSTOMER' && (
      <Alert severity="info" variant="outlined">
        A proposal has been sent. The appointment is not confirmed until the customer accepts it.
      </Alert>
    )}
    {isReadOnlyMode && isRequestOverdue(request) && (
      <Alert severity="warning" variant="outlined">
        The target date has passed. This is an overdue alert, not a change to the request's workflow stage.
        {workflowStage === 'OVERDUE' && ' This older record needs its original workflow stage reviewed.'}
      </Alert>
    )}
    {isReadOnlyMode && failedEmails.length > 0 && (
      <Alert severity="warning" variant="outlined" sx={{ '& .MuiAlert-message': { flex: 1, minWidth: 0 } }}>
        <Typography variant="body2" sx={{ fontWeight: 700 }}>
          {failedEmailsHeading(failedEmails.length)}
        </Typography>
        <Box component="ul" sx={{ my: 0.5, pl: 2.5 }}>
          {failedEmails.map((email) => (
            <Box component="li" key={email.id}>
              <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', justifyContent: 'space-between' }}>
                <Typography variant="body2">{failedEmailText(email)}</Typography>
                {/* Try again (plan v2 step 1.3): here, in the system status panel and in the Emails window. */}
                {email.deliveryId && <ResendReminderButton deliveryId={email.deliveryId} />}
              </Stack>
            </Box>
          ))}
        </Box>
      </Alert>
    )}
    {isReadOnlyMode && duplicateNotice}
    {((isReadOnlyMode && onViewSource) || request?.id != null) && (
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
        {isReadOnlyMode && onViewSource && (
          <Button
            variant="outlined"
            startIcon={<AttachFileRoundedIcon />}
            onClick={() => onViewSource(request)}
            sx={{ maxWidth: '100%' }}
          >
            View source & extraction
          </Button>
        )}
        {/* Every email of the request and Resend (10 Dec 2026), here at the top instead of a list at its end. */}
        <RequestEmailsButton request={request} size="medium" />
      </Stack>
    )}
    {isEditMode && request?.id != null && <RequestPhotos requestId={request.id} />}
    {!isReadOnlyMode && showValidationSummary && validationErrorSummary.length > 0 && (
      <Alert severity="error" variant="outlined">
        <Typography variant="body2" sx={{ fontWeight: 800 }}>
          Review {validationErrorSummary.length}{' '}
          {validationErrorSummary.length === 1 ? 'field' : 'fields'} before saving the request.
        </Typography>
        <Box component="ul" sx={{ my: 0.5, pl: 2.5 }}>
          {validationErrorSummary.map((validationError) => (
            <Box component="li" key={validationError.key}>
              <Button
                type="button"
                color="error"
                size="small"
                onClick={() => onFocusValidationError(validationError)}
                sx={{
                  minWidth: 0,
                  p: 0,
                  justifyContent: 'flex-start',
                  textAlign: 'left',
                  textTransform: 'none',
                }}
              >
                {validationError.label}: {validationError.message}
              </Button>
            </Box>
          ))}
        </Box>
        <Typography variant="caption">
          Select any message to go directly to that field.
        </Typography>
      </Alert>
    )}
    {planningLocked && (
      <Alert severity="info" variant="outlined">
        This request already has a proposal or confirmed appointment. Its property,
        customer, work items, duration, crew and source are locked to preserve the planning.
        {!isReadOnlyMode && (isCompleted
          ? ' Only Internal notes can be edited.'
          : ' Only Priority and Internal notes can be edited.')}
        {' '}Operational changes require a replan workflow, which is not implemented yet.
      </Alert>
    )}
    </>
  )
}

export function RequestReviewPanel({
  requestReview, valtrimItemsConfirmed, onValtrimItemsConfirmedChange, saving, approving, canApprove, onApprove,
}) {
  return (
    <Box
      sx={{
        border: 1,
        borderColor: requestReview.isComplete ? 'success.main' : 'warning.main',
        borderRadius: 2,
        bgcolor: 'background.paper',
        p: { xs: 2, sm: 2.5 },
      }}
    >
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1.5}
        sx={{ justifyContent: 'space-between', alignItems: { sm: 'flex-start' } }}
      >
        <SectionHeading
          title="Review request"
          description="Validate the request before it moves to proposal planning."
        />
        <Chip
          size="small"
          color={requestReview.isComplete ? 'success' : 'warning'}
          label={`${requestReview.completedCount} of ${requestReview.checks.length} checks complete`}
          sx={{ flexShrink: 0 }}
        />
      </Stack>

      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' },
          gap: 2,
          mt: 2,
        }}
      >
        {requestReview.checks.map((check) => (
          <ReviewCheck key={check.id} check={check} />
        ))}
      </Box>

      {requestReview.warnings.length > 0 ? (
        <Alert severity="warning" variant="outlined" sx={{ mt: 2 }}>
          <Typography variant="body2" sx={{ fontWeight: 800 }}>
            AI extraction review
          </Typography>
          <Typography variant="body2">
            Review these notes against the source. They do not automatically block approval.
          </Typography>
          <Box component="ul" sx={{ my: 0.5, pl: 2.5 }}>
            {requestReview.warnings.map((warning) => (
              <Typography component="li" variant="body2" key={warning}>
                {warning}
              </Typography>
            ))}
          </Box>
        </Alert>
      ) : (
        <Alert severity="success" variant="outlined" sx={{ mt: 2 }}>
          No AI extraction warnings are recorded for this request.
        </Alert>
      )}

      <FormControlLabel
        sx={{ mt: 1.5, alignItems: 'flex-start' }}
        control={(
          <Checkbox
            checked={valtrimItemsConfirmed}
            onChange={(event) => onValtrimItemsConfirmedChange(event.target.checked)}
          />
        )}
        label={(
          <Box sx={{ pt: 0.75 }}>
            <Typography variant="body2" sx={{ fontWeight: 800 }}>
              I confirmed that the requested work items belong to Valtrim.
            </Typography>
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              Items assigned to another vendor must not be included in this request.
            </Typography>
          </Box>
        )}
      />

      {!requestReview.isComplete && (
        <Alert severity="info" variant="outlined" sx={{ mt: 1.5 }}>
          Select Edit request to complete the pending information, then save and review again.
        </Alert>
      )}

      <Button
        type="button"
        variant="contained"
        color="success"
        startIcon={<FactCheckRoundedIcon />}
        disabled={saving || !requestReview.isComplete || !valtrimItemsConfirmed || !canApprove}
        onClick={onApprove}
        sx={{ mt: 2 }}
      >
        {approving ? 'Approving…' : 'Mark ready to propose'}
      </Button>
      {!valtrimItemsConfirmed && requestReview.isComplete && (
        <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 1 }}>
          Confirm the Valtrim work items above to enable approval.
        </Typography>
      )}
    </Box>
  )
}

export function RequestFormActions({
  isReadOnlyMode, status, formMode, request, onCloseRequest, onEdit, onOpenProposal, busy, onDismiss,
  savedSubmission, saving,
}) {
  return (
    <DialogActions sx={{ px: 3, py: 2 }}>
      {!isReadOnlyMode && <Typography
        variant="caption"
        sx={{
          color: status.color,
          mr: 'auto',
        }}
      >
        {status.text}
      </Typography>}
      {formMode.buttons.closeRequest && onCloseRequest && (
        <Button color="error" onClick={() => onCloseRequest(request)} disabled={busy}>
          Close request
        </Button>
      )}
      {formMode.buttons.edit && onEdit && (
        <Button variant="outlined" startIcon={<EditOutlinedIcon />} onClick={() => onEdit(request)}
          disabled={busy}>
          {formMode.buttons.edit}
        </Button>
      )}
      {formMode.buttons.openProposal && onOpenProposal && (
        <Button variant="contained" onClick={() => onOpenProposal(request)} disabled={busy}>
          Open Proposal Workspace
        </Button>
      )}
      <Button
        color="inherit"
        onClick={onDismiss}
        disabled={busy}
        sx={{ ml: isReadOnlyMode ? 'auto' : undefined }}
      >
        {savedSubmission ? 'Close' : formMode.buttons.dismiss}
      </Button>
      {formMode.buttons.save && <Button
        type="submit"
        variant="contained"
        disabled={busy}
      >
        {saving ? 'Saving…' : savedSubmission ? 'Retry saved request' : formMode.buttons.save}
      </Button>}
    </DialogActions>
  )
}

// A short yes/no question over the window: reset to the extracted data, or discard the changes.
export function ConfirmationDialog({
  open, titleId, title, text, cancelLabel, confirmLabel, confirmColor, confirmIcon, onCancel, onConfirm,
}) {
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      maxWidth="xs"
      fullWidth
      aria-labelledby={titleId}
    >
      <DialogTitle id={titleId}>
        {title}
      </DialogTitle>
      <DialogContent dividers>
        <Typography variant="body2">
          {text}
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button
          type="button"
          color="inherit"
          onClick={onCancel}
        >
          {cancelLabel}
        </Button>
        <Button
          type="button"
          color={confirmColor}
          variant="contained"
          startIcon={confirmIcon}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
