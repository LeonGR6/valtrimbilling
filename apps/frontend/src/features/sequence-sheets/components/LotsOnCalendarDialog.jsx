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

const isMany = (lots) => lots.includes(',')

function Events({ title, events }) {
  return (
    <Box>
      <Typography variant="body2">{title}</Typography>
      <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
        {events.map((event, index) => <li key={index}><Typography variant="body2">{event}</Typography></li>)}
      </Box>
    </Box>
  )
}

/** Before the Lots of a scheduled Phase change: which events they leave or join, and what stays. */
export default function LotsOnCalendarDialog({ onCalendar, onClose, onConfirm }) {
  const [saving, setSaving] = useState(false)
  const { removed, added, cancelsActivity } = onCalendar
  const title = !added
    ? `Remove ${removed.lots} from the Calendar too?`
    : !removed ? `Add ${added.lots} to the Calendar too?` : 'Change the Calendar too?'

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
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <Stack spacing={1.5}>
          {removed && <Events title={`${removed.lots} ${isMany(removed.lots) ? 'leave' : 'leaves'} these events:`} events={removed.events} />}
          {added && <Events title={`This Phase is already scheduled. ${added.lots} ${isMany(added.lots) ? 'join' : 'joins'} its events:`} events={added.events} />}
          <Typography variant="body2" color="textSecondary">
            {cancelsActivity
              ? 'An activity that is left without Lots is deleted from the Calendar.'
              : added ? 'The dates and notes do not change. To give a Lot another date, divide the dates in the Calendar.'
                : 'The other Lots keep these dates and notes.'}
          </Typography>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose} disabled={saving}>Keep editing</Button>
        <Button
          color={removed && !added ? 'error' : 'primary'}
          variant="contained"
          disableElevation
          disabled={saving}
          onClick={confirm}
          startIcon={saving ? <CircularProgress size={16} color="inherit" /> : undefined}
        >
          {saving ? 'Saving…' : removed && !added ? 'Remove and save' : removed ? 'Change and save' : 'Add and save'}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
