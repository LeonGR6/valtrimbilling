import { Link as RouterLink } from 'react-router-dom'
import { Alert, Box, Button, Paper, Skeleton, Stack, Typography } from '@mui/material'
import UploadFileRoundedIcon from '@mui/icons-material/UploadFileRounded'

import { CatalogEmptyState } from '../../../components/common/CatalogPage'
import { openOrderCount } from '../utils/poImport.js'

// Where "Choose their Job" takes the person.
const WAITING_ID = 'po-waiting-for-a-job'

function Section({ id, title, hint, children }) {
  return (
    <Box component="section" id={id} aria-label={title} sx={{ scrollMarginTop: 16 }}>
      <Typography variant="subtitle2" component="h2" sx={{ fontWeight: 700 }}>{title}</Typography>
      {hint && <Typography variant="caption" color="textSecondary" component="p" sx={{ m: 0 }}>{hint}</Typography>}
      <Stack spacing={1.5} sx={{ mt: 1.25 }}>{children}</Stack>
    </Box>
  )
}

/**
 * The "To create" section of the Extras / COs: every builder PO already uploaded whose Extra / CO is not created
 * yet. The PDFs that wait for their Job come first, then the ones with orders to review, to finish in the form or
 * to create as a Draft. `items` are those PDFs (`pendingPoItems`), `card(item)` draws one as the upload page does
 * (`usePoImportCards`), with the same buttons. `hyphen` is the part of the Hyphen orders, first, and
 * `hyphenPending` how many of its Extras / COs are not created yet.
 */
export default function PendingPoOrders({ items, card, loading, error, onRetry, hyphen = null, hyphenPending = 0 }) {
  const waiting = items.filter((item) => !item.jobId)
  const toReview = items.filter((item) => item.jobId)
  const orders = toReview.reduce((sum, item) => sum + openOrderCount(item), 0)

  return (
    <Stack spacing={3} sx={{ maxWidth: 1040 }}>
      {hyphen}
      {error && (
        <Alert severity="error" action={<Button color="inherit" size="small" onClick={onRetry}>Retry</Button>}>
          {error}
        </Alert>
      )}
      {loading && items.length === 0 && <Skeleton variant="rounded" height={120} />}

      {waiting.length > 0 && (
        <Alert
          severity="warning"
          action={(
            <Button
              color="inherit"
              size="small"
              onClick={() => document.getElementById(WAITING_ID)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            >
              Choose {waiting.length === 1 ? 'its' : 'their'} Job
            </Button>
          )}
        >
          {waiting.length === 1
            ? 'A PO you uploaded is waiting for its Job: its Extra / CO is not created yet.'
            : `${waiting.length} POs you uploaded are waiting for their Job: their Extras / COs are not created yet.`}
        </Alert>
      )}

      {!loading && !error && items.length === 0 && hyphenPending === 0 && (
        <Paper variant="outlined" sx={{ borderRadius: 2 }}>
          <CatalogEmptyState
            title="Nothing to create"
            description="Every builder's PO uploaded already has its Extra / CO."
            action={(
              <Button component={RouterLink} to="/change-orders/from-po" variant="outlined" size="small" startIcon={<UploadFileRoundedIcon />}>
                Upload PO
              </Button>
            )}
          />
        </Paper>
      )}

      {waiting.length > 0 && (
        <Section
          id={WAITING_ID}
          title={`Waiting for a Job (${waiting.length})`}
          hint="Already read and kept. Choose the Job and its Drafts are created."
        >
          {waiting.map(card)}
        </Section>
      )}

      {toReview.length > 0 && (
        <Section
          title={`To review (${orders} ${orders === 1 ? 'order' : 'orders'})`}
          hint="Orders read from the PDF whose Extra / CO is not created yet: create the Draft, or finish it in the form."
        >
          {toReview.map(card)}
        </Section>
      )}
    </Stack>
  )
}
