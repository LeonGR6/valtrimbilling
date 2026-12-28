import { useState } from 'react'
import {
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
} from '@mui/material'

/** Before a Lot leaves a Phase that is on the Calendar: which events it leaves, and what stays. */
export default function LotsOnCalendarDialog({ onCalendar, onClose, onConfirm }) {
  const [saving, setSaving] = useState(false)
  const { lots, events, cancelsActivity } = onCalendar

  const confirm = async () => {
    setSaving(true)
    try {
      await onConfirm()
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onClose={saving ? undefined : onClose} fullWidth maxWidth="xs">
      <DialogTitle>Remove {lots} from the Calendar too?</DialogTitle>
      <DialogContent>
        <Stack spacing={1.5}>
          <Typography variant="body2">{lots} {lots.includes(',') ? 'are' : 'is'} in these events:</Typography>
          <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
            {events.map((event, index) => <li key={index}><Typography variant="body2">{event}</Typography></li>)}
          </Box>
          <Typography variant="body2" color="textSecondary">
            {cancelsActivity
              ? 'An activity that is left without Lots is deleted from the Calendar.'
              : 'The other Lots keep these dates and notes.'}
          </Typography>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose} disabled={saving}>Keep editing</Button>
        <Button
          color="error"
          variant="contained"
          disableElevation
          disabled={saving}
          onClick={confirm}
          startIcon={saving ? <CircularProgress size={16} color="inherit" /> : undefined}
        >
          {saving ? 'Saving…' : 'Remove and save'}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
