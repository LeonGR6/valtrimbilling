import {
  Alert, Button, CircularProgress, Dialog, DialogActions, DialogContent, Stack, Typography,
} from '@mui/material'

// Shown while an opened request is read in full: the list has no email body, PDF text or
// analysis (M8, 7 Dec 2026). It usually lasts about a second.
export default function RequestDetailLoading({ request, error, onRetry, onClose }) {
  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth aria-labelledby="request-detail-loading-title">
      <DialogContent>
        {error ? (
          <Alert severity="error" sx={{ alignItems: 'center' }}>
            <span id="request-detail-loading-title">{request.requestNumber} could not be opened. {error}</span>
          </Alert>
        ) : (
          <Stack direction="row" spacing={2} sx={{ alignItems: 'center', py: 1 }} role="status">
            <CircularProgress size={24} aria-hidden="true" />
            <Typography id="request-detail-loading-title">Opening {request.requestNumber}…</Typography>
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        {error && <Button onClick={onRetry}>Try again</Button>}
        <Button onClick={onClose}>{error ? 'Close' : 'Cancel'}</Button>
      </DialogActions>
    </Dialog>
  )
}
