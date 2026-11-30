import { Link as RouterLink } from 'react-router-dom'
import { Alert, Box, Button, Link, Skeleton, Typography } from '@mui/material'
import { formatCurrency } from '../../draw-invoice/utils/drawInvoiceFormatters.js'
import { pluralize } from '../utils/dashboardDates.js'
import SegmentedBar from './SegmentedBar.jsx'

const BUCKETS = [
  { key: 'overdue', label: 'Overdue', color: 'urgency.late' },
  { key: 'dueSoon', label: 'Due this week', color: 'urgency.soon' },
  { key: 'notDue', label: 'Not yet due', color: 'text.disabled' },
  // Not expected, so it only takes a line when there is one.
  { key: 'noDueDate', label: 'No due date', color: 'info.main', onlyWithInvoices: true },
]

/**
 * What is still to collect, the same open invoices as the A/R screen. Until a reading
 * succeeds (`ready`) no amount is shown: a failed one must never look like $0.00.
 */
export default function CollectionSummary({ collection, ready, loading, error, onRetry }) {
  const { pendingBalance, invoiceCount, aging } = collection
  const buckets = BUCKETS.filter(({ key, onlyWithInvoices }) => (
    !onlyWithInvoices || aging[key].count > 0
  ))

  return (
    <Box>
      <Typography variant="h6" component="h2" sx={{ fontWeight: 600 }}>Pending collection</Typography>
      <Typography variant="body2" color="text.secondary">
        {ready
          ? `Unpaid balance of ${pluralize(invoiceCount, 'issued invoice')}`
          : 'Unpaid balance of issued invoices'}
      </Typography>

      {error && !loading && (
        <Alert
          severity="error" sx={{ mt: 2 }}
          action={<Button color="inherit" size="small" onClick={onRetry}>Retry</Button>}
        >
          {ready
            ? 'The balance could not be updated. This is the last one that loaded.'
            : 'The balance could not be loaded.'}
          <Typography variant="caption" component="p">{error}</Typography>
        </Alert>
      )}

      {!ready ? (
        (loading || !error) && <Skeleton variant="rounded" height={104} sx={{ mt: 2 }} />
      ) : (
        <>
          <Typography
            component="p"
            sx={{ fontWeight: 700, fontSize: 38, lineHeight: 1.1, letterSpacing: '-0.025em', mt: 1.75, mb: 1.75 }}
          >
            {formatCurrency(pendingBalance)}
          </Typography>
          <SegmentedBar
            label={buckets.map(({ key, label }) => (
              `${label} ${formatCurrency(aging[key].balance)}`
            )).join('. ')}
            segments={buckets.map(({ key, color }) => ({
              key, color, value: aging[key].balance,
            }))}
          />
          <Box component="ul" sx={{ listStyle: 'none', m: 0, mt: 1.75, p: 0, display: 'grid', gap: 1 }}>
            {buckets.map(({ key, label, color }) => (
              <Box
                component="li" key={key}
                sx={{ display: 'grid', gridTemplateColumns: '10px 1fr auto', gap: 1.25, alignItems: 'baseline' }}
              >
                <Box sx={{ width: 10, height: 10, borderRadius: 0.5, bgcolor: color, alignSelf: 'center' }} />
                <Link component={RouterLink} to="/draw-invoice" underline="hover" color="text.primary" variant="body2">
                  {label}{' '}
                  <Typography component="span" variant="body2" color="text.secondary">
                    {pluralize(aging[key].count, 'invoice')}
                  </Typography>
                </Link>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>{formatCurrency(aging[key].balance)}</Typography>
              </Box>
            ))}
          </Box>
        </>
      )}
    </Box>
  )
}
