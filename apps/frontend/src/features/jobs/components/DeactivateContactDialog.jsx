import { useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import { chosenReplacements } from '../utils/contactJobs.js'

const SHOWN_JOBS = 8

function Part({ part, value, onChange, addHint }) {
  const more = part.jobs.length - SHOWN_JOBS
  return (
    <Box>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        {part.label} of {part.jobs.length} active {part.jobs.length === 1 ? 'Job' : 'Jobs'}
      </Typography>
      <Typography variant="body2" color="textSecondary" sx={{ mb: 1.5 }}>
        {part.jobs.slice(0, SHOWN_JOBS).map((job) => `${job.code} ${job.community}`).join(', ')}
        {more > 0 ? ` and ${more} more` : ''}
      </Typography>
      {part.candidates.length === 0 && !part.optional ? (
        <Alert severity="warning">{addHint}</Alert>
      ) : (
        <TextField
          select
          fullWidth
          size="small"
          label={`New ${part.label}`}
          value={value ?? ''}
          onChange={(event) => onChange(event.target.value)}
        >
          {part.candidates.map((person) => <MenuItem key={person.id} value={String(person.id)}>{person.name}</MenuItem>)}
          {part.optional && <MenuItem value="NONE"><em>Leave them without one</em></MenuItem>}
        </TextField>
      )}
    </Box>
  )
}

/**
 * Deactivates a contact. When it has a part in active Jobs, those Jobs need someone else first: the
 * Jobs are listed and a new person is chosen for each part. `parts` come from contactJobs.js.
 */
export default function DeactivateContactDialog({ name, parts, note, addHint, submitting, onClose, onConfirm }) {
  const [chosen, setChosen] = useState({})
  const replacements = chosenReplacements(parts, chosen)
  const inUse = parts.length > 0

  return (
    <Dialog open onClose={submitting ? undefined : onClose} fullWidth maxWidth={inUse ? 'sm' : 'xs'}>
      <DialogTitle>{inUse ? `Who takes the Jobs of ${name}?` : 'Deactivate contact?'}</DialogTitle>
      <DialogContent>
        <Stack spacing={3}>
          <Typography variant="body2" color="textSecondary">
            {inUse
              ? 'A Job cannot be edited or scheduled with an inactive contact. The Jobs and their Calendar events move to the person you choose. To give some of them to someone else, edit those Jobs first.'
              : note}
          </Typography>
          {parts.map((part) => (
            <Part
              key={part.type}
              part={part}
              value={chosen[part.type]}
              addHint={addHint}
              onChange={(value) => setChosen((current) => ({ ...current, [part.type]: value }))}
            />
          ))}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" disabled={submitting} onClick={onClose}>Cancel</Button>
        <Button
          color="error"
          variant="contained"
          disableElevation
          disabled={submitting || !replacements}
          onClick={() => onConfirm(replacements)}
        >
          {submitting ? 'Saving…' : inUse ? 'Move Jobs and deactivate' : 'Deactivate contact'}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
