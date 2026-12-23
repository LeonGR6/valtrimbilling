import { useEffect, useMemo, useRef, useState } from 'react'
import {
  extractCustomerServiceEmailText,
  extractCustomerServicePdf,
} from '../services/customerServicePdfExtraction.js'
import { hasNewRequestSource } from '../utils/newRequestPrototype.js'
import {
  buildNewRequestDraftFromPdf,
  customerServicePdfExcludedWorkItems,
  customerServicePdfRequestedWorkItems,
  pdfExtractionConfidenceLabel,
} from '../utils/pdfExtraction.js'
import {
  emailTextProblem,
  extractedFormValues,
  formValuesSnapshot,
  losesTypedValues,
  pickSourcePdf,
  typedFormValues,
} from '../utils/requestSourceExtraction.js'

// The source of the request window: the PDF or pasted email, what Mistral read from it and the
// form fields it filled, with Reset to extracted data and Undo reset (M9 block 3, 8 Dec 2026), and
// Restore typed values when filling the form replaced something (15 Dec 2026).
// The window keeps the form and the work items; this hook fills them from the source.
export default function useRequestSourceExtraction({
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
}) {
  const [sourceInputMode, setSourceInputMode] = useState(
    request?.sourceEmail?.body ? 'EMAIL_TEXT' : 'PDF',
  )
  const [sourcePdf, setSourcePdf] = useState(null)
  const [sourceEmailText, setSourceEmailText] = useState(request?.sourceEmail?.body ?? '')
  const [sourceExtractionError, setSourceExtractionError] = useState('')
  const [sourceExtraction, setSourceExtraction] = useState(null)
  const [reportedAtSource, setReportedAtSource] = useState(
    request?.reportedAtSource ?? 'MANUAL',
  )
  const [isExtractingSource, setIsExtractingSource] = useState(false)
  const [pdfAutofillReview, setPdfAutofillReview] = useState(null)
  const [reapplyExtractedDataStatus, setReapplyExtractedDataStatus] = useState('idle')
  const [resetConfirmationOpen, setResetConfirmationOpen] = useState(false)
  const [canUndoExtractedDataReset, setCanUndoExtractedDataReset] = useState(false)
  const [includedExcludedItems, setIncludedExcludedItems] = useState([])
  // What the source replaced in the form: REPLACED while it can be brought back, RESTORED once it
  // was. It outlives the PDF, so removing a wrong one does not lose it.
  const [typedForm, setTypedForm] = useState(null)
  const extractionRequestRef = useRef(0)
  const reapplyExtractedDataTimerRef = useRef(null)
  const extractedDataResetSnapshotRef = useRef(null)
  const reportedAtManuallyChangedRef = useRef(false)
  // The form as the last source left it, to tell whether anyone typed since.
  const filledFormRef = useRef(null)

  useEffect(() => () => {
    extractionRequestRef.current += 1
    window.clearTimeout(reapplyExtractedDataTimerRef.current)
  }, [])

  const sourceConfidenceLabel = sourceExtraction
    ? pdfExtractionConfidenceLabel(sourceExtraction.pages)
    : ''
  const excludedSourceItems = useMemo(() => {
    if (!sourceExtraction) return []
    const includedSourceIndexes = new Set(
      includedExcludedItems.map((item) => item.sourceIndex),
    )
    return customerServicePdfExcludedWorkItems(sourceExtraction.structuredData)
      .filter((item) => !includedSourceIndexes.has(item.sourceIndex))
  }, [includedExcludedItems, sourceExtraction])
  const isAutofillApplying = isExtractingSource || reapplyExtractedDataStatus === 'loading'
  const hasSource = hasNewRequestSource({ sourceInputMode, sourcePdf, sourceEmailText })

  // Typing a date makes it the coordinator's: a later extraction does not replace it.
  const markReportedAtManual = () => {
    setReportedAtSource('MANUAL')
    reportedAtManuallyChangedRef.current = true
  }

  // Keeps the form before a source replaces it. A second PDF over an untouched first one keeps what
  // was typed before both. Reset has its own Undo, so it only counts after Restore typed values.
  const rememberTypedForm = (extractedValues, { isReset }) => {
    const before = formValuesSnapshot(getValues())
    const filled = { ...before, ...extractedValues }
    const typedSinceFill = !filledFormRef.current || losesTypedValues(before, filledFormRef.current)
    const replaced = losesTypedValues(before, filled) ? {
      status: 'REPLACED',
      values: before,
      isDurationManuallyOverridden,
      reportedAtSource,
      reportedAtManuallyChanged: reportedAtManuallyChangedRef.current,
    } : null
    filledFormRef.current = filled
    setTypedForm((current) => {
      if (isReset ? current?.status !== 'RESTORED' : !typedSinceFill) return current
      return replaced ?? (current?.status === 'REPLACED' ? current : null)
    })
  }

  const restoreTypedForm = () => {
    if (typedForm?.status !== 'REPLACED' || isAutofillApplying) return

    cancelReapplyExtractedDataFeedback()
    clearExtractedDataResetSnapshot()
    const keepsReportedOn = reportedAtManuallyChangedRef.current
    Object.entries(typedFormValues(typedForm.values, {
      fromEmailImport: Boolean(emailImport),
      reportedAtManuallyChanged: keepsReportedOn,
    })).forEach(([name, value]) => {
      setValue(name, value, { shouldDirty: true, shouldValidate: true })
    })
    if (!keepsReportedOn) {
      setReportedAtSource(typedForm.reportedAtSource)
      reportedAtManuallyChangedRef.current = typedForm.reportedAtManuallyChanged
    }
    replaceRequestedWorkItems(typedForm.values.requestedWorkItems)
    setExpandedWorkItemIndex(typedForm.values.requestedWorkItems.length > 0 ? 0 : null)
    setIsDurationManuallyOverridden(typedForm.isDurationManuallyOverridden)
    setIncludedExcludedItems([])
    filledFormRef.current = null
    setTypedForm({ status: 'RESTORED' })
    void trigger()
  }

  const applyPdfStructuredData = (structuredData, { forceReportedOn = false } = {}) => {
    const draft = buildNewRequestDraftFromPdf(structuredData, {
      builderOptions,
    })
    const { values: extractedValues, applyReportedOn: shouldApplyReportedOn } = extractedFormValues(draft, {
      fromEmailImport: Boolean(emailImport),
      sourceInputMode,
      forceReportedOn,
      reportedAtManuallyChanged: reportedAtManuallyChangedRef.current,
    })
    const extractedItems = customerServicePdfRequestedWorkItems(structuredData)
    rememberTypedForm({ ...extractedValues, requestedWorkItems: extractedItems }, { isReset: forceReportedOn })

    Object.entries(extractedValues).forEach(([name, value]) => {
      setValue(name, value, { shouldDirty: true, shouldValidate: true })
    })
    if (shouldApplyReportedOn) {
      setReportedAtSource(draft.reportedAtSource)
      reportedAtManuallyChangedRef.current = false
    }
    setIsDurationManuallyOverridden(false)
    replaceRequestedWorkItems(extractedItems)
    setIncludedExcludedItems([])
    void trigger('requestedWorkItems')
    setExpandedWorkItemIndex(extractedItems.length > 0 ? 0 : null)
    setPdfAutofillReview(draft)
    return draft
  }

  const cancelReapplyExtractedDataFeedback = () => {
    window.clearTimeout(reapplyExtractedDataTimerRef.current)
    reapplyExtractedDataTimerRef.current = null
    setReapplyExtractedDataStatus('idle')
  }

  const clearExtractedDataResetSnapshot = () => {
    extractedDataResetSnapshotRef.current = null
    setCanUndoExtractedDataReset(false)
  }

  const reapplyExtractedData = () => {
    if (!sourceExtraction || reapplyExtractedDataStatus === 'loading') return

    extractedDataResetSnapshotRef.current = {
      values: formValuesSnapshot(getValues()),
      expandedWorkItemIndex,
      isDurationManuallyOverridden,
      includedExcludedItems: includedExcludedItems.map((item) => ({ ...item })),
      reportedAtSource,
      reportedAtManuallyChanged: reportedAtManuallyChangedRef.current,
      typedForm,
      filledForm: filledFormRef.current,
    }
    setCanUndoExtractedDataReset(true)
    setResetConfirmationOpen(false)
    window.clearTimeout(reapplyExtractedDataTimerRef.current)
    setReapplyExtractedDataStatus('loading')
    reapplyExtractedDataTimerRef.current = window.setTimeout(() => {
      applyPdfStructuredData(sourceExtraction.structuredData, { forceReportedOn: true })
      setReapplyExtractedDataStatus('success')
      reapplyExtractedDataTimerRef.current = window.setTimeout(() => {
        setReapplyExtractedDataStatus('idle')
        reapplyExtractedDataTimerRef.current = null
      }, 2500)
    }, 450)
  }

  const undoExtractedDataReset = () => {
    const snapshot = extractedDataResetSnapshotRef.current
    if (!snapshot || reapplyExtractedDataStatus === 'loading') return

    window.clearTimeout(reapplyExtractedDataTimerRef.current)
    Object.entries(snapshot.values).forEach(([name, value]) => {
      if (name === 'requestedWorkItems') return
      setValue(name, value, { shouldDirty: true, shouldValidate: true })
    })
    replaceRequestedWorkItems(snapshot.values.requestedWorkItems)
    setExpandedWorkItemIndex(snapshot.expandedWorkItemIndex)
    setIsDurationManuallyOverridden(snapshot.isDurationManuallyOverridden)
    setIncludedExcludedItems(snapshot.includedExcludedItems)
    setReportedAtSource(snapshot.reportedAtSource)
    reportedAtManuallyChangedRef.current = snapshot.reportedAtManuallyChanged
    setTypedForm(snapshot.typedForm)
    filledFormRef.current = snapshot.filledForm
    extractedDataResetSnapshotRef.current = null
    setCanUndoExtractedDataReset(false)
    setReapplyExtractedDataStatus('undone')
    void trigger()
    reapplyExtractedDataTimerRef.current = window.setTimeout(() => {
      setReapplyExtractedDataStatus('idle')
      reapplyExtractedDataTimerRef.current = null
    }, 2500)
  }

  const extractSourcePdf = async (file) => {
    cancelReapplyExtractedDataFeedback()
    clearExtractedDataResetSnapshot()
    const requestId = extractionRequestRef.current + 1
    extractionRequestRef.current = requestId
    setIsExtractingSource(true)
    setSourceExtractionError('')
    setSourceExtraction(null)
    setIncludedExcludedItems([])

    try {
      const extraction = await extractCustomerServicePdf(file)
      if (extractionRequestRef.current !== requestId) return
      setSourceExtraction(extraction)
      applyPdfStructuredData(extraction.structuredData)
    } catch (error) {
      if (extractionRequestRef.current !== requestId) return
      setSourceExtractionError(error.message || 'The PDF extraction failed.')
    } finally {
      if (extractionRequestRef.current === requestId) setIsExtractingSource(false)
    }
  }

  const extractSourceEmailText = async () => {
    cancelReapplyExtractedDataFeedback()
    const problem = emailTextProblem(sourceEmailText)
    if (problem) {
      setSourceExtractionError(problem)
      return
    }
    clearExtractedDataResetSnapshot()

    const requestId = extractionRequestRef.current + 1
    extractionRequestRef.current = requestId
    setIsExtractingSource(true)
    setSourceExtractionError('')
    setSourceExtraction(null)
    setIncludedExcludedItems([])

    try {
      const extraction = await extractCustomerServiceEmailText({
        text: sourceEmailText.trim(),
        from: getValues('sourceEmailFrom'),
        subject: getValues('sourceEmailSubject'),
      })
      if (extractionRequestRef.current !== requestId) return
      setSourceExtraction(extraction)
      applyPdfStructuredData(extraction.structuredData)
    } catch (error) {
      if (extractionRequestRef.current !== requestId) return
      setSourceExtractionError(error.message || 'The email analysis failed.')
    } finally {
      if (extractionRequestRef.current === requestId) setIsExtractingSource(false)
    }
  }

  const changeSourceInputMode = (_event, nextMode) => {
    if (isAutofillApplying || !nextMode || nextMode === sourceInputMode) return
    extractionRequestRef.current += 1
    cancelReapplyExtractedDataFeedback()
    clearExtractedDataResetSnapshot()
    setSourceInputMode(nextMode)
    setSourceExtractionError('')
    setSourceExtraction(null)
    setPdfAutofillReview(null)
    setIncludedExcludedItems([])
    setIsExtractingSource(false)
  }

  const changeSourceEmailText = (text) => {
    setSourceEmailText(text)
    setSourceExtractionError('')
  }

  const acceptSourcePdf = (files) => {
    if (isAutofillApplying) return
    const { file, error } = pickSourcePdf(files)
    if (error) {
      setSourceExtractionError(error)
      return
    }

    setSourcePdf(file)
    setSourceExtractionError('')
    setSourceExtraction(null)
    setPdfAutofillReview(null)
    setIncludedExcludedItems([])
    if (!isRecoveryUpload) void extractSourcePdf(file)
  }

  const removeSourcePdf = () => {
    extractionRequestRef.current += 1
    cancelReapplyExtractedDataFeedback()
    clearExtractedDataResetSnapshot()
    setSourcePdf(null)
    setSourceExtractionError('')
    setSourceExtraction(null)
    setPdfAutofillReview(null)
    setIncludedExcludedItems([])
    setIsExtractingSource(false)
  }

  return {
    sourceInputMode,
    sourcePdf,
    sourceEmailText,
    sourceExtractionError,
    sourceExtraction,
    sourceConfidenceLabel,
    excludedSourceItems,
    includedExcludedItems,
    setIncludedExcludedItems,
    reportedAtSource,
    markReportedAtManual,
    isExtractingSource,
    isAutofillApplying,
    hasSource,
    // Its notes are about the values the source filled, so they are neither shown nor saved once
    // the typed ones are back.
    pdfAutofillReview: typedForm?.status === 'RESTORED' ? null : pdfAutofillReview,
    reapplyExtractedDataStatus,
    resetConfirmationOpen,
    setResetConfirmationOpen,
    canUndoExtractedDataReset,
    reapplyExtractedData,
    undoExtractedDataReset,
    typedFormStatus: typedForm?.status ?? null,
    restoreTypedForm,
    extractSourcePdf,
    extractSourceEmailText,
    changeSourceInputMode,
    changeSourceEmailText,
    acceptSourcePdf,
    removeSourcePdf,
  }
}
