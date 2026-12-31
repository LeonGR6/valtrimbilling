import { useState } from 'react'
import {
  Autocomplete,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  TextField,
  Typography,
} from '@mui/material'
import { addRecipients, isValidRecipient, splitRecipientText } from '../../services/packageSubmissionRecord.js'

/**
 * The people the email goes to, as chips. The Builder's saved address starts
 * here, and can be removed; more are added by typing them separated by commas
 * (or pressing Enter).
 */
export function RecipientsField({ recipients, onChange, disabled, problem }) {
  const [text, setText] = useState('')

  const commit = (raw) => {
    if (!raw.trim()) return
    onChange(addRecipients(recipients, raw))
    setText('')
  }

  return (
    <Autocomplete
      multiple
      freeSolo
      disableClearable
      options={[]}
      value={recipients}
      inputValue={text}
      disabled={disabled}
      onInputChange={(_, next, reason) => {
        if (reason === 'input' && /[,;]/u.test(next)) commit(next)
        else setText(next)
      }}
      onChange={(_, next) => onChange(
        [...new Set(next.flatMap((item) => splitRecipientText(item)))],
      )}
      renderValue={(value, getItemProps) => value.map((email, index) => {
        const { key, ...itemProps } = getItemProps({ index })
        return (
          <Chip
            key={key}
            size="small"
            label={email}
            color={isValidRecipient(email) ? 'default' : 'error'}
            {...itemProps}
          />
        )
      })}
      renderInput={(params) => (
        <TextField
          {...params}
          label="To"
          size="small"
          placeholder={recipients.length === 0 ? 'name@builder.com, other@builder.com' : ''}
          error={Boolean(problem)}
          helperText={problem || 'Type an address and a comma (or Enter) to add it. Remove one with its x.'}
          onBlur={() => commit(text)}
        />
      )}
    />
  )
}

/**
 * Asks before an email leaves to addresses the server does not know as the Builder's nor the company's. `emails` are
 * those addresses; null when there is nothing to ask.
 */
export function ExternalRecipientsDialog({ emails, onCancel, onConfirm }) {
  return (
    <Dialog open={emails !== null} onClose={onCancel} maxWidth="xs" fullWidth>
      <DialogTitle>Send outside the Builder's contacts?</DialogTitle>
      <DialogContent>
        <DialogContentText>
          Nothing was sent yet. {emails?.length === 1 ? 'This address is' : 'These addresses are'} not in the
          Builder's setup or contacts, nor in the company:
        </DialogContentText>
        <Box component="ul" sx={{ my: 1.5, pl: 3 }}>
          {(emails ?? []).map((email) => (
            <Typography key={email} component="li" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{email}</Typography>
          ))}
        </Box>
        <DialogContentText>
          Check the spelling. If you send it, the administrators get an email about it.
        </DialogContentText>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button color="inherit" onClick={onCancel}>Cancel</Button>
        <Button variant="contained" color="warning" disableElevation onClick={onConfirm}>
          Send anyway
        </Button>
      </DialogActions>
    </Dialog>
  )
}
