import { Alert, Box, CircularProgress, Stack, Typography } from '@mui/material'

import { formatDateTime, formatLongDate } from '../../draw-invoice/utils/drawInvoiceFormatters.js'
import { describeReopen } from '../services/changeOrderRecord.js'

// An event date ("Dec 12, 2026") or a moment ("Dec 3, 2026, 10:43 AM").
const formatWhen = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(String(value ?? '')) ? formatLongDate(value) : formatDateTime(value))

/** What moving an approved one back to Draft changes, read before asking; the button waits for it. */
export default function ChangeOrderReopenSummary({ preview }) {
  if (preview.loading) {
    return (
      <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', py: 1 }}>
        <CircularProgress size={18} />
        <Typography variant="body2" color="text.secondary">Reading what it changes…</Typography>
      </Stack>
    )
  }
  if (preview.error) return <Alert severity="error">{preview.error}</Alert>

  const { blockers, effects } = describeReopen(preview.data, { formatDate: formatWhen })
  if (blockers.length > 0) {
    return (
      <Alert severity="warning">
        <Typography variant="body2" fontWeight={700} sx={{ mb: 0.5 }}>It cannot go back to Draft yet</Typography>
        <Box component="ul" sx={{ m: 0, pl: 2.25 }}>
          {blockers.map((text) => <li key={text}><Typography variant="body2">{text}</Typography></li>)}
        </Box>
      </Alert>
    )
  }
  return (
    <Box>
      <Typography variant="body2" fontWeight={700} sx={{ mb: 0.5 }}>What changes</Typography>
      <Box component="ul" sx={{ m: 0, pl: 2.25, '& li': { mb: 0.5 } }}>
        {effects.map((text) => (
          <li key={text}><Typography variant="body2" color="text.secondary">{text}</Typography></li>
        ))}
      </Box>
    </Box>
  )
}
