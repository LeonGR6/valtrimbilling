import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Paper,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material'
import { useToast } from '../../../../components/common/Toasts'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import CloudDownloadRoundedIcon from '@mui/icons-material/CloudDownloadRounded'
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import FolderOpenRoundedIcon from '@mui/icons-material/FolderOpenRounded'
import RemoveCircleOutlineRoundedIcon from '@mui/icons-material/RemoveCircleOutlineRounded'
import TaskAltRoundedIcon from '@mui/icons-material/TaskAltRounded'
import VisibilityRoundedIcon from '@mui/icons-material/VisibilityRounded'
import PdfPreviewDialog from '../../../release-templates/components/PdfPreviewDialog.jsx'
import GeneratePackageReleaseDialog from '../../../release-templates/components/GeneratePackageReleaseDialog.jsx'
import GeneratePackageScheduleDialog from '../../../payment-schedules/components/GeneratePackageScheduleDialog.jsx'
import { writeStoredValue } from '../../../../hooks/usePersistentState.js'
import { buildPackageBundleFileName, mergePdfs } from '../../services/packageBundle.js'
import PackageSubmissionPanel from './PackageSubmissionPanel.jsx'
import {
  describeBundleContents,
  describeSentPackage,
  describeStatusAfterGenerate,
  movesToAwaitingPaymentOnGenerate,
} from '../../services/packageSubmissionRecord.js'
import { markPackageSubmitted } from '../../services/packageSubmissionRepository.js'
import { displayInvoiceNumber } from '../../utils/packageInvoiceLabel.js'
import { emailPhasesText, packageEmailScope } from '../../utils/packageEmailScope.js'
import { useQuickbooksInvoicePdf } from '../../hooks/useQuickbooksInvoicePdf.js'
import { downloadQuickbooksInvoicePdf, saveQuickbooksInvoicePdf } from '../../services/quickbooksRepository.js'
import { isQuickbooksTestPackage } from '../../services/quickbooksRecord.js'
import { useQuickbooksInvoiceDraft } from '../../hooks/useQuickbooksInvoiceDraft.js'
import {
  createsInvoiceWhileGenerating,
  describeCreatedInvoice,
  describeDocumentFailure,
  describeInvoiceCreationFailure,
  describeMissingInvoicePdf,
} from '../../services/packageGenerateRecord.js'
import QuickbooksEnvironmentChip from './QuickbooksEnvironmentChip.jsx'
import QuickbooksInvoiceForm from './QuickbooksInvoiceForm.jsx'
import InvoiceDifferenceDialog from './InvoiceDifferenceDialog.jsx'
import { formatSignedCurrency } from '../../utils/invoiceDifference.js'
import { downloadPurchaseOrderPdf } from '../../services/packagePurchaseOrders.js'
import { usePackagePurchaseOrders } from '../../hooks/usePackagePurchaseOrders.js'
import { describeOrderOptions, describePurchaseOrderCount, joinableOrders } from '../../utils/packagePurchaseOrders.js'
import PackagePurchaseOrderWarning from '../shared/PackagePurchaseOrderWarning.jsx'
import { useChangeOrderLines } from '../../../change-orders/hooks/useChangeOrderData.js'
import { useChangeOrderPackagePos } from '../../../change-orders/hooks/useChangeOrderPackagePos.js'
import { changeOrderPoBytes, describeChangeOrderPo } from '../../../change-orders/services/changeOrderPackagePos.js'
import { saveToDisk } from '../../../../utils/downloadFile.js'
import DocumentGlance from './DocumentGlance.jsx'
import DocumentCard from './DocumentCard.jsx'
import GeneratePackageStatus from './GeneratePackageStatus.jsx'
import { formatMomentDay } from '../../../../utils/format.js'
import { createStepTimer } from '../../../../utils/stepTimer.js'
import { recordPackageGeneration } from '../../services/packageGenerationTimes.js'

const NOT_READY = { canGenerate: false, generating: false, previewing: false, loading: true }

const STEP_LABELS = {
  previewing: 'Building preview…',
  reading: 'Reading the documents…',
  documents: 'Generating the documents…',
  creating: 'Creating the invoice in QuickBooks…',
  invoice: 'Reading the new invoice…',
  merging: 'Joining the documents…',
}

const STATUS_ICONS = {
  success: <CheckCircleRoundedIcon fontSize="small" color="success" />,
  warning: <ErrorOutlineRoundedIcon fontSize="small" color="warning" />,
  default: <RemoveCircleOutlineRoundedIcon fontSize="small" color="disabled" />,
}

function statusOf({ loading, canGenerate }) {
  if (loading) return { tone: 'default', label: 'Loading…' }
  return canGenerate
    ? { tone: 'success', label: 'Ready' }
    : { tone: 'warning', label: 'Needs attention' }
}

const FIXES = {
  missing_template: 'Go to Documents',
  unmatched: 'Go to Documents',
}

/**
 * The whole Package in one place, in the order it is joined: 1. the QuickBooks
 * invoice, 2. the Release, 3. the Payment Schedule and 4. the Purchase Orders behind the
 * options it charges (only for a Job that has them). Each document can be
 * previewed, downloaded and left out on its own, and the ones that are in are
 * generated, saved to the Package and downloaded together as a single PDF. Generating a Draft
 * Package also moves it to Awaiting payment (not when it was invoiced in QuickBooks Test).
 *
 * A Package with no QuickBooks invoice, for someone who may create it, creates it as part of
 * generating: the invoice form (number offered as the next one, date, confirmation in Production)
 * is the card of the invoice. The Release and the Payment Schedule are generated first, so the
 * invoice, the one thing that cannot be taken back, is created last and only if they are ready.
 *
 * The Package of an Extra / CO is joined 1. the Release (Progress or Final, chosen in its card), 2. the invoice and
 * 3. the builder's POs behind the lines of the Extra / CO, only the pages of each order. It has no Payment Schedule.
 */
export default function GeneratePackageDialog({
  // What the builder's POs from Hyphen say of this Package, to fill in the difference line.
  hyphen = null,
  kb = null,
  packageRecord,
  job,
  packages,
  // How this Builder receives its packages: { method, destination }.
  submission = { method: 'PORTAL', destination: '' },
  // Whether the billing setup of the Package asks for a Release and a Payment Schedule. One it does
  // not ask for starts out of the PDF and does not block generating it.
  requiresRelease = true,
  requiresPaymentSchedule = true,
  // The options this Package charges now: the Purchase Orders behind them go into the PDF.
  optionRows = [],
  // Whether the person may create this Package's QuickBooks invoice (it has none yet): generating
  // then creates it too. Unticked, the PDF is generated without one, as before.
  canCreateInvoice = false,
  // Called once the invoice attempt finished, successful or not, to refresh the Package.
  onInvoiceCreated = null,
  // Whether the person may add, change or take off the difference line of the invoice this Package
  // already has (it waits for payment, nothing paid, no change waiting for QuickBooks).
  canChangeDifference = false,
  // The emails of this Package already sent, newest first, and a way to refresh them.
  submissions = [],
  onSent = null,
  // Called once generating moved the Package to Awaiting payment, so its page shows the new status.
  onGenerated = null,
  onClose,
}) {
  const toast = useToast()
  const navigate = useNavigate()
  // The Package that invoices an Extra / CO: Release first, then the invoice and its POs; no Payment Schedule.
  const isChangeOrderPackage = packageRecord.packageType === 'CHANGE_ORDER'
  const needsRelease = isChangeOrderPackage || requiresRelease
  const needsSchedule = !isChangeOrderPackage && requiresPaymentSchedule
  const releaseRef = useRef(null)
  const scheduleRef = useRef(null)
  const releaseCardRef = useRef(null)
  const scheduleCardRef = useRef(null)
  const submissionRef = useRef(null)
  const [release, setRelease] = useState(NOT_READY)
  const [schedule, setSchedule] = useState(NOT_READY)
  const [included, setIncluded] = useState({
    invoice: true,
    release: needsRelease,
    schedule: needsSchedule,
    purchaseOrders: true,
  })
  const [step, setStep] = useState(null)
  // What the run in progress does. Creating the invoice refreshes the Package under it, so its plan
  // is fixed when it starts and the progress list does not change halfway.
  const [run, setRun] = useState(null)
  const [completedSteps, setCompletedSteps] = useState([])
  // The lines of the progress list being worked on: the Release and the Payment Schedule go together.
  const [activeSteps, setActiveSteps] = useState([])
  const [error, setError] = useState(null)
  const [done, setDone] = useState(null)
  // The Package PDF as it was generated, for sending or printing it.
  const [generated, setGenerated] = useState(null)
  const [preview, setPreview] = useState(null)
  const [invoicePreview, setInvoicePreview] = useState(null)
  const [orderPreview, setOrderPreview] = useState(null)
  const [orderBusy, setOrderBusy] = useState(null)
  const [invoiceBusy, setInvoiceBusy] = useState(null)
  const [invoiceError, setInvoiceError] = useState(null)
  // The files as they stand now, for the thumbnails; nothing here is saved.
  const [invoiceFile, setInvoiceFile] = useState(null)
  const [builtBytes, setBuiltBytes] = useState({ release: null, schedule: null })
  const [pageCounts, setPageCounts] = useState({ invoice: null, release: null, schedule: null })
  const invoicePdf = useQuickbooksInvoicePdf(packageRecord)
  // The difference line of an invoice that exists, changed from here; the Release and the invoice PDF follow it.
  const [differenceOpen, setDifferenceOpen] = useState(false)
  const [differenceVersion, setDifferenceVersion] = useState(0)
  const purchaseOrders = usePackagePurchaseOrders({ jobId: job.id, rows: optionRows })
  const changeOrderPos = useChangeOrderPackagePos(isChangeOrderPackage ? packageRecord.changeOrderId : null)
  const hasQuickbooksInvoice = packageRecord.quickbooksStatus === 'CREATED'
  // A Package with no invoice, for someone who may create it, creates it while generating.
  const invoiceCanBeCreated = canCreateInvoice && !hasQuickbooksInvoice
  const willCreateInvoice = createsInvoiceWhileGenerating({
    canCreateInvoice: invoiceCanBeCreated,
    includeInvoice: included.invoice,
  })
  const invoiceDraft = useQuickbooksInvoiceDraft(packageRecord, {
    enabled: willCreateInvoice,
    hyphen,
    kb,
  })
  // An invoice in the QuickBooks Test company is not real: the Package can be
  // generated to review it, but never sent or marked as submitted.
  const isTestPackage = isQuickbooksTestPackage(packageRecord)
  const invoiceDocumentId = invoicePdf.pdf?.documentId ?? null
  // What the Package bills, for the email to the Builder and the name of the file.
  const changeOrderLines = useChangeOrderLines(isChangeOrderPackage ? packageRecord.changeOrderId : null)
  const emailScope = packageEmailScope(packageRecord, { packages, changeOrderLines: changeOrderLines.lines })
  // An invoice created while generating is not on the Package yet, so its number is given.
  const nameBundle = (invoiceNumber = displayInvoiceNumber(packageRecord)) => buildPackageBundleFileName({
    jobCode: job.code,
    invoiceNumber,
    phases: emailPhasesText(emailScope),
  })

  // The next step appears under the documents once the Package is generated.
  useEffect(() => {
    if (generated) {
      submissionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    }
  }, [generated])

  // The invoice PDF is read once it is known to be saved.
  useEffect(() => {
    if (!invoiceDocumentId) return undefined

    let cancelled = false
    downloadQuickbooksInvoicePdf(packageRecord.id)
      .then((file) => {
        if (!cancelled) setInvoiceFile(file)
      })
      .catch(() => {
        if (!cancelled) setInvoiceFile(null)
      })
    return () => {
      cancelled = true
    }
  }, [invoiceDocumentId, packageRecord.id, differenceVersion])

  // The Release and the Payment Schedule are built (not saved) once they are
  // ready and again when what they depend on changes.
  useEffect(() => {
    if (!release.canGenerate) return undefined

    let cancelled = false
    const timer = setTimeout(() => {
      releaseRef.current?.build()
        .then(({ bytes }) => {
          if (!cancelled) setBuiltBytes((current) => ({ ...current, release: bytes }))
        })
        .catch(() => {
          if (!cancelled) setBuiltBytes((current) => ({ ...current, release: null }))
        })
    }, 600)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [release.canGenerate, release.signature])

  useEffect(() => {
    if (!schedule.canGenerate) return undefined

    let cancelled = false
    const timer = setTimeout(() => {
      scheduleRef.current?.build()
        .then(({ bytes }) => {
          if (!cancelled) setBuiltBytes((current) => ({ ...current, schedule: bytes }))
        })
        .catch(() => {
          if (!cancelled) setBuiltBytes((current) => ({ ...current, schedule: null }))
        })
    }, 600)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [schedule.canGenerate, schedule.signature])

  const setPages = (key) => (count) => setPageCounts((current) => (
    current[key] === count ? current : { ...current, [key]: count }
  ))
  const setInclude = (key) => (checked) => setIncluded((current) => ({ ...current, [key]: checked }))

  // What goes into the PDF: a document that is left out, or an invoice that has
  // no saved PDF, is skipped.
  const useInvoice = included.invoice && hasQuickbooksInvoice && Boolean(invoicePdf.pdf)
  const useRelease = included.release
  const useSchedule = included.schedule
  // The Purchase Orders behind the options this Package charges. A Job that does not use them has no card.
  const orderPlan = purchaseOrders.plan
  // An Extra / CO joins the builder's POs behind its lines instead.
  const orders = isChangeOrderPackage ? changeOrderPos.pos : joinableOrders(orderPlan)
  const showOrdersCard = isChangeOrderPackage
    || purchaseOrders.status === 'error' || Boolean(orderPlan?.usesPurchaseOrders)
  const orderKey = (order) => order.documentId ?? `po-${order.poId}`
  const orderBytes = (order) => (isChangeOrderPackage ? changeOrderPoBytes(order) : downloadPurchaseOrderPdf(order))
  // The documents in the order they are joined: an Extra / CO starts with its Release.
  const inJoinOrder = ({ invoice = null, release = null, schedule = null }) => (
    isChangeOrderPackage ? [release, invoice, schedule] : [invoice, release, schedule]
  ).filter(Boolean)
  const useOrders = included.purchaseOrders && orders.length > 0

  const loadInvoice = async () => {
    if (invoiceFile) return invoiceFile
    const saved = await downloadQuickbooksInvoicePdf(packageRecord.id)
    if (!saved) throw new Error('The invoice PDF is not saved on this Package yet.')
    return saved
  }
  const loadInvoiceBytes = async () => (useInvoice ? (await loadInvoice()).bytes : null)
  // QuickBooks' PDF is saved when the invoice is created. If that did not work, it is asked for once more.
  const readCreatedInvoicePdf = async () => {
    const read = () => downloadQuickbooksInvoicePdf(packageRecord.id).catch(() => null)
    const saved = await read()
    if (saved) return saved

    await saveQuickbooksInvoicePdf(packageRecord.id).catch(() => {})
    return read()
  }
  const loadOrderBytes = async () => (useOrders ? Promise.all(orders.map(orderBytes)) : [])

  // A part can be busy on its own too (building its own preview).
  const busy = step !== null || invoiceBusy !== null || orderBusy !== null
    || release.generating || schedule.generating
  const anythingIncluded = useInvoice || willCreateInvoice || useRelease || useSchedule || useOrders
  // The Purchase Orders are looked up first, so the PDF is never joined without ones that are there.
  // An invoice to create is ready when its number is free and, in Production, it was confirmed.
  const canGenerate = anythingIncluded
    && (!useRelease || release.canGenerate)
    && (!useSchedule || schedule.canGenerate)
    && (!willCreateInvoice || invoiceDraft.canCreate)
    && purchaseOrders.status !== 'loading'
    && changeOrderPos.status !== 'loading'
    && !busy

  // --- The invoice on its own -------------------------------------------

  const runInvoiceAction = async (kind, action) => {
    setInvoiceError(null)
    setInvoiceBusy(kind)
    try {
      await action()
    } catch (actionError) {
      setInvoiceError(actionError.message)
    } finally {
      setInvoiceBusy(null)
    }
  }

  const previewInvoice = () => runInvoiceAction('previewing', async () => {
    const { name, bytes } = await loadInvoice()
    setInvoicePreview({ bytes, fileName: name })
  })

  const downloadInvoice = () => runInvoiceAction('downloading', async () => {
    const { name, bytes } = await loadInvoice()
    saveToDisk(new Blob([bytes], { type: 'application/pdf' }), name)
  })

  // The invoice in QuickBooks changed: its PDF is read again, and the Release (removed, it printed the old
  // total) is looked at again from what is saved.
  const handleDifferenceChanged = async () => {
    setInvoiceFile(null)
    setPageCounts((counts) => ({ ...counts, invoice: null, release: null }))
    setBuiltBytes((bytes) => ({ ...bytes, release: null }))
    setDifferenceVersion((value) => value + 1)
    invoicePdf.reload()
    await Promise.resolve(onInvoiceCreated?.()).catch(() => {})
  }

  const fetchInvoicePdf = () => runInvoiceAction('saving', async () => {
    await saveQuickbooksInvoicePdf(packageRecord.id)
    invoicePdf.reload()
  })

  // --- The Purchase Orders on their own ----------------------------------

  const previewOrder = async (order) => {
    setError(null)
    setOrderBusy(orderKey(order))
    try {
      setOrderPreview({ bytes: await orderBytes(order), fileName: order.file.name })
    } catch (previewError) {
      setError(previewError.message)
    } finally {
      setOrderBusy(null)
    }
  }

  // --- The whole Package --------------------------------------------------

  // The documents as they would be generated, joined; nothing is saved.
  const showPreview = async () => {
    setError(null)
    setDone(null)
    setStep('previewing')
    try {
      const parts = { invoice: await loadInvoiceBytes() }
      if (useRelease) parts.release = (await releaseRef.current.build()).bytes
      if (useSchedule) parts.schedule = (await scheduleRef.current.build()).bytes
      const documents = [...inJoinOrder(parts), ...await loadOrderBytes()]
      const { bytes } = await mergePdfs(documents)
      setPreview({ bytes, fileName: nameBundle() })
    } catch (previewError) {
      setError(previewError.message)
    } finally {
      setStep(null)
    }
  }

  const generate = async () => {
    setError(null)
    setDone(null)
    setGenerated(null)
    setCompletedSteps([])
    setActiveSteps([])
    const timer = createStepTimer()
    // Runs one line of the progress list, on its own or next to others. One that gives nothing back failed.
    const track = async (key, work) => {
      setActiveSteps((current) => [...current, key])
      const result = await timer.time(key, async () => (await work()) ?? null)
      setActiveSteps((current) => current.filter((item) => item !== key))
      if (result !== null) setCompletedSteps((current) => [...current, key])
      return result
    }
    const createsInvoice = willCreateInvoice
    setRun({ createsInvoice, readsInvoice: useInvoice })
    // What is saved on the Package before the invoice is created, and the invoice once it is.
    const savedDocuments = []
    let createdInvoice = null
    let invoiceAttempted = false
    let statusMoved = false
    let succeeded = false
    try {
      // Each document by what it is; they are put in order when joined.
      const parts = {}

      // Read first: if the saved invoice or an order cannot be downloaded, nothing is generated or saved.
      setStep('reading')
      const [invoiceBytes, orderPdfs] = await Promise.all([
        useInvoice ? track('invoice', loadInvoiceBytes) : null,
        useOrders ? track('orders', loadOrderBytes) : [],
      ])
      if (invoiceBytes) parts.invoice = invoiceBytes

      // The Release and the Payment Schedule do not need each other, so they are saved at the same time.
      setStep('documents')
      const [savedRelease, savedSchedule] = await Promise.all([
        useRelease ? track('release', () => releaseRef.current?.generate({ download: false, timer })) : null,
        useSchedule ? track('schedule', () => scheduleRef.current?.generate({ download: false, timer })) : null,
      ])
      const asked = [
        useRelease && { name: 'Release', saved: savedRelease !== null },
        useSchedule && { name: 'Payment Schedule', saved: savedSchedule !== null },
      ].filter(Boolean)
      if (asked.some(({ saved }) => !saved)) {
        setError(describeDocumentFailure(asked))
        return
      }
      if (savedRelease) parts.release = savedRelease.bytes
      if (savedSchedule) parts.schedule = savedSchedule.bytes
      savedDocuments.push(...asked.map(({ name }) => name))

      // The invoice comes last because it cannot be taken back: it is only created once everything
      // else is ready. Its PDF goes first in the Package.
      if (createsInvoice) {
        setStep('creating')
        invoiceAttempted = true
        try {
          createdInvoice = await track('creating', invoiceDraft.create)
        } catch (creationError) {
          setError(describeInvoiceCreationFailure(creationError.message, { savedDocuments }))
          return
        }
        timer.include('server', createdInvoice?.timings)

        setStep('invoice')
        const createdPdf = await track('invoice', readCreatedInvoicePdf)
        if (!createdPdf) {
          setError(describeMissingInvoicePdf(createdInvoice))
          return
        }
        parts.invoice = createdPdf.bytes
      }

      const documents = [...inJoinOrder(parts), ...orderPdfs]
      setStep('merging')
      const { bytes, pageCount } = await track('merging', () => mergePdfs(documents))
      const invoiceNumber = createdInvoice
        ? createdInvoice.invoiceNumber || createdInvoice.docNumber || null
        : displayInvoiceNumber(packageRecord)
      const bundleFileName = nameBundle(invoiceNumber)
      const isTestInvoice = isTestPackage || createdInvoice?.environment === 'sandbox'
      saveToDisk(new Blob([bytes], { type: 'application/pdf' }), bundleFileName)
      setGenerated({
        bytes,
        fileName: bundleFileName,
        invoiceNumber,
        // The Package is read again only at the end, so what was created is taken from the invoice itself.
        isTestInvoice,
        contents: await describeBundleContents({ parts, orders: useOrders ? orders : [] }),
      })

      // A Package that is generated, with everything it needs, is on its way to the Builder: a Draft
      // becomes Awaiting payment, as it does when it is emailed, printed or downloaded for the portal.
      // The PDF is already downloaded, so a failure here only says so.
      const statusResult = {
        attempted: movesToAwaitingPaymentOnGenerate(packageRecord, { isTestInvoice }),
      }
      if (statusResult.attempted) {
        try {
          statusResult.workflowStatus = await timer.time('status', () => markPackageSubmitted(packageRecord.id))
          statusMoved = true
        } catch {
          statusResult.failed = true
        }
      }

      succeeded = true
      toast(`Package generated: ${bundleFileName}.`)
      setDone({
        fileName: bundleFileName,
        pageCount,
        invoice: useInvoice || createdInvoice != null,
        release: useRelease,
        schedule: useSchedule,
        purchaseOrders: orderPdfs.length,
        createdNote: describeCreatedInvoice(createdInvoice),
        statusNote: describeStatusAfterGenerate(statusResult),
      })
    } catch (generationError) {
      setError(generationError.message)
    } finally {
      setStep(null)
      setRun(null)
      setActiveSteps([])
      recordPackageGeneration({
        packageId: packageRecord.id,
        succeeded,
        createdInvoice: createdInvoice !== null,
        totalMs: timer.total(),
        steps: timer.steps(),
      })
      // Every Package is read again once, at the end: doing it halfway slowed down what was left. An attempt to
      // create the invoice counts even when it failed, because it leaves its mark on the Package.
      const refresh = (statusMoved && onGenerated) || (invoiceAttempted && onInvoiceCreated)
      if (refresh) Promise.resolve().then(() => refresh()).catch(() => {})
    }
  }

  // --- Ways to fix what blocks a document ----------------------------------

  const goToDocuments = () => {
    writeStoredValue('draw-invoice:section', 'documents')
    onClose()
    navigate('/draw-invoice')
  }
  const reviewRelease = () => releaseCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  const reviewSchedule = () => scheduleCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })

  const fixFor = (state) => {
    if (!state || state.loading || state.canGenerate || busy) return null
    if (FIXES[state.blocker]) {
      return (
        <Button size="small" variant="contained" disableElevation startIcon={<FolderOpenRoundedIcon />} onClick={goToDocuments}>
          {FIXES[state.blocker]}
        </Button>
      )
    }
    if (state.blocker === 'choose_release') {
      return <Button size="small" variant="contained" disableElevation onClick={reviewRelease}>Choose the Release</Button>
    }
    if (state.blocker === 'acknowledge') {
      return <Button size="small" variant="contained" disableElevation onClick={reviewSchedule}>Review differences</Button>
    }
    return null
  }

  // --- What each card shows -----------------------------------------------

  const invoiceToCreateStatus = !willCreateInvoice
    ? { tone: 'default', label: 'Left out' }
    : invoiceDraft.submitting
      ? { tone: 'default', label: 'Creating…' }
    // Just created: the Package is about to be read again.
    : invoiceDraft.result
      ? { tone: 'success', label: 'Created' }
    : invoiceDraft.canCreate
      ? { tone: 'success', label: 'Ready to create' }
      : invoiceDraft.loading || (invoiceDraft.previewData == null && invoiceDraft.previewError == null)
        ? { tone: 'default', label: 'Checking…' }
        : { tone: 'warning', label: 'Needs attention' }
  const invoiceStatus = invoiceCanBeCreated
    ? invoiceToCreateStatus
    : !hasQuickbooksInvoice
      ? { tone: 'default', label: 'Not in QuickBooks' }
      : invoicePdf.loading
        ? { tone: 'default', label: 'Checking…' }
        : invoicePdf.pdf
          ? { tone: 'success', label: 'Ready' }
          : { tone: 'warning', label: 'PDF not saved' }
  // A document the setup does not ask for, that is left out and cannot be generated, only says so.
  // Ticking "In the PDF" brings it back like any other.
  const isNotNeeded = (required, isIncluded, state) => (
    !required && !isIncluded && !state.loading && !state.canGenerate
  )
  const releaseNotNeeded = isNotNeeded(needsRelease, included.release, release)
  const scheduleNotNeeded = isNotNeeded(needsSchedule, included.schedule, schedule)
  const releaseStatus = releaseNotNeeded ? { tone: 'default', label: 'Not required' } : statusOf(release)
  const scheduleStatus = scheduleNotNeeded ? { tone: 'default', label: 'Not required' } : statusOf(schedule)

  const ordersStatus = isChangeOrderPackage
    ? changeOrderPos.status === 'error'
      ? { tone: 'warning', label: 'Could not check' }
      : changeOrderPos.status === 'loading'
        ? { tone: 'default', label: 'Checking…' }
        : orders.length > 0
          ? { tone: 'success', label: 'Ready' }
          : { tone: 'warning', label: 'None found' }
    : purchaseOrders.status === 'error'
    ? { tone: 'warning', label: 'Could not check' }
    : (orderPlan?.unbacked.length ?? 0) > 0
      ? { tone: 'warning', label: 'Needs a look' }
      : orders.length > 0
        ? { tone: 'success', label: 'Ready' }
        : { tone: 'default', label: 'None linked' }

  const summaryRow = (title, status, isIncluded, includedNote, leftOutNote = 'Left out of the PDF') => ({
    title,
    status: isIncluded ? status : { tone: 'default', label: 'Left out' },
    note: isIncluded ? includedNote : leftOutNote,
  })
  const summaryRows = [
    summaryRow(
      'Invoice',
      invoiceStatus,
      useInvoice || willCreateInvoice,
      willCreateInvoice
        ? `Created in QuickBooks${invoiceDraft.typed ? ` as ${invoiceDraft.typed}` : ''}`
        : !hasQuickbooksInvoice
          ? 'No QuickBooks invoice'
          : invoicePdf.pdf ? 'QuickBooks PDF' : 'Not included until its PDF is saved',
    ),
    summaryRow(
      'Release',
      releaseStatus,
      useRelease,
      release.keepsSaved ? 'The saved one is kept' : release.canGenerate ? 'Will be generated' : 'Needs attention',
      releaseNotNeeded ? 'Not required by the billing setup' : undefined,
    ),
    !isChangeOrderPackage && summaryRow(
      'Payment Schedule',
      scheduleStatus,
      useSchedule,
      schedule.canGenerate ? 'Will be generated' : 'Needs attention',
      scheduleNotNeeded ? 'Not required by the billing setup' : undefined,
    ),
    showOrdersCard && summaryRow(
      'Purchase Orders',
      ordersStatus,
      useOrders,
      describePurchaseOrderCount(orders.length),
      orders.length === 0
        ? (isChangeOrderPackage ? 'No PO found for this Extra / CO' : 'None linked to the options')
        : undefined,
    ),
  ].filter(Boolean)
  // An Extra / CO joins its Release before the invoice.
  if (isChangeOrderPackage && summaryRows[0]?.title === 'Invoice' && summaryRows[1]?.title === 'Release') {
    summaryRows.splice(0, 2, summaryRows[1], summaryRows[0])
  }

  // The plan of the run in progress, not of the page: creating the invoice changes the page.
  const plan = run ?? { createsInvoice: willCreateInvoice, readsInvoice: useInvoice }
  const progressSteps = [
    plan.readsInvoice && { key: 'invoice', label: 'Read the invoice' },
    useOrders && { key: 'orders', label: 'Read the Purchase Orders' },
    useRelease && { key: 'release', label: release.keepsSaved ? 'Read the saved Release' : 'Generate the Release' },
    useSchedule && { key: 'schedule', label: 'Generate the Payment Schedule' },
    plan.createsInvoice && { key: 'creating', label: 'Create the invoice in QuickBooks' },
    plan.createsInvoice && { key: 'invoice', label: 'Read the new invoice' },
    { key: 'merging', label: 'Join and download' },
  ].filter(Boolean)
  const showProgress = step !== null && step !== 'previewing'

  const includedList = [
    done?.invoice && 'the QuickBooks invoice',
    done?.release && 'the Release',
    done?.schedule && 'the Payment Schedule',
    done?.purchaseOrders > 0 && describePurchaseOrderCount(done.purchaseOrders),
  ].filter(Boolean)
  const doneText = done && [
    `Downloaded “${done.fileName}” (${done.pageCount} ${done.pageCount === 1 ? 'page' : 'pages'})`,
    includedList.length > 0 ? ` with ${includedList.join(', ')}` : '',
    '.',
    done.createdNote,
    done.release || done.schedule ? ' The generated documents were saved to this Package.' : '',
    done.statusNote,
  ].join('')

  // The invoice and the Release, in the order they are joined (an Extra / CO starts with its Release).
  const invoiceCard = (
            <DocumentCard
              number={isChangeOrderPackage ? 2 : 1}
              title="Invoice"
              description={invoiceCanBeCreated
                ? 'Created in QuickBooks when you generate the Package; its PDF goes first.'
                : 'The QuickBooks invoice PDF saved on this Package.'}
              status={invoiceStatus}
              include={invoiceCanBeCreated
                ? {
                  checked: included.invoice,
                  label: 'Create and include',
                  onChange: setInclude('invoice'),
                }
                : {
                  checked: useInvoice,
                  disabled: !hasQuickbooksInvoice || !invoicePdf.pdf,
                  hint: hasQuickbooksInvoice && invoicePdf.pdf ? undefined : 'There is no invoice PDF to include',
                  onChange: setInclude('invoice'),
                }}
              actions={hasQuickbooksInvoice && invoicePdf.pdf && (
                <>
                  <Button
                    size="small"
                    variant="outlined"
                    startIcon={invoiceBusy === 'previewing' ? <CircularProgress size={16} /> : <VisibilityRoundedIcon />}
                    disabled={busy}
                    onClick={previewInvoice}
                  >
                    Preview
                  </Button>
                  <Button
                    size="small"
                    variant="contained"
                    disableElevation
                    startIcon={invoiceBusy === 'downloading' ? <CircularProgress size={16} color="inherit" /> : <DownloadRoundedIcon />}
                    disabled={busy}
                    onClick={downloadInvoice}
                  >
                    Download
                  </Button>
                </>
              )}
              details={hasQuickbooksInvoice && invoicePdf.pdf && (
                <DocumentGlance
                  bytes={invoiceFile?.bytes}
                  pages={pageCounts.invoice}
                  onPages={setPages('invoice')}
                  caption={[
                    invoicePdf.pdf.file.name,
                    invoicePdf.pdf.savedAt
                      ? `saved ${formatMomentDay(invoicePdf.pdf.savedAt)}`
                      : null,
                  ].filter(Boolean).join(' · ')}
                />
              )}
            >
              <Stack spacing={1.5}>
                {willCreateInvoice && (
                  <>
                    <QuickbooksEnvironmentChip environment={invoiceDraft.environment} sx={{ alignSelf: 'flex-start' }} />
                    <QuickbooksInvoiceForm draft={invoiceDraft} />
                  </>
                )}
                {!hasQuickbooksInvoice && !willCreateInvoice && (
                  <Typography variant="body2" color="textSecondary">
                    {invoiceCanBeCreated
                      ? 'The invoice is left out, so it is not created and the PDF is generated without it. Tick Create and include to create it with the Package.'
                      : `This Package has no QuickBooks invoice, so there is no invoice to include. ${isChangeOrderPackage ? 'The Release is' : 'The Release and the Payment Schedule are'} generated as usual.`}
                  </Typography>
                )}
                {hasQuickbooksInvoice && (packageRecord.invoiceDifference || canChangeDifference) && (
                  <Stack
                    direction={{ xs: 'column', sm: 'row' }}
                    spacing={1}
                    sx={{ alignItems: { sm: 'center' } }}
                    data-testid="invoice-difference-row"
                  >
                    <Typography variant="body2" sx={{ flex: 1 }}>
                      {packageRecord.invoiceDifference
                        ? (
                          <>
                            This invoice has a <strong>"{packageRecord.invoiceDifference.description}"</strong> line of{' '}
                            <strong>{formatSignedCurrency(packageRecord.invoiceDifference.amount)}</strong>.
                          </>
                        )
                        : 'The invoice is the Package total. If the Builder requires another total, add a difference line.'}
                    </Typography>
                    {canChangeDifference && (
                      <Button
                        size="small"
                        variant="outlined"
                        disabled={busy}
                        onClick={() => setDifferenceOpen(true)}
                        sx={{ whiteSpace: 'nowrap' }}
                      >
                        {packageRecord.invoiceDifference ? 'Change the difference' : 'Add a difference line'}
                      </Button>
                    )}
                  </Stack>
                )}
                {hasQuickbooksInvoice && invoicePdf.loading && (
                  <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                    <CircularProgress size={18} />
                    <Typography variant="body2" color="textSecondary">
                      Looking for the saved invoice PDF…
                    </Typography>
                  </Stack>
                )}
                {hasQuickbooksInvoice && !invoicePdf.loading && !invoicePdf.pdf && (
                  <Alert
                    severity="info"
                    action={(
                      <Button
                        color="inherit"
                        size="small"
                        startIcon={invoiceBusy === 'saving' ? <CircularProgress size={16} color="inherit" /> : <CloudDownloadRoundedIcon />}
                        disabled={busy}
                        onClick={fetchInvoicePdf}
                        sx={{ whiteSpace: 'nowrap' }}
                      >
                        Get PDF from QuickBooks
                      </Button>
                    )}
                  >
                    The QuickBooks invoice PDF is not saved on this Package yet, so it is not
                    included. Get it from QuickBooks to preview it, download it and join it.
                  </Alert>
                )}
                {invoiceError && <Alert severity="error">{invoiceError}</Alert>}
              </Stack>
            </DocumentCard>
  )
  const releaseCard = (
            <DocumentCard
              number={isChangeOrderPackage ? 1 : 2}
              title="Release"
              description="Filled from this Package with the Job's Release template."
              status={releaseStatus}
              include={{ checked: included.release, onChange: setInclude('release') }}
              anchorRef={releaseCardRef}
              fix={releaseNotNeeded ? null : fixFor(release)}
              actions={release.canGenerate && (
                <>
                  <Button
                    size="small"
                    variant="outlined"
                    startIcon={release.previewing ? <CircularProgress size={16} /> : <VisibilityRoundedIcon />}
                    disabled={busy}
                    onClick={() => releaseRef.current?.showPreview()}
                  >
                    Preview
                  </Button>
                  <Tooltip title="Saves it to this Package and downloads it">
                    <span>
                      <Button
                        size="small"
                        variant="contained"
                        disableElevation
                        startIcon={<DownloadRoundedIcon />}
                        disabled={busy}
                        onClick={() => releaseRef.current?.generate({ download: true })}
                      >
                        Download
                      </Button>
                    </span>
                  </Tooltip>
                </>
              )}
              details={release.canGenerate && (
                <DocumentGlance
                  bytes={builtBytes.release}
                  pages={pageCounts.release}
                  onPages={setPages('release')}
                  caption={release.keepsSaved ? 'The saved Release, as it is' : 'As it will be generated now'}
                />
              )}
            >
              {releaseNotNeeded && (
                <Typography variant="body2" color="textSecondary">
                  The billing setup of this Package does not ask for a Release. Tick “In the PDF” to
                  add one anyway.
                </Typography>
              )}
              <Box sx={{ display: releaseNotNeeded ? 'none' : 'block' }}>
                <GeneratePackageReleaseDialog
                  key={`release-${differenceVersion}`}
                  embedded
                  hideInlinePreview
                  ref={releaseRef}
                  packageRecord={packageRecord}
                  packages={packages}
                  job={job}
                  // The difference line typed in the invoice that is created together with this
                  // Release: the Release is made first, so it learns it from here.
                  pendingDifference={willCreateInvoice ? invoiceDraft.difference : null}
                  onReadyChange={setRelease}
                  onClose={onClose}
                />
              </Box>
            </DocumentCard>
  )

  return (
    <Dialog
      open
      fullScreen
      onClose={busy ? undefined : onClose}
      aria-labelledby="generate-package-title"
    >
      <DialogTitle
        id="generate-package-title"
        sx={{
          px: 3,
          py: 1.75,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 2,
          borderBottom: 1,
          borderColor: 'divider',
        }}
      >
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="h6" component="span" sx={{ fontWeight: 850, display: 'block' }}>
            Generate Package (PDF)
            {isTestPackage && (
              <Chip
                size="small"
                color="warning"
                label="TEST · not a real invoice"
                sx={{ ml: 1.5, fontWeight: 800, verticalAlign: 'middle' }}
              />
            )}
          </Typography>
          <Typography variant="body2" color="textSecondary" component="span" sx={{ display: 'block' }}>
            {packageRecord.packageNumber} · Job #{job.code}
          </Typography>
        </Box>
        <IconButton aria-label="Close" edge="end" onClick={onClose} disabled={busy}>
          <CloseRoundedIcon />
        </IconButton>
      </DialogTitle>

      <DialogContent sx={{ px: { xs: 2, md: 3 }, py: 3, bgcolor: 'background.default' }}>
        <Box
          sx={{
            display: 'grid',
            gap: 3,
            gridTemplateColumns: { xs: '1fr', lg: 'minmax(0, 1fr) 340px' },
            alignItems: 'start',
            maxWidth: 1280,
            mx: 'auto',
          }}
        >
          <Stack spacing={2.5}>
            {isChangeOrderPackage ? releaseCard : invoiceCard}

            {isChangeOrderPackage ? invoiceCard : releaseCard}

            {/* An Extra / CO has no Payment Schedule. */}
            {!isChangeOrderPackage && (
            <DocumentCard
              number={3}
              title="Payment Schedule"
              description="The Job's payment schedule up to this Package."
              status={scheduleStatus}
              include={{ checked: included.schedule, onChange: setInclude('schedule') }}
              anchorRef={scheduleCardRef}
              fix={scheduleNotNeeded ? null : fixFor(schedule)}
              actions={schedule.canGenerate && (
                <>
                  <Button
                    size="small"
                    variant="outlined"
                    startIcon={schedule.previewing ? <CircularProgress size={16} /> : <VisibilityRoundedIcon />}
                    disabled={busy}
                    onClick={() => scheduleRef.current?.showPreview()}
                  >
                    Preview
                  </Button>
                  <Tooltip title="Saves it to this Package and downloads it">
                    <span>
                      <Button
                        size="small"
                        variant="contained"
                        disableElevation
                        startIcon={<DownloadRoundedIcon />}
                        disabled={busy}
                        onClick={() => scheduleRef.current?.generate({ download: true })}
                      >
                        Download
                      </Button>
                    </span>
                  </Tooltip>
                </>
              )}
              details={schedule.canGenerate && (
                <DocumentGlance
                  bytes={builtBytes.schedule}
                  pages={pageCounts.schedule}
                  onPages={setPages('schedule')}
                  caption="As it will be generated now"
                />
              )}
            >
              {scheduleNotNeeded && (
                <Typography variant="body2" color="textSecondary">
                  The billing setup of this Package does not ask for a Payment Schedule. Tick “In the
                  PDF” to add one anyway.
                </Typography>
              )}
              <Box sx={{ display: scheduleNotNeeded ? 'none' : 'block' }}>
                <GeneratePackageScheduleDialog
                  embedded
                  hideInlinePreview
                  ref={scheduleRef}
                  packageRecord={packageRecord}
                  job={job}
                  packages={packages}
                  onReadyChange={setSchedule}
                  onClose={onClose}
                />
              </Box>
            </DocumentCard>
            )}

            {showOrdersCard && (
              <DocumentCard
                number={isChangeOrderPackage ? 3 : 4}
                title="Purchase Orders"
                description={isChangeOrderPackage
                  ? "The builder's POs behind the lines of this Extra / CO, only the pages of each order, joined last."
                  : "The Job's Purchase Orders behind the options this Package charges, joined after the other documents."}
                status={ordersStatus}
                include={{
                  checked: useOrders,
                  disabled: orders.length === 0,
                  hint: orders.length === 0
                    ? (isChangeOrderPackage ? 'No PO PDF is linked to the lines of this Extra / CO' : 'No Purchase Order PDF is linked to these options')
                    : undefined,
                  onChange: setInclude('purchaseOrders'),
                }}
              >
                {isChangeOrderPackage ? (
                  <Stack spacing={1.5}>
                    {changeOrderPos.status === 'error' && (
                      <Alert
                        severity="warning"
                        action={<Button color="inherit" size="small" onClick={changeOrderPos.reload}>Try again</Button>}
                      >
                        The POs of this Extra / CO could not be checked, so none is added to the PDF: {changeOrderPos.error}
                      </Alert>
                    )}
                    {changeOrderPos.status === 'ready' && orders.length === 0 && (
                      <Typography variant="body2" color="textSecondary">
                        No PO PDF is linked to the lines of this Extra / CO, so none is added. Upload it from the Extra /
                        CO page (View PO) and generate again.
                      </Typography>
                    )}
                    {orders.map((order) => (
                      <Stack key={orderKey(order)} direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
                        <Box sx={{ flex: 1, minWidth: 0 }}>
                          <Typography variant="body2" sx={{ fontWeight: 750, overflowWrap: 'anywhere' }}>
                            {describeChangeOrderPo(order)}
                          </Typography>
                          <Typography variant="caption" color="textSecondary">
                            Backs {order.lineCount} {order.lineCount === 1 ? 'line' : 'lines'} of the Extra / CO
                          </Typography>
                        </Box>
                        <Button
                          size="small"
                          variant="outlined"
                          startIcon={orderBusy === orderKey(order) ? <CircularProgress size={16} /> : <VisibilityRoundedIcon />}
                          disabled={busy}
                          onClick={() => previewOrder(order)}
                        >
                          Preview
                        </Button>
                      </Stack>
                    ))}
                  </Stack>
                ) : (
                <Stack spacing={1.5}>
                  {purchaseOrders.status === 'error' && (
                    <Alert
                      severity="warning"
                      action={<Button color="inherit" size="small" onClick={purchaseOrders.reload}>Try again</Button>}
                    >
                      The Purchase Orders could not be checked, so none is added to the PDF: {purchaseOrders.error}
                    </Alert>
                  )}
                  <PackagePurchaseOrderWarning unbacked={orderPlan?.unbacked} />
                  {orderPlan && orderPlan.orders.length === 0 && (
                    <Typography variant="body2" color="textSecondary">
                      No Purchase Order is linked to the options this Package charges, so none is added to the PDF.
                    </Typography>
                  )}
                  {orderPlan?.orders.map((order) => (
                    <Stack key={order.documentId} direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography variant="body2" sx={{ fontWeight: 750, overflowWrap: 'anywhere' }}>
                          {order.file?.name ?? 'The PDF of this Purchase Order is not available'}
                        </Typography>
                        <Typography variant="caption" color="textSecondary">
                          Backs {describeOrderOptions(order)}
                        </Typography>
                      </Box>
                      {order.file && (
                        <Button
                          size="small"
                          variant="outlined"
                          startIcon={orderBusy === order.documentId ? <CircularProgress size={16} /> : <VisibilityRoundedIcon />}
                          disabled={busy}
                          onClick={() => previewOrder(order)}
                        >
                          Preview
                        </Button>
                      )}
                    </Stack>
                  ))}
                </Stack>
                )}
              </DocumentCard>
            )}

            {generated && (isTestPackage || generated.isTestInvoice) && (
              <Alert
                severity="warning"
                ref={submissionRef}
                action={(
                  <Button
                    color="inherit"
                    size="small"
                    onClick={() => saveToDisk(
                      new Blob([generated.bytes], { type: 'application/pdf' }),
                      generated.fileName,
                    )}
                  >
                    Download to review
                  </Button>
                )}
              >
                <strong>This Package was invoiced in QuickBooks Test, so it cannot be sent to the Builder.</strong>
                {' '}Move it back to Production from the Package page first. Nothing was submitted.
              </Alert>
            )}

            {generated && !isTestPackage && !generated.isTestInvoice && (
              <PackageSubmissionPanel
                anchorRef={submissionRef}
                method={submission.method}
                destination={submission.destination}
                submissions={submissions}
                onSent={onSent}
                bundle={generated}
                packageRecord={packageRecord}
                job={job}
                scope={emailScope}
                scopeLoading={isChangeOrderPackage && changeOrderLines.loading}
                onDownload={() => saveToDisk(
                  new Blob([generated.bytes], { type: 'application/pdf' }),
                  generated.fileName,
                )}
              />
            )}
          </Stack>

          <Paper
            variant="outlined"
            sx={{ p: 2.5, borderRadius: 2, position: { lg: 'sticky' }, top: { lg: 0 } }}
          >
            <Typography variant="subtitle1" sx={{ fontWeight: 850 }}>Package PDF</Typography>
            <Typography variant="body2" color="textSecondary" sx={{ mb: 1.5 }}>
              {isChangeOrderPackage
                ? 'One file, joined in this order. The Release is also saved to the Package; the POs stay with the Job.'
                : `One file, joined in this order. The Release and the Payment Schedule that go in are also saved to the Package${showOrdersCard ? '; the Purchase Orders stay with the Job' : ''}.`}
            </Typography>
            <Stack spacing={1.25}>
              {summaryRows.map((row, index) => (
                <Stack key={row.title} direction="row" spacing={1.25} sx={{ alignItems: 'center' }}>
                  {STATUS_ICONS[row.status.tone] ?? STATUS_ICONS.default}
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography variant="body2" sx={{ fontWeight: 750 }}>
                      {index + 1}. {row.title}
                    </Typography>
                    <Typography variant="caption" color="textSecondary">{row.note}</Typography>
                  </Box>
                </Stack>
              ))}
            </Stack>
            <Typography
              variant="caption"
              color="textSecondary"
              sx={{ display: 'block', mt: 2, overflowWrap: 'anywhere' }}
            >
              File name: {nameBundle()}
            </Typography>
            {movesToAwaitingPaymentOnGenerate(packageRecord, { isTestInvoice: isTestPackage }) && (
              <Typography variant="caption" color="textSecondary" sx={{ display: 'block', mt: 0.5 }}>
                Generating the Package moves it to Awaiting payment.
              </Typography>
            )}
            {submissions.length > 0 && (
              <Alert severity="success" icon={<TaskAltRoundedIcon />} sx={{ mt: 2 }}>
                {describeSentPackage(submissions)}
              </Alert>
            )}

            {!anythingIncluded && (
              <Alert severity="info" sx={{ mt: 2 }}>
                Every document is left out. Tick at least one to generate the PDF.
              </Alert>
            )}
            {useRelease && !release.loading && !release.canGenerate && !busy && (
              <Alert severity="info" sx={{ mt: 2 }}>
                The Package can be generated when the Release is ready. Fix it, or leave it out of the PDF.
              </Alert>
            )}
            {useSchedule && !schedule.loading && !schedule.canGenerate && !busy
              && (!useRelease || release.canGenerate) && (
              <Alert severity="info" sx={{ mt: 2 }}>
                The Package can be generated when the Payment Schedule is ready (and its
                differences are checked, if it lists any). Fix it, or leave it out of the PDF.
              </Alert>
            )}
            {willCreateInvoice && !invoiceDraft.canCreate && !invoiceDraft.result && !invoiceDraft.loading && !busy && (
              <Alert severity="info" sx={{ mt: 2 }}>
                The Package can be generated when the invoice is ready: its number is free and, in
                Production, the confirmation under Invoice is ticked.
                {invoiceDraft.review !== null && !invoiceDraft.reviewed && ' What does not match KB Home has to be ticked there too.'}
                {' '}Fix it, or leave the invoice out.
              </Alert>
            )}
          </Paper>
        </Box>
      </DialogContent>

      <GeneratePackageStatus
        steps={showProgress ? progressSteps : null}
        completed={completedSteps}
        active={activeSteps}
        error={error}
        onCloseError={() => setError(null)}
        result={doneText}
        onCloseResult={() => setDone(null)}
      />

      <DialogActions sx={{ px: 3, py: 1.5, borderTop: 1, borderColor: 'divider' }}>
        <Box sx={{ mr: 'auto' }}>
          <Button
            startIcon={step === 'previewing' ? <CircularProgress size={16} /> : <VisibilityRoundedIcon />}
            disabled={!canGenerate}
            onClick={showPreview}
          >
            {step === 'previewing' ? 'Building preview…' : 'Preview package'}
          </Button>
        </Box>
        <Button onClick={onClose} disabled={busy}>Close</Button>
        <Button
          variant="contained"
          disableElevation
          startIcon={step ? <CircularProgress size={18} color="inherit" /> : <DownloadRoundedIcon />}
          disabled={!canGenerate}
          onClick={generate}
        >
          {step ? STEP_LABELS[step] : 'Generate package (PDF)'}
        </Button>
      </DialogActions>

      {preview && (
        <PdfPreviewDialog
          title="Package"
          subtitle={preview.fileName}
          bytes={preview.bytes}
          statusNote={willCreateInvoice
            ? 'nothing has been saved yet, and the invoice is not in it: it is created when you generate'
            : undefined}
          confirmLabel="Generate package"
          onConfirm={() => {
            setPreview(null)
            generate()
          }}
          onClose={() => setPreview(null)}
        />
      )}

      {orderPreview && (
        <PdfPreviewDialog
          title="Purchase Order"
          subtitle={orderPreview.fileName}
          bytes={orderPreview.bytes}
          onClose={() => setOrderPreview(null)}
        />
      )}

      {invoicePreview && (
        <PdfPreviewDialog
          title="Invoice"
          subtitle={invoicePreview.fileName}
          statusNote="saved on this Package"
          bytes={invoicePreview.bytes}
          onClose={() => setInvoicePreview(null)}
        />
      )}

      {differenceOpen && (
        <InvoiceDifferenceDialog
          record={packageRecord}
          submissions={submissions}
          onClose={() => setDifferenceOpen(false)}
          onChanged={handleDifferenceChanged}
        />
      )}
    </Dialog>
  )
}
