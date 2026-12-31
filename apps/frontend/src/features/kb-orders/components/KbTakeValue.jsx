import { useState } from 'react'
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material'
import { useToast } from '../../../components/common/Toasts'

import { takeKbHouseValue } from '../services/kbOrdersRepository.js'

const FIELD = {
  address: { name: 'address', note: null },
  elevation: { name: 'Elevation', note: 'Packages already created keep the Elevation they have.' },
}

/**
 * "Use KB Home's", for an address or an Elevation that is not the same. It takes the place of what somebody wrote, so both
 * are shown before. Nothing for an Elevation that is part of the Plan: there, the Plan is what may be wrong.
 */
export default function KbTakeValue({ target, field, value, onDone }) {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  if (value?.state !== 'DIFFERENT' || value.ofPlan) return null
  const { name, note } = FIELD[field]

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await takeKbHouseValue(target, field, value)
      toast(`Lot ${target.lotKey}: ${name} saved from KB Home.`)
      setOpen(false)
      onDone()
    } catch (saveError) {
      setError(saveError.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    // The row under it opens the Lot.
    <Box component="span" onClick={(event) => event.stopPropagation()}>
      <Button size="small" variant="outlined" onClick={() => { setError(null); setOpen(true) }} sx={{ mt: 0.5, py: 0.25 }} aria-label={`Use the ${name} of KB Home, Lot ${target.lotKey}`}>
        Use KB Home’s
      </Button>
      <Dialog open={open} onClose={saving ? undefined : () => setOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Use the {name} of KB Home in Lot {target.lotKey}?</DialogTitle>
        <DialogContent>
          <Box component="dl" sx={{ m: 0 }}>
            <Typography component="dt" variant="caption" color="textSecondary">Valtrim has now</Typography>
            <Typography component="dd" sx={{ m: 0, mb: 1.5, textDecoration: 'line-through' }}>{value.valtrim}</Typography>
            <Typography component="dt" variant="caption" color="textSecondary">It will be</Typography>
            <Typography component="dd" sx={{ m: 0, fontWeight: 700 }}>{value.kb}</Typography>
          </Box>
          {note && <Typography variant="body2" color="textSecondary" sx={{ mt: 1.5 }}>{note}</Typography>}
          {error && <Alert severity="error" sx={{ mt: 1.5 }}>{error}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
          <Button variant="contained" onClick={save} disabled={saving}>Use {value.kb.length <= 20 ? value.kb : `this ${name}`}</Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}
