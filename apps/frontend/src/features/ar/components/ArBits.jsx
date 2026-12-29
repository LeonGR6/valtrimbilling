import { useState } from 'react'
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, TextField, Typography,
} from '@mui/material'

import { formatUsd } from '../../../utils/format.js'
import { PART_STATE } from '../services/arRecord.js'

/** Cents as money; a dash for nothing, so what matters stands out. */
export function Money({ cents, color, strong = false, dash = true }) {
  const none = dash && cents === 0
  return (
    <Box component="span" sx={{ color: none ? 'text.disabled' : color, fontWeight: strong && !none ? 700 : undefined, whiteSpace: 'nowrap' }}>
      {none ? '—' : formatUsd(cents / 100)}
    </Box>
  )
}

/** What came short (red) or over (amber, with its word). */
export function Difference({ cents }) {
  if (cents >= 0) return <Money cents={cents} color="error.main" strong />
  return <Box component="span" sx={{ color: 'warning.dark', fontWeight: 700, whiteSpace: 'nowrap' }}>{formatUsd(-cents / 100)} over</Box>
}

export function StateChip({ state }) {
  const { label, color } = PART_STATE[state]
  return <Chip size="small" label={label} color={color} variant={color === 'default' ? 'outlined' : 'filled'} />
}

export function Figure({ label, children, hint }) {
  return (
    <Box sx={{ minWidth: 118 }}>
      <Typography variant="caption" color="textSecondary" component="div">{label}</Typography>
      <Typography variant="h6" component="div" sx={{ fontVariantNumeric: 'tabular-nums', lineHeight: 1.3 }}>{children}</Typography>
      {hint && <Typography variant="caption" color="textSecondary" component="div">{hint}</Typography>}
    </Box>
  )
}

/** Asks why before something that is kept in the history. `onConfirm(reason)` closes it when it works. */
export function ReasonDialog({ title, children, confirm, color = 'primary', onConfirm, onClose }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await onConfirm(reason.trim())
      onClose()
    } catch (failure) {
      setError(failure.message)
      setBusy(false)
    }
  }
  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="xs" component="form" onSubmit={submit}>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <DialogContentText component="div" sx={{ mb: 2 }}>{children}</DialogContentText>
        <TextField autoFocus fullWidth multiline maxRows={4} label="Reason" value={reason} onChange={(event) => setReason(event.target.value)} slotProps={{ htmlInput: { maxLength: 500 } }} />
        {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button type="submit" variant="contained" color={color} disabled={busy || reason.trim().length < 3} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : null}>{confirm}</Button>
      </DialogActions>
    </Dialog>
  )
}
