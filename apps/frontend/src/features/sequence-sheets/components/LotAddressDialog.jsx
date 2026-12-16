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

// The street address of one Lot. Leaving every field empty clears it; the next Hyphen order of the
// Lot may then fill it again.
export default function LotAddressDialog({ lot, onClose, onSave }) {
  const [form, setForm] = useState(() => ({
    street: lot.address?.street ?? '',
    city: lot.address?.city ?? '',
    state: lot.address?.state ?? '',
    postalCode: lot.address?.postalCode ?? '',
  }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  const isEmpty = !form.street.trim() && !form.city.trim() && !form.state.trim() && !form.postalCode.trim()
  const missingStreet = !isEmpty && !form.street.trim()
  const change = (field) => (event) => setForm((current) => ({ ...current, [field]: event.target.value }))

  const save = async (event) => {
    event.preventDefault()
    if (missingStreet) return
    setSaving(true)
    setError(null)
    try {
      await onSave(form)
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
              label="Street"
              value={form.street}
              onChange={change('street')}
              error={missingStreet}
              helperText={missingStreet ? 'Enter the street, or clear every field to remove the address.' : ' '}
              inputProps={{ maxLength: 200 }}
              autoFocus
              fullWidth
            />
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
              <TextField
                label="City"
                value={form.city}
                onChange={change('city')}
                inputProps={{ maxLength: 100 }}
                fullWidth
              />
              <TextField
                label="State"
                value={form.state}
                onChange={change('state')}
                inputProps={{ maxLength: 40 }}
                sx={{ width: { sm: 120 } }}
              />
              <TextField
                label="ZIP"
                value={form.postalCode}
                onChange={change('postalCode')}
                inputProps={{ maxLength: 20 }}
                sx={{ width: { sm: 140 } }}
              />
            </Stack>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={saving} color="inherit">Cancel</Button>
          <Button type="submit" variant="contained" disableElevation disabled={saving || missingStreet}>
            {isEmpty && lot.address ? 'Remove address' : 'Save address'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}
