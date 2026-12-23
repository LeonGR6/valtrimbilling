import { useEffect, useMemo, useRef, useState } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import {
  useFieldArray,
  useForm,
  useWatch,
} from 'react-hook-form'
import {
  Box,
  Dialog,
  DialogContent,
  Divider,
  Stack,
  useMediaQuery,
} from '@mui/material'
import RestartAltRoundedIcon from '@mui/icons-material/RestartAltRounded'
import { useBuilders } from '../../builders/context/useBuilders.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { buildCustomerServiceBuilderOptions } from '../data/customerServiceJobCatalog.js'
import {
  buildPrototypeSourceDocument,
  calculateGeneralFixDuration,
  createRequestedWorkItem,
  findDuplicateRequestedWorkItemDescriptions,
  maxRequestedWorkItems,
  parsePrototypeCoordinates,
  summarizeNewRequestFormErrors,
} from '../utils/newRequestPrototype.js'
import {
  hasCustomGeneralFixDuration,
  missingRequestPlanningValues,
} from '../utils/customerServicePlanning.js'
import { createCustomerServiceSubmissionKey } from '../utils/customerServiceIntake.js'
import { extractedSourceProperty } from '../utils/communityAliasOffer.js'
import {
  aliasesToRemember,
  coordinatorField,
  previewDueOn,
  propertyAliasOffers,
  resolveRequestProperty,
  unknownSourceBuilder,
} from '../utils/requestFormProperty.js'
import { readImportedProperty } from '../services/customerServiceImportProperty.js'
import { requestFormMode, requestFormSchemas } from '../utils/requestFormMode.js'
import {
  buildRequestReviewSummary,
  requestWorkflowStages,
} from '../utils/requestInbox.js'
import RequestSourcePdfViewer from './RequestSourcePdfViewer.jsx'
import useRequestSourcePdfs from '../hooks/useRequestSourcePdfs.js'
import useWorkItemSources from '../hooks/useWorkItemSources.js'
import { possiblyRepeatedWorkItems } from '../utils/repeatedWorkItems.js'
import { CustomerSection, PropertySection, RequestDetailsSection } from './RequestFormDataSections.jsx'
import ServiceRequestSection from './ServiceRequestSection.jsx'
import SourceEmailSection from './SourceEmailSection.jsx'
import {
  ConfirmationDialog,
  RequestFormActions,
  RequestFormNotices,
  RequestFormTitle,
  RequestReviewPanel,
  RequestSaveNotices,
} from './RequestFormFrame.jsx'
import { formStatusText } from '../utils/requestFormStatus.js'
import useRequestSourceExtraction from '../hooks/useRequestSourceExtraction.js'
import {
  autoDurationFor,
  expandedIndexAfterRemoval,
  withWorkItemChanged,
  withoutWorkItem,
} from '../utils/requestWorkItems.js'
import {
  describedRequestedWorkItemCount,
  requestFormDefaults,
} from '../utils/requestFormValues.js'
import { reviewResetChanges, reviewResetQuestion } from '../utils/requestReviewReset.js'

export default function NewRequestPrototypeDialog({
  request = null,
  emailImport = null,
  recoveryRequest = null,
  currentUserName,
  onClose,
  onCreate,
  onSave,
  onMarkReady,
  onEdit,
  onViewSource,
  onOpenProposal,
  // Close request (decision D2, Reschedule block): given only when the request can close.
  onCloseRequest,
  // Automatic emails of this request that failed in the last 7 days (monitoring, M3).
  failedEmails = [],
  // Possible duplicate warning of the saved request (2 Dec 2026), given by RequestViewDialog.
  duplicateNotice = null,
  // What was just saved in this request, given by RequestViewDialog (15 Dec 2026).
  savedNotice = null,
  onDismissSavedNotice,
  // Why the edit can no longer be saved: the request changed while it was open (finding H-02).
  blockedReason = '',
  readOnly = false,
  // The browser's Back with something not saved (16 Dec 2026): the page waits for the same question
  // as Cancel. onUnsavedChange tells the page when there is something to lose.
  onUnsavedChange,
  leaving = false,
  onStay,
  onLeave,
}) {
  const fullScreen = useMediaQuery((theme) => theme.breakpoints.down('sm'))
  const wideScreen = useMediaQuery((theme) => theme.breakpoints.up('lg'))
  const {
    builders,
    loading: buildersLoading,
    error: buildersError,
    refreshBuilders,
    canManageBuilderAliases,
  } = useBuilders()
  const {
    jobs,
    loading: jobsLoading,
    error: jobsError,
    refreshJobs,
    canManageCommunityAliases,
  } = useJobs()
  const now = useMemo(() => new Date(), [])
  // How the window was opened decides its title, what can change and its buttons (M9 block 1).
  const formMode = requestFormMode({ request, emailImport, recoveryRequest, readOnly, canEdit: Boolean(onEdit) })
  const isEditMode = formMode.saved
  const isRecoveryUpload = formMode.recoveryUpload
  const isReadOnlyMode = formMode.viewOnly
  const planningLocked = formMode.planningLocked
  const isFormDataReadOnly = formMode.locks.requestData
  // While reviewing (the view Review request opens) or editing on a wide screen, the source PDF
  // stays beside the request so it can be compared without closing anything (decided 1 Dec 2026).
  // Hide source PDF folds it away.
  const sourcePanelAllowed = wideScreen && isEditMode && !emailImport
  const sourcePdfs = useRequestSourcePdfs(sourcePanelAllowed ? request : null)
  const hasSourcePdf = sourcePanelAllowed
    && (sourcePdfs.loading || Boolean(sourcePdfs.error) || sourcePdfs.pdfs.length > 0)
  const [sourcePanelHidden, setSourcePanelHidden] = useState(false)
  const showSourcePanel = hasSourcePdf && !sourcePanelHidden
  const workflowStage = formMode.stage
  const isCompleted = formMode.completed
  const workflow = requestWorkflowStages[formMode.displayStage] ?? requestWorkflowStages.NEEDS_REVIEW
  const canSaveIncomplete = formMode.canSaveIncomplete
  const canSavePartialImport = formMode.canSavePartialImport
  const requestReview = useMemo(
    () => (request ? buildRequestReviewSummary(request) : null),
    [request],
  )
  const builderOptions = useMemo(
    () => buildCustomerServiceBuilderOptions(builders, jobs),
    [builders, jobs],
  )
  const catalogLoading = buildersLoading || jobsLoading
  const catalogError = buildersError || jobsError
  const defaultValues = useMemo(() => {
    if (!emailImport) return requestFormDefaults(request, now)
    return {
      ...requestFormDefaults(recoveryRequest, now),
      ...(!recoveryRequest && { reportedAt: '' }),
      sourceEmailFrom: emailImport.originalSender ?? '', sourceEmailSubject: emailImport.originalSubject ?? '',
    }
  }, [emailImport, now, recoveryRequest, request])
  const initialRequestedWorkItems = defaultValues.requestedWorkItems
  const [saveError, setSaveError] = useState('')
  const saveErrorRef = useRef(null)
  const [savedSubmission, setSavedSubmission] = useState(null)
  // The community and Builder the email import read, and the name the coordinator chose to
  // remember for the selected Job ("jobId|key"), saved after the request (26 Nov 2026).
  const [importedProperty, setImportedProperty] = useState(null)
  const [rememberedCommunity, setRememberedCommunity] = useState('')
  // The Builder name the coordinator chose to remember ("builderId|key", finding 3, 8 Dec 2026).
  const [rememberedBuilder, setRememberedBuilder] = useState('')
  const [retryingSave, setRetryingSave] = useState(false)
  // An edit that sends the request back to Needs review waits for its question (finding H-02):
  // { changes, values, aliases } until the coordinator answers.
  const [reviewReset, setReviewReset] = useState(null)
  const [savingAfterQuestion, setSavingAfterQuestion] = useState(false)
  useEffect(() => {
    if (!saveError) return
    saveErrorRef.current?.scrollIntoView({ block: 'nearest' })
    saveErrorRef.current?.focus()
  }, [saveError])
  const [expandedWorkItemIndex, setExpandedWorkItemIndex] = useState(0)
  const [isDurationManuallyOverridden, setIsDurationManuallyOverridden] = useState(
    () => isEditMode && hasCustomGeneralFixDuration(defaultValues),
  )
  const planningAutofillRequestRef = useRef(null)
  const planningSuggestionsApplied = useMemo(() => Boolean(request)
    && !isFormDataReadOnly && workflowStage === 'NEEDS_REVIEW'
    && Object.keys(missingRequestPlanningValues(defaultValues,
      request.sourceDocument?.extraction?.structuredData?.serviceItems ?? [])).length > 0,
  [defaultValues, isFormDataReadOnly, request, workflowStage])
  const [closeConfirmationOpen, setCloseConfirmationOpen] = useState(false)
  const [showValidationSummary, setShowValidationSummary] = useState(false)
  const [valtrimItemsConfirmed, setValtrimItemsConfirmed] = useState(
    Boolean(request?.review?.valtrimItemsConfirmed),
  )
  const [approving, setApproving] = useState(false)
  const approvalPendingRef = useRef(false)
  const approveRequest = async () => {
    if (approvalPendingRef.current || !onMarkReady || !valtrimItemsConfirmed) return
    approvalPendingRef.current = true
    setApproving(true)
    setSaveError(null)
    try {
      await onMarkReady(request, { valtrimItemsConfirmed })
    } catch (error) {
      setSaveError(error.message || 'The request could not be approved. Try again.')
    } finally {
      approvalPendingRef.current = false
      setApproving(false)
    }
  }
  const [submissionKey] = useState(createCustomerServiceSubmissionKey)
  const workItemDescriptionRefs = useRef(new Map())
  const workItemsSectionRef = useRef(null)
  const addWorkItemButtonRef = useRef(null)

  const {
    control,
    getValues,
    handleSubmit,
    clearErrors,
    setError,
    setFocus,
    setValue,
    trigger,
    formState: { errors, isDirty, isSubmitting, isValid },
  } = useForm({
    resolver: zodResolver(requestFormSchemas[formMode.validation]),
    defaultValues,
    mode: 'onSubmit',
    reValidateMode: 'onChange',
    shouldFocusError: false,
  })
  const saving = isSubmitting || retryingSave || approving || savingAfterQuestion

  const {
    append: appendRequestedWorkItem,
    replace: replaceRequestedWorkItems,
  } = useFieldArray({
    control,
    name: 'requestedWorkItems',
    keyName: 'fieldKey',
  })
  // The PDF or email the request is filled from (M9 block 3).
  const source = useRequestSourceExtraction({
    request,
    emailImport,
    isRecoveryUpload,
    builderOptions,
    getValues,
    setValue,
    trigger,
    replaceRequestedWorkItems,
    expandedWorkItemIndex,
    setExpandedWorkItemIndex,
    isDurationManuallyOverridden,
    setIsDurationManuallyOverridden,
  })
  const {
    sourceInputMode,
    sourcePdf,
    sourceEmailText,
    sourceExtraction,
    setIncludedExcludedItems,
    reportedAtSource,
    isAutofillApplying,
    hasSource,
    pdfAutofillReview,
    resetConfirmationOpen,
    setResetConfirmationOpen,
    reapplyExtractedData,
  } = source
  const {
    fields: additionalCustomerFields,
    append: appendAdditionalCustomer,
    remove: removeAdditionalCustomer,
  } = useFieldArray({ control, name: 'additionalContacts', keyName: 'fieldKey' })

  const selectedBuilder = useWatch({ control, name: 'builderName' })
  const selectedJobId = useWatch({ control, name: 'jobId' })
  const selectedCommunity = useWatch({ control, name: 'community' })
  const lotNumberValue = useWatch({ control, name: 'lotNumber' })
  const selectedServiceTask = useWatch({ control, name: 'serviceTask' })
  const reportedAtValue = useWatch({ control, name: 'reportedAt' })
  const addressValue = useWatch({ control, name: 'address' })
  const coordinatesValue = useWatch({ control, name: 'coordinates' })
  const requestedWorkItems = useWatch({
    control,
    name: 'requestedWorkItems',
    defaultValue: initialRequestedWorkItems,
  })
  const coordinates = parsePrototypeCoordinates(coordinatesValue)
  const describedWorkItemCount = describedRequestedWorkItemCount(requestedWorkItems)
  const suggestedGeneralFixDuration = calculateGeneralFixDuration(describedWorkItemCount)
  useEffect(() => {
    if (!request || isFormDataReadOnly || workflowStage !== 'NEEDS_REVIEW'
      || planningAutofillRequestRef.current === request.id) return
    planningAutofillRequestRef.current = request.id
    const patch = missingRequestPlanningValues(getValues(),
      request.sourceDocument?.extraction?.structuredData?.serviceItems ?? [])
    if (!Object.keys(patch).length) return
    // Not a change of the person, so closing without typing does not ask to discard it (16 Dec
    // 2026). Save stores it, and the next Edit suggests it again.
    Object.entries(patch).forEach(([field, value]) => {
      setValue(field, value, { shouldDirty: false, shouldValidate: true })
    })
  }, [getValues, isFormDataReadOnly, request, setValue, workflowStage])
  const duplicateRequestedWorkItems = useMemo(
    () => findDuplicateRequestedWorkItemDescriptions(requestedWorkItems),
    [requestedWorkItems],
  )
  // Works read from the email's text, its PDF or its photos that may be the same one (23 Dec 2026).
  const itemSources = useWorkItemSources(request, initialRequestedWorkItems)
  const repeatedWorkItems = useMemo(
    () => possiblyRepeatedWorkItems(requestedWorkItems, itemSources),
    [itemSources, requestedWorkItems],
  )
  const visibleErrors = showValidationSummary ? errors : {}
  const validationErrorSummary = summarizeNewRequestFormErrors(visibleErrors)
  const {
    builderOption: selectedBuilderOption,
    jobOptions,
    job: selectedJob,
  } = resolveRequestProperty({
    builderOptions, builderName: selectedBuilder, jobId: selectedJobId, community: selectedCommunity,
  })

  useEffect(() => {
    if (!selectedBuilderOption || selectedBuilderOption.value === selectedBuilder) return
    setValue('builderName', selectedBuilderOption.value, { shouldDirty: false })
  }, [selectedBuilder, selectedBuilderOption, setValue])

  useEffect(() => {
    if (!selectedJob || String(selectedJob.id) === String(selectedJobId)) return
    setValue('jobId', selectedJob.id, { shouldDirty: false })
  }, [selectedJob, selectedJobId, setValue])

  const editableImportId = isEditMode && !isFormDataReadOnly && request?.emailImportId ? request.id : null
  useEffect(() => {
    if (!editableImportId || (!canManageCommunityAliases && !canManageBuilderAliases)) return undefined
    let current = true
    // Only an offer depends on it: a failed read leaves the review as it was.
    readImportedProperty(editableImportId)
      .then((property) => { if (current) setImportedProperty(property) })
      .catch(() => {})
    return () => { current = false }
  }, [canManageBuilderAliases, canManageCommunityAliases, editableImportId])
  const sourceProperty = extractedSourceProperty({
    imported: importedProperty,
    extraction: isEditMode ? request?.sourceDocument?.extraction : sourceExtraction,
  })
  // The Builder and community names the source used that the catalog does not know yet (finding 3).
  const aliasOffers = propertyAliasOffers({
    locked: isFormDataReadOnly,
    canManageBuilderAliases,
    canManageCommunityAliases,
    sourceProperty,
    builderOption: selectedBuilderOption,
    builderOptions,
    job: selectedJob,
    rememberedBuilder,
    rememberedCommunity,
  })
  const unknownBuilder = unknownSourceBuilder({
    locked: isFormDataReadOnly, sourceProperty, builderOption: selectedBuilderOption, builderOptions,
  })
  const hasUnsavedChanges = !isReadOnlyMode && (isDirty || (!isEditMode && (
    Boolean(sourcePdf)
    || Boolean(sourceEmailText.trim())
    || Boolean(sourceExtraction)
  )))
  const locationValidationReadyRef = useRef(false)
  useEffect(() => {
    if (!locationValidationReadyRef.current) {
      locationValidationReadyRef.current = true
      return
    }
    void trigger(['address', 'coordinates'])
  }, [addressValue, coordinatesValue, lotNumberValue, selectedCommunity, trigger])

  useEffect(() => {
    if (!hasUnsavedChanges) return undefined

    const preventUnsavedPageExit = (event) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', preventUnsavedPageExit)
    return () => window.removeEventListener('beforeunload', preventUnsavedPageExit)
  }, [hasUnsavedChanges])

  // A request already saved that only lacks its PDF closes without asking, so it leaves the same way.
  const losesChanges = hasUnsavedChanges && !savedSubmission
  useEffect(() => {
    onUnsavedChange?.(losesChanges)
    return () => onUnsavedChange?.(false)
  }, [losesChanges, onUnsavedChange])
  // While it saves, Back does nothing, like Cancel: what was typed is already on its way.
  useEffect(() => {
    if (leaving && saving) onStay()
  }, [leaving, saving, onStay])

  const saveEdit = async (values, aliases) => {
    try { await onSave(values, aliases) }
    catch (error) { setSaveError(error?.message || 'The changes could not be saved. Try again.') }
  }

  const saveAfterQuestion = async () => {
    const pending = reviewReset
    setReviewReset(null)
    setSavingAfterQuestion(true)
    try { await saveEdit(pending.values, pending.aliases) }
    finally { setSavingAfterQuestion(false) }
  }

  const submit = async (values) => {
    if (isReadOnlyMode) return
    if (blockedReason) {
      saveErrorRef.current?.scrollIntoView({ block: 'nearest' })
      saveErrorRef.current?.focus()
      return
    }

    setSaveError('')
    if (isRecoveryUpload && !sourcePdf) {
      setSaveError('Choose the recovery PDF to complete its pending upload. The request already exists.')
      return
    }

    // Administrative saves must not revalidate or normalize locked legacy Job,
    // location or contact fields. The server enforces the same field whitelist.
    if (isEditMode && planningLocked) {
      await saveEdit(values, { communityAlias: null })
      return
    }

    if (!selectedBuilderOption && (!canSavePartialImport || values.builderName || values.jobId)) {
      setError('builderName', {
        type: 'validate',
        message: 'Choose a registered Builder.',
      })
      setShowValidationSummary(true)
      setFocus('builderName')
      return
    }

    const submittedJob = selectedBuilderOption?.jobs.find(
      (job) => String(job.id) === String(values.jobId),
    )
    if (!submittedJob && (!canSavePartialImport || values.jobId || values.builderName)) {
      setError('jobId', {
        type: 'validate',
        message: 'Choose a registered Project / Job for this Builder.',
      })
      setShowValidationSummary(true)
      setFocus('jobId')
      return
    }

    const attachments = sourceInputMode === 'PDF' && sourcePdf ? [sourcePdf.name] : []
    const submittedValues = {
      ...values,
      builderName: selectedBuilderOption?.value ?? '',
      jobId: submittedJob?.id ?? '',
      community: submittedJob?.name ?? '',
      reportedAtSource,
      ...(!isEditMode && {
        sourceDocument: buildPrototypeSourceDocument({
          sourceInputMode,
          sourcePdf,
          sourceEmailText,
          sourceExtraction,
        }),
      }),
      extractionReviewNotes: isEditMode
        ? request.extractionReviewNotes ?? []
        : pdfAutofillReview?.reviewNotes ?? [],
      sourceEmailBody: isEditMode
        ? request.sourceEmail?.body ?? ''
        : sourceInputMode === 'EMAIL_TEXT' ? sourceEmailText.trim() : '',
    }
    // Saved after the request, only for the Job being saved and only when checked.
    const { communityAlias, builderAlias } = aliasesToRemember({
      offers: aliasOffers, builderOption: selectedBuilderOption, submittedJob, job: selectedJob,
    })

    if (isEditMode) {
      // A change that sends it back to Needs review is saved only after the coordinator says so.
      const changes = reviewResetChanges(request, submittedValues, { job: submittedJob ?? null })
      if (changes.length) {
        setReviewReset({ changes, values: submittedValues, aliases: { communityAlias, builderAlias } })
        return
      }
      await saveEdit(submittedValues, { communityAlias, builderAlias })
      return
    }

    try {
      await onCreate(submittedValues, attachments, submissionKey, { communityAlias, builderAlias })
    } catch (error) {
      if (error.savedIdentity) setSavedSubmission({ values: submittedValues, attachments, communityAlias, builderAlias })
      setSaveError(error?.message || 'The request could not be saved. Try again.')
    }
  }

  const retrySavedSubmission = async () => {
    if (saving) return
    setRetryingSave(true)
    setSaveError('')
    try {
      await onCreate(savedSubmission.values, savedSubmission.attachments, submissionKey, {
        communityAlias: savedSubmission.communityAlias,
        builderAlias: savedSubmission.builderAlias,
      })
    } catch (error) {
      setSaveError(error?.message || 'The saved request could not be completed. Try again.')
    } finally {
      setRetryingSave(false)
    }
  }

  const focusValidationError = (validationError) => {
    if (Number.isInteger(validationError?.itemIndex)) {
      const item = requestedWorkItems[validationError.itemIndex]
      if (!item) return

      setExpandedWorkItemIndex(validationError.itemIndex)
      window.setTimeout(() => {
        const input = workItemDescriptionRefs.current.get(item.id)
        input?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        input?.focus()
      }, fullScreen ? 250 : 0)
      return
    }

    if (validationError?.fieldName) {
      setFocus(validationError.fieldName)
      window.setTimeout(() => {
        document.activeElement?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
      }, 0)
      return
    }

    const target = addWorkItemButtonRef.current?.disabled
      ? workItemsSectionRef.current
      : addWorkItemButtonRef.current ?? workItemsSectionRef.current
    target?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    target?.focus()
  }

  const handleInvalidSubmit = (formErrors) => {
    const summary = summarizeNewRequestFormErrors(formErrors)
    setShowValidationSummary(true)
    focusValidationError(summary[0])
  }

  // A General fix keeps its duration in step with the described items until someone types one.
  const updateAutoDuration = (items) => {
    const duration = autoDurationFor(items, {
      serviceTask: selectedServiceTask, manualDuration: isDurationManuallyOverridden,
    })
    if (duration !== null) setValue('estimatedDurationMinutes', duration, { shouldDirty: true, shouldValidate: true })
  }

  const updateRequestedWorkItem = (itemIndex, values) => {
    if (isFormDataReadOnly) return
    Object.entries(values).forEach(([name, value]) => {
      setValue(`requestedWorkItems.${itemIndex}.${name}`, value, {
        shouldDirty: true,
        shouldValidate: true,
      })
    })
    if (Object.hasOwn(values, 'description')) {
      updateAutoDuration(withWorkItemChanged(requestedWorkItems, itemIndex, values))
    }
  }

  const addRequestedWorkItem = () => {
    if (isFormDataReadOnly) return
    if (requestedWorkItems.length >= maxRequestedWorkItems) return

    appendRequestedWorkItem(createRequestedWorkItem({
      itemNumber: requestedWorkItems.length + 1,
    }), { shouldFocus: false })
    setExpandedWorkItemIndex(requestedWorkItems.length)
    void trigger('requestedWorkItems')
  }

  const includeExcludedSourceItem = (sourceItem) => {
    if (requestedWorkItems.length >= maxRequestedWorkItems) return

    const workItem = createRequestedWorkItem({
      itemNumber: requestedWorkItems.length + 1,
      description: sourceItem.description || sourceItem.requestedAction,
    })
    const nextItems = [...requestedWorkItems, workItem]
    appendRequestedWorkItem(workItem, { shouldFocus: false })
    setIncludedExcludedItems((current) => [
      ...current,
      { sourceIndex: sourceItem.sourceIndex, workItemId: workItem.id },
    ])
    setExpandedWorkItemIndex(requestedWorkItems.length)
    updateAutoDuration(nextItems)
    void trigger('requestedWorkItems')
  }

  const removeRequestedWorkItem = (itemIndex) => {
    if (isFormDataReadOnly) return
    if (requestedWorkItems.length <= 1) return

    const removedItemId = requestedWorkItems[itemIndex]?.id
    const nextItems = withoutWorkItem(requestedWorkItems, itemIndex)
    replaceRequestedWorkItems(nextItems)
    setIncludedExcludedItems((current) => (
      current.filter((item) => item.workItemId !== removedItemId)
    ))
    void trigger('requestedWorkItems')
    setExpandedWorkItemIndex((currentIndex) => expandedIndexAfterRemoval(currentIndex, itemIndex, nextItems.length))
    updateAutoDuration(nextItems)
  }

  const requestClose = () => {
    if (saving || isAutofillApplying) return
    if (savedSubmission) {
      onClose()
      return
    }
    if (hasUnsavedChanges) {
      setCloseConfirmationOpen(true)
      return
    }
    onClose()
  }

  const discardChangesAndClose = () => {
    setCloseConfirmationOpen(false)
    if (leaving) onLeave()
    else onClose()
  }

  const keepEditing = () => {
    setCloseConfirmationOpen(false)
    if (leaving) onStay()
  }

  const sourceSection = (
    <SourceEmailSection
      control={control}
      formMode={formMode}
      visibleErrors={visibleErrors}
      request={request}
      isEditMode={isEditMode}
      isReadOnlyMode={isReadOnlyMode}
      planningLocked={planningLocked}
      onViewSource={onViewSource}
      source={source}
      workItemCount={requestedWorkItems.length}
      onIncludeExcludedItem={includeExcludedSourceItem}
    />
  )

  return (
    <Dialog
      open
      onClose={requestClose}
      component={isReadOnlyMode ? 'div' : 'form'}
      onSubmit={isReadOnlyMode
        ? undefined
        : (event) => {
          if (saving) { event.preventDefault(); return }
          if (savedSubmission) {
            event.preventDefault()
            void retrySavedSubmission()
          } else void handleSubmit(submit, handleInvalidSubmit)(event)
        }}
      fullWidth
      fullScreen={fullScreen}
      maxWidth={showSourcePanel ? 'xl' : 'md'}
      noValidate
      aria-labelledby="request-form-title"
    >
      <RequestFormTitle
        formMode={formMode}
        workflow={workflow}
        isCompleted={isCompleted}
        hasSourcePdf={hasSourcePdf}
        sourcePanelHidden={sourcePanelHidden}
        onToggleSourcePanel={() => setSourcePanelHidden((hidden) => !hidden)}
        onClose={requestClose}
        closeDisabled={saving || isAutofillApplying}
      />

      <DialogContent dividers sx={{
        bgcolor: 'background.default',
        ...(showSourcePanel && {
          display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 3, alignItems: 'start',
        }),
      }}>
        <Box sx={{ minWidth: 0 }}>
        <RequestSaveNotices
          savedNotice={savedNotice}
          onDismissSavedNotice={onDismissSavedNotice}
          emailImport={emailImport}
          isRecoveryUpload={isRecoveryUpload}
          recoveryRequest={recoveryRequest}
          // While a save finishes the request may already have left the tab: not a reason then.
          saveError={(!saving && blockedReason) || saveError}
          saveErrorRef={saveErrorRef}
          savedSubmission={savedSubmission}
        />
        <Box
          component="fieldset"
          disabled={isAutofillApplying || saving || Boolean(savedSubmission)}
          inert={saving || Boolean(savedSubmission) || undefined}
          aria-busy={isAutofillApplying || saving}
          aria-readonly={isReadOnlyMode}
          sx={{
            border: 0,
            p: 0,
            m: 0,
            minWidth: 0,
            ...(isReadOnlyMode && { '& .MuiFormHelperText-root': { display: 'none' } }),
            '& .MuiFormLabel-asterisk': { color: 'error.main' },
            ...(isFormDataReadOnly && {
              '& .MuiOutlinedInput-root': { bgcolor: 'action.hover' },
              '& .MuiInputBase-input.Mui-disabled': {
                WebkitTextFillColor: (theme) => theme.palette.text.primary,
              },
              '& .MuiInputLabel-root.Mui-disabled': { color: 'text.secondary' },
            }),
          }}
        >
          <Stack spacing={3}>
          <RequestFormNotices
            isReadOnlyMode={isReadOnlyMode}
            isEditMode={isEditMode}
            canSaveIncomplete={canSaveIncomplete}
            canSavePartialImport={canSavePartialImport}
            workflowStage={workflowStage}
            hasSource={hasSource}
            request={request}
            failedEmails={failedEmails}
            duplicateNotice={duplicateNotice}
            onViewSource={onViewSource}
            showValidationSummary={showValidationSummary}
            validationErrorSummary={validationErrorSummary}
            onFocusValidationError={focusValidationError}
            planningLocked={planningLocked}
            isCompleted={isCompleted}
          />
          {formMode.showsReview && requestReview && (
            <RequestReviewPanel
              requestReview={requestReview}
              valtrimItemsConfirmed={valtrimItemsConfirmed}
              onValtrimItemsConfirmedChange={setValtrimItemsConfirmed}
              saving={saving}
              approving={approving}
              canApprove={Boolean(onMarkReady)}
              onApprove={approveRequest}
            />
          )}
          {/* A request not saved yet starts with its PDF or email text, because it fills in the
              rest (23 Dec 2026). It was at the end of the form. */}
          {!formMode.saved && <>{sourceSection}<Divider /></>}
          <RequestDetailsSection
            control={control}
            formMode={formMode}
            request={request}
            recoveryRequest={recoveryRequest}
            isEditMode={isEditMode}
            coordinator={coordinatorField({ request, emailImport, currentUserName })}
            visibleErrors={visibleErrors}
            canSavePartialImport={canSavePartialImport}
            reportedAtValue={reportedAtValue}
            reportedAtSource={reportedAtSource}
            dueOnPreview={previewDueOn(reportedAtValue)}
            isFormDataReadOnly={isFormDataReadOnly}
            onReportedAtChange={source.markReportedAtManual}
          />

          <Divider />

          {/* A new request is checked against the open ones while it is filled in (2 Dec 2026). */}
          <PropertySection
            control={control}
            setValue={setValue}
            clearErrors={clearErrors}
            visibleErrors={visibleErrors}
            isFormDataReadOnly={isFormDataReadOnly}
            canSaveIncomplete={canSaveIncomplete}
            canSavePartialImport={canSavePartialImport}
            catalogLoading={catalogLoading}
            catalogError={catalogError}
            onRetryCatalog={() => {
              void Promise.allSettled([refreshBuilders(), refreshJobs()])
            }}
            builderOptions={builderOptions}
            selectedBuilderOption={selectedBuilderOption}
            jobOptions={jobOptions}
            selectedJob={selectedJob}
            offers={aliasOffers}
            unknownBuilder={unknownBuilder}
            onRememberBuilder={setRememberedBuilder}
            onRememberCommunity={setRememberedCommunity}
            coordinates={coordinates}
            duplicateDraft={isEditMode ? null : {
              jobId: selectedJobId, lotNumber: lotNumberValue, address: addressValue, builderName: selectedBuilder,
              sourceDocument: sourceExtraction ? { extraction: sourceExtraction } : null,
            }}
          />

          <Divider />

          <CustomerSection
            control={control}
            visibleErrors={visibleErrors}
            isFormDataReadOnly={isFormDataReadOnly}
            canSavePartialImport={canSavePartialImport}
            additionalCustomerFields={additionalCustomerFields}
            appendAdditionalCustomer={appendAdditionalCustomer}
            removeAdditionalCustomer={removeAdditionalCustomer}
          />

          <Divider />

          <ServiceRequestSection
            control={control}
            setValue={setValue}
            formMode={formMode}
            visibleErrors={visibleErrors}
            isFormDataReadOnly={isFormDataReadOnly}
            isReadOnlyMode={isReadOnlyMode}
            planningLocked={planningLocked}
            fullScreen={fullScreen}
            showPlanningSuggestions={planningSuggestionsApplied && isDirty}
            requestedWorkItems={requestedWorkItems}
            describedWorkItemCount={describedWorkItemCount}
            suggestedGeneralFixDuration={suggestedGeneralFixDuration}
            duplicateRequestedWorkItems={duplicateRequestedWorkItems}
            repeatedWorkItems={repeatedWorkItems}
            workItemSources={itemSources}
            expandedWorkItemIndex={expandedWorkItemIndex}
            onExpandedWorkItemChange={setExpandedWorkItemIndex}
            selectedServiceTask={selectedServiceTask}
            isDurationManuallyOverridden={isDurationManuallyOverridden}
            onDurationManuallyOverriddenChange={setIsDurationManuallyOverridden}
            onUpdateWorkItem={updateRequestedWorkItem}
            onRemoveWorkItem={removeRequestedWorkItem}
            onAddWorkItem={addRequestedWorkItem}
            workItemDescriptionRefs={workItemDescriptionRefs}
            workItemsSectionRef={workItemsSectionRef}
            addWorkItemButtonRef={addWorkItemButtonRef}
          />

          {formMode.saved && <><Divider />{sourceSection}</>}
          </Stack>
        </Box>
        </Box>
        {showSourcePanel && (
          <Box component="aside" aria-label="Source PDF" sx={{ position: 'sticky', top: 0, minWidth: 0 }}>
            <RequestSourcePdfViewer sources={sourcePdfs} frameHeight="calc(100vh - 380px)" />
          </Box>
        )}
      </DialogContent>

      <RequestFormActions
        isReadOnlyMode={isReadOnlyMode}
        status={formStatusText({
          showValidationSummary, errorCount: validationErrorSummary.length, isValid, canSaveIncomplete,
        })}
        formMode={formMode}
        request={request}
        onCloseRequest={onCloseRequest}
        onEdit={onEdit}
        onOpenProposal={onOpenProposal}
        busy={saving || isAutofillApplying}
        onDismiss={requestClose}
        savedSubmission={savedSubmission}
        saving={saving}
      />

      <ConfirmationDialog
        open={resetConfirmationOpen}
        titleId="confirm-extracted-data-reset-title"
        title="Reset to extracted data?"
        text="Extracted values and work items will replace the corresponding edits currently in the form. You can use Undo reset afterward to restore this version."
        cancelLabel="Keep my edits"
        confirmLabel="Reset form"
        confirmColor="warning"
        confirmIcon={<RestartAltRoundedIcon />}
        onCancel={() => setResetConfirmationOpen(false)}
        onConfirm={reapplyExtractedData}
      />

      <ConfirmationDialog
        open={closeConfirmationOpen || (leaving && !saving)}
        titleId="confirm-new-request-close-title"
        title={formMode.discard.title}
        text={formMode.discard.text}
        cancelLabel="Keep editing"
        confirmLabel="Discard changes"
        confirmColor="error"
        onCancel={keepEditing}
        onConfirm={discardChangesAndClose}
      />

      {reviewReset && (
        <ConfirmationDialog
          open
          titleId="confirm-review-reset-title"
          {...reviewResetQuestion(request, reviewReset.changes)}
          cancelLabel="Keep editing"
          confirmLabel="Save and send to review"
          confirmColor="warning"
          onCancel={() => setReviewReset(null)}
          onConfirm={() => { void saveAfterQuestion() }}
        />
      )}
    </Dialog>
  )
}
