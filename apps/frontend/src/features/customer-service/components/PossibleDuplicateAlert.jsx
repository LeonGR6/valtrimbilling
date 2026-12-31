import { useState } from 'react'
import { Alert, Box, Button, Stack, Typography } from '@mui/material'
import { useToast } from '../../../components/common/Toasts'
import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import { canCloseRequest } from '../utils/customerServiceVisitChanges.js'
import { duplicateReasonLabels } from '../utils/possibleDuplicates.js'
import { effectiveRequestWorkflowStage, requestWorkflowStages } from '../utils/requestInbox.js'

// The newer request of a pair is the one closed as the duplicate.
function isNewerThan(request, other) {
  const created = String(request.createdAt ?? '')
  const otherCreated = String(other.createdAt ?? '')
  return created === otherCreated ? Number(request.id) > Number(other.id) : created > otherCreated
}

// Possible duplicate warning (plan v2 step 1.1, decision D5, 2 Dec 2026). It only warns.
// - On a saved request: View the other one, close this one as its duplicate (only the newer
//   request of the pair, while it can still close), or mark the pair Not a duplicate.
// - On a New request draft: the open requests that match, before it is saved.
export default function PossibleDuplicateAlert({ request = null, draft = null, onViewRequest, onCloseAsDuplicate, sx }) {
  const toast = useToast()
  const { possibleDuplicates, findPossibleDuplicates, markNotDuplicate } = useCustomerServicePrototype()
  const [savingId, setSavingId] = useState(null)
  const [error, setError] = useState('')
  const matches = draft ? findPossibleDuplicates(draft) : possibleDuplicates.get(request?.id) ?? []
  if (!matches.length) return null

  const markPair = async (other) => {
    setSavingId(other.id)
    setError('')
    try {
      await markNotDuplicate(request.id, other.id)
      toast(`${request.requestNumber} and ${other.requestNumber} are not duplicates: saved.`)
    } catch (markError) {
      setError(markError.message)
    } finally {
      setSavingId(null)
    }
  }

  return (
    <Alert severity="warning" variant="outlined" sx={{ '& .MuiAlert-message': { flex: 1, minWidth: 0 }, ...sx }}>
      <Typography variant="body2" sx={{ fontWeight: 700 }}>
        {matches.length === 1 ? 'Possible duplicate' : `${matches.length} possible duplicates`}
      </Typography>
      <Typography variant="body2">
        {draft
          ? 'An open request may be the same case. Check it before creating this one; you can still save.'
          : 'Check the other request. If it is the same case, close the newer one as a duplicate; if not, mark it Not a duplicate.'}
      </Typography>
      <Box component="ul" sx={{ my: 0.5, pl: 2.5 }}>
        {matches.map(({ request: other, reasons }) => (
          <Box component="li" key={other.id}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={0.5}
              sx={{ alignItems: { sm: 'center' }, justifyContent: 'space-between' }}>
              <Typography variant="body2">
                <Box component="strong">{other.requestNumber}</Box>
                {[other.contactName, requestWorkflowStages[effectiveRequestWorkflowStage(other)]?.label]
                  .filter(Boolean).map((part) => ` · ${part}`).join('')}
                {` · ${reasons.map((reason) => duplicateReasonLabels[reason]).join(', ')}`}
              </Typography>
              {!draft && (
                <Stack direction="row" spacing={0.5} sx={{ flexShrink: 0 }}>
                  {onViewRequest && <Button size="small" onClick={() => onViewRequest(other)}>View</Button>}
                  {onCloseAsDuplicate && canCloseRequest(request) && isNewerThan(request, other) && (
                    <Button size="small" color="error" onClick={() => onCloseAsDuplicate(request, other)}>
                      Close as duplicate
                    </Button>
                  )}
                  <Button size="small" color="inherit" disabled={savingId != null} onClick={() => markPair(other)}>
                    {savingId === other.id ? 'Saving…' : 'Not a duplicate'}
                  </Button>
                </Stack>
              )}
            </Stack>
          </Box>
        ))}
      </Box>
      {error && <Typography variant="body2" color="error">{error}</Typography>}
    </Alert>
  )
}
