import { Alert, Button } from '@mui/material'

// What changed since a Close request, Move visit or Cancel visit window opened (findings H-08
// and H-15, 14 Dec 2026), from changedSinceOpened. The window stays open with what was typed and
// cannot save until the coordinator uses the latest version, when there is one to use.
export default function OpenedVersionAlert({ change, onUseLatest }) {
  if (!change) return null
  return (
    <Alert severity="warning" variant="outlined"
      action={change.canUseLatest
        ? <Button color="inherit" size="small" onClick={onUseLatest}>Use latest version</Button>
        : undefined}>
      {change.message}{' '}
      {change.canUseLatest
        ? 'Check its latest version before saving; what you typed stays.'
        : 'Nothing can be saved from this window: close it.'}
    </Alert>
  )
}
