import { useEffect, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import { Box, Button, Chip, Link, Paper, Stack, Typography } from '@mui/material'
import ReceiptLongRoundedIcon from '@mui/icons-material/ReceiptLongRounded'

import { useAuth } from '../../auth/context/useAuth.js'
import { canOpenPage } from '../../auth/authorization/roleAccess.js'
import { useDrawInvoicePackages } from '../../draw-invoice/context/useDrawInvoicePackages.js'
import { usePackageSubmissions } from '../../draw-invoice/hooks/usePackageSubmissions.js'
import { describeSentPackage } from '../../draw-invoice/services/packageSubmissionRecord.js'
import { quickbooksTableStatusView } from '../../draw-invoice/services/quickbooksRecord.js'
import { formatDate } from '../../draw-invoice/utils/drawInvoiceFormatters.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { listPackageReleases } from '../../release-templates/services/packageReleaseRepository.js'
import { changeOrderPackagePath, changeOrderPackageStage, isInvoiced } from '../utils/packageOrders.js'

function Fact({ label, children }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography component="dt" variant="caption" color="textSecondary">{label}</Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0, fontWeight: 600, overflowWrap: 'anywhere' }}>
        {children}
      </Typography>
    </Box>
  )
}

/**
 * The invoice of an Extra / CO, on its page: the Package of Draw & Invoice that carries it, where it stands in
 * QuickBooks, its PDF and whether it was sent. It reads that same Package, so both pages always say the same.
 */
export default function ChangeOrderInvoiceCard({ order }) {
  const { profile } = useAuth()
  const { jobs } = useJobs()
  const { drawInvoicePackages } = useDrawInvoicePackages()
  const packageId = order.invoicePackageId
  const record = drawInvoicePackages.find((item) => item.id === packageId) ?? null
  const { submissions } = usePackageSubmissions(packageId)
  const [release, setRelease] = useState(null)

  useEffect(() => {
    let cancelled = false
    listPackageReleases(packageId)
      .then(([newest]) => { if (!cancelled) setRelease(newest ?? null) })
      // Only informs: without it the card says the PDF is not generated.
      .catch(() => {})
    return () => { cancelled = true }
  }, [packageId])

  // The Packages are still loading.
  if (!record) return null

  const invoiced = isInvoiced({
    ...order,
    invoiceQuickbooksStatus: record.quickbooksStatus,
    invoiceQuickbooksEnvironment: record.quickbooksEnvironment,
    invoiceWorkflowStatus: record.status,
  })
  const quickbooks = quickbooksTableStatusView(record)
  const stage = changeOrderPackageStage({
    ...order,
    invoiceQuickbooksStatus: record.quickbooksStatus,
    packageRelease: release ? { label: release.label, completedAt: release.completedAt } : null,
  }, { formatDate })
  const path = canOpenPage(profile?.roles, 'drawInvoice')
    ? changeOrderPackagePath(order, jobs, { packageId, phaseId: record.phaseId })
    : ''

  return (
    <Paper variant="outlined" component="section" aria-label="Invoice" sx={{ p: 2.5, borderRadius: 2 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 700 }}>Invoice</Typography>
        <Chip
          size="small"
          variant="outlined"
          color={invoiced ? 'success' : 'warning'}
          label={invoiced ? 'Invoiced' : 'Not invoiced yet'}
        />
      </Stack>
      <Box component="dl" sx={{ m: 0, mt: 1.5, display: 'grid', gap: 1.25 }}>
        <Fact label="Package">
          {path
            ? <Link component={RouterLink} to={path} sx={{ fontWeight: 700 }}>{record.packageNumber}</Link>
            : record.packageNumber}
        </Fact>
        {quickbooks && (
          <Fact label="QuickBooks">
            {quickbooks.status}
            {quickbooks.detail && (
              <Typography component="span" variant="body2" color="textSecondary"> · {quickbooks.detail}</Typography>
            )}
          </Fact>
        )}
        <Fact label="Package PDF">{stage?.stage === 'GENERATED' ? stage.detail : 'Not generated'}</Fact>
        <Fact label="Email to the Builder">{describeSentPackage(submissions) || 'Not sent from the app'}</Fact>
      </Box>
      <Typography variant="caption" color="textSecondary" component="p" sx={{ mt: 1.5, mb: 0 }}>
        The same invoice, PDF and emails as that Package of Draw & Invoice.
        {order.status === 'APPROVED' && ` To cancel this Extra / CO or move it back to Draft, ${invoiced ? 'void the invoice and ' : ''}cancel the Package first.`}
      </Typography>
      {path && (
        <Button
          component={RouterLink}
          to={path}
          size="small"
          variant="outlined"
          startIcon={<ReceiptLongRoundedIcon />}
          sx={{ mt: 1.5 }}
        >
          Open the Package
        </Button>
      )}
    </Paper>
  )
}
