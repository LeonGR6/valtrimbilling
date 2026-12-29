import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Backdrop, Button, CircularProgress, Snackbar, Tooltip } from '@mui/material'
import PictureAsPdfOutlinedIcon from '@mui/icons-material/PictureAsPdfOutlined'
import TaskAltRoundedIcon from '@mui/icons-material/TaskAltRounded'

import { useAuth } from '../../auth/context/useAuth.js'
import { DRAW_INVOICE_ROLES, canWork } from '../../auth/authorization/roleAccess.js'
import { useBuilderDrawSchedules } from '../../builder-draw-schedules/context/useBuilderDrawSchedules.js'
import { useDrawInvoicePackages } from '../../draw-invoice/context/useDrawInvoicePackages.js'
import { usePackageSubmissions } from '../../draw-invoice/hooks/usePackageSubmissions.js'
import { canCreateQuickbooksInvoice } from '../../draw-invoice/services/quickbooksRecord.js'
import { formatDate } from '../../draw-invoice/utils/drawInvoiceFormatters.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { listPackageReleases } from '../../release-templates/services/packageReleaseRepository.js'
import { createChangeOrderPackage, undoUnusedChangeOrderPackage } from '../services/changeOrderRepository.js'
import { changeOrderPackageStage, invoiceProblem } from '../utils/packageOrders.js'

const GeneratePackageDialog = lazy(() => import('../../draw-invoice/components/detail/GeneratePackageDialog.jsx'))

/**
 * The Package PDF of an Extra / CO, in its header next to QuickBooks, made right here: the same Generate Package
 * dialog as a Package of Draw & Invoice (Release, invoice, the builder's PO). An approved Extra / CO with no Package
 * yet gets its Package ("CP-") when the button is clicked, and the dialog offers to create and include its QuickBooks
 * invoice. Once the PDF was generated (its Release is saved) the button says so and opens the dialog again.
 * A Package made by the click and left with nothing done when the dialog closes (no invoice, no PDF) is undone, so
 * opening the dialog to look leaves nothing behind. Only Admin, Accounting and Draw & Invoice see it. `size`
 * 'small' fits a row of a list.
 * `onChanged` (the screen around it reads again) runs only once the dialog is closed: a list of the Extras / COs not
 * invoiced yet drops this one as soon as it has its Package, which would take the button and its dialog with it.
 */
export default function ChangeOrderPackageButton({ order, onChanged, startOpen = false, size = 'medium' }) {
  const { profile } = useAuth()
  const { jobs } = useJobs()
  const { jobBillingSetupVersions } = useBuilderDrawSchedules()
  const { drawInvoicePackages, refreshDrawInvoicePackages } = useDrawInvoicePackages()
  // The Package made by the click, until the screen around it reads the Extra / CO again.
  const [createdId, setCreatedId] = useState(null)
  const packageId = order.invoicePackageId ?? createdId
  const [releases, setReleases] = useState({ packageId: null, list: [] })
  const [releaseVersion, setReleaseVersion] = useState(0)
  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  // The Package this button made, while nothing was done on it: undone when the dialog closes.
  const madeHere = useRef(null)
  const record = packageId == null ? null : drawInvoicePackages.find((item) => item.id === packageId) ?? null
  const { submissions, reload: reloadSubmissions } = usePackageSubmissions(record?.id ?? null)

  useEffect(() => {
    if (packageId == null) return undefined
    let cancelled = false
    listPackageReleases(packageId)
      .then((list) => { if (!cancelled) setReleases({ packageId, list }) })
      // Only informs: without the list the button says the PDF is not generated.
      .catch(() => { if (!cancelled) setReleases({ packageId, list: [] }) })
    return () => { cancelled = true }
  }, [packageId, releaseVersion])

  const canGenerate = canWork(profile?.roles, DRAW_INVOICE_ROLES)
  const orderId = order.id

  // Opens the dialog; with no Package yet it is made first.
  const start = useCallback(async () => {
    setError('')
    if (packageId != null) {
      setOpen(true)
      return
    }
    setCreating(true)
    try {
      const made = await createChangeOrderPackage(orderId)
      madeHere.current = made
      setCreatedId(made)
      await refreshDrawInvoicePackages()
      setOpen(true)
    } catch (failure) {
      setError(failure.message)
    } finally {
      setCreating(false)
    }
  }, [orderId, packageId, refreshDrawInvoicePackages])

  // Sent here to generate it: it starts once the Job is known, as if the button was clicked.
  const started = useRef(false)
  const jobKnown = jobs.some((item) => String(item.id) === String(order.jobId))
  const blocked = order.status === 'CANCELLED'
    || (packageId == null && (order.status !== 'APPROVED' || Boolean(invoiceProblem(order))))
  useEffect(() => {
    if (!startOpen || started.current || !jobKnown || !canGenerate || blocked) return
    started.current = true
    start()
  }, [blocked, canGenerate, jobKnown, start, startOpen])

  if (!canGenerate || order.status === 'CANCELLED') return null
  // Before it is invoiced only an approved one can have its Package.
  if (packageId == null && order.status !== 'APPROVED') return null

  const job = jobs.find((item) => String(item.id) === String(order.jobId)) ?? null
  const setup = jobBillingSetupVersions.find((version) => String(version.id) === String(job?.billingSetupVersionId)) ?? null
  const newest = releases.packageId === packageId ? releases.list[0] ?? null : null
  const stage = changeOrderPackageStage({
    ...order,
    invoiceQuickbooksStatus: record?.quickbooksStatus ?? '',
    packageRelease: newest ? { label: newest.label, completedAt: newest.completedAt } : null,
  }, { formatDate })
  const generated = stage?.stage === 'GENERATED'
  // A credit or zero total is not invoiced, so it has no Package.
  const problem = packageId == null ? invoiceProblem(order) : ''

  // While the dialog is open only the Package and its Release are read again, never the screen around it.
  const refresh = async () => {
    await refreshDrawInvoicePackages().catch(() => {})
    setReleaseVersion((value) => value + 1)
  }
  // Something was done on the Package: it stays.
  const keep = () => { madeHere.current = null }

  const close = async () => {
    setOpen(false)
    const made = madeHere.current
    madeHere.current = null
    if (made != null) {
      try {
        // The database keeps it when something was done on it after all.
        if (await undoUnusedChangeOrderPackage(made)) {
          setCreatedId(null)
          setNotice(`Nothing was generated, so no Package was kept for ${order.number}.`)
        }
      } catch (failure) {
        setError(failure.message)
      }
    }
    await refresh()
    await onChanged?.()
  }

  return (
    <>
      <Tooltip
        title={problem || (generated
          ? 'Generate it again or send it'
          : packageId == null
            ? 'Opens the Package of this Extra / CO. Closed with nothing generated, nothing is kept.'
            : stage?.detail ?? '')}
      >
        <span>
          <Button
            variant={generated ? 'outlined' : 'contained'}
            color={generated ? 'success' : 'primary'}
            disableElevation
            size={size}
            disabled={creating || Boolean(problem) || !job}
            startIcon={creating
              ? <CircularProgress size={16} color="inherit" />
              : generated ? <TaskAltRoundedIcon /> : <PictureAsPdfOutlinedIcon />}
            onClick={start}
            sx={{ whiteSpace: { xs: 'normal', sm: 'nowrap' } }}
          >
            {creating ? 'Opening…' : generated ? `Package PDF · ${stage.detail}` : 'Generate package'}
          </Button>
        </span>
      </Tooltip>

      {open && record && job && (
        <Suspense
          fallback={(
            <Backdrop open sx={{ zIndex: 'modal' }}>
              <CircularProgress color="inherit" />
            </Backdrop>
          )}
        >
          <GeneratePackageDialog
            packageRecord={record}
            job={job}
            packages={drawInvoicePackages}
            canCreateInvoice={canCreateQuickbooksInvoice(record, profile?.roles)}
            onInvoiceCreated={() => {
              keep()
              refresh()
            }}
            submission={{
              method: setup?.submissionMethod ?? 'PORTAL',
              destination: setup?.submissionDestination ?? '',
            }}
            submissions={submissions}
            onSent={() => {
              keep()
              reloadSubmissions()
              refresh()
            }}
            onGenerated={() => {
              keep()
              refresh()
            }}
            onClose={close}
          />
        </Suspense>
      )}

      <Snackbar
        open={Boolean(error)}
        autoHideDuration={8000}
        onClose={() => setError('')}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      >
        <Alert severity="error" variant="filled" onClose={() => setError('')}>{error}</Alert>
      </Snackbar>
      <Snackbar
        open={Boolean(notice)}
        autoHideDuration={6000}
        onClose={() => setNotice('')}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      >
        <Alert severity="info" variant="filled" onClose={() => setNotice('')}>{notice}</Alert>
      </Snackbar>
    </>
  )
}
