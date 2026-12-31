import { useState } from 'react'
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
} from '@mui/material'

// The address of one Lot, in one line. Leaving it empty clears it; the next Hyphen order of the Lot
// may then fill it again.
export default function LotAddressDialog({ lot, onClose, onSave }) {
  const [address, setAddress] = useState(lot.address?.text ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  const isEmpty = !address.trim()

  const save = async (event) => {
    event.preventDefault()
    setSaving(true)
    setError(null)
    try {
      await onSave(address)
    } catch (saveError) {
      setError(saveError.message)
      setSaving(false)
    }
  }

  return (
    <Dialog open onClose={saving ? undefined : onClose} fullWidth maxWidth="sm">
      <form onSubmit={save} noValidate>
        <DialogTitle>Address of Lot {lot.lotNumber}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            {lot.address?.source === 'HYPHEN' && (
              <Alert severity="info">
                This address came from a Hyphen order. Saving it here keeps your version: Hyphen will not
                overwrite it.
              </Alert>
            )}
            {error && <Alert severity="error">{error}</Alert>}
            <TextField
              label="Address"
              placeholder="Street, city, state ZIP"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              helperText="One line. Leave it empty to remove the address."
              slotProps={{ htmlInput: { maxLength: 300 } }}
              autoFocus
              fullWidth
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={saving} color="inherit">Cancel</Button>
          <Button type="submit" variant="contained" disableElevation disabled={saving || (isEmpty && !lot.address)}>
            {isEmpty && lot.address ? 'Remove address' : 'Save address'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}
