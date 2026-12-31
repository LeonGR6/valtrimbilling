import { useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import { Alert, Box, Button, Link, Stack } from '@mui/material'
import { useToast } from '../../../components/common/Toasts'
import { formatUsd } from '../../../utils/format.js'
import { formatDate } from '../../draw-invoice/utils/drawInvoiceFormatters.js'
import { jobDrawInvoicePath } from '../../jobs/utils/jobRoutes.js'
import { describeChange, packagesLead } from '../services/hyphenChanges.js'

/**
 * Orders the builder changed or cancelled that are already scheduled ('calendar') or on a Package ('billing'), one
 * sentence each. Nothing is changed from here: the person decides and marks it as seen. From `useHyphenChanges`.
 */
export default function HyphenChanges({ area, changes, error = '', markSeen }) {
  const toast = useToast()
  const [busyKey, setBusyKey] = useState(null)
  const [failure, setFailure] = useState('')
  if (changes.length === 0 && !error && !failure) return null

  const see = async (change) => {
    setBusyKey(change.key)
    setFailure('')
    try {
      await markSeen(change)
      toast(`Lot ${change.lotNumber}: change marked as seen.`)
    } catch (seenError) {
      setFailure(seenError.message)
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <Stack spacing={1} role="region" aria-label="Changes from Hyphen">
      {(error || failure) && <Alert severity="info">{error || failure}</Alert>}
      {changes.map((change) => (
        <Alert
          key={change.key}
          severity={change.cancelled ? 'error' : 'warning'}
          action={<Button color="inherit" size="small" disabled={busyKey !== null} onClick={() => see(change)}>Mark as seen</Button>}
        >
          <strong>Job {change.jobCode} · {change.community}, Lot {change.lotNumber}.</strong>{' '}
          {describeChange(change, formatUsd)}{' '}
          {area === 'calendar' ? (
            <>Its {change.eventType} is scheduled for {change.dates.map(formatDate).join(' and ')}.</>
          ) : (
            <Box component="span">
              {packagesLead(change)}{' '}
              {change.packages.map((entry, index) => (
                <span key={entry.id}>
                  {index > 0 && ', '}
                  <Link component={RouterLink} to={jobDrawInvoicePath(change.builderId, change.jobId, entry.phaseId, entry.id)} color="inherit">
                    {entry.number}
                  </Link>
                </span>
              ))}.
            </Box>
          )}
        </Alert>
      ))}
    </Stack>
  )
}
