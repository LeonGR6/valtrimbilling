import { useRef, useState } from 'react'
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, IconButton, LinearProgress, List, ListItem,
  ListItemText, Radio, RadioGroup, Typography,
} from '@mui/material'
import { useToast } from '../../../components/common/Toasts'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import UploadFileRoundedIcon from '@mui/icons-material/UploadFileRounded'

import { plural } from '../../../utils/plural.js'
import { ACCEPTED_FILES, createCheck, readCheck } from '../services/arRepository.js'

/**
 * Receives checks: their files are saved and read with AI, or an empty check is opened to type it in.
 * `onDone(ids)` gets every check that was made; `onChanged` runs as soon as there is something new to list.
 */
export default function ReceiveCheckDialog({ onDone, onChanged, onClose }) {
  const toast = useToast()
  const [files, setFiles] = useState([])
  const [together, setTogether] = useState(false)
  const [step, setStep] = useState(null)
  const [errors, setErrors] = useState([])
  const [over, setOver] = useState(false)
  const input = useRef(null)
  const busy = step !== null

  const add = (list) => {
    // Copied now: the browser empties the list of the input when it is cleared.
    const added = [...list]
    setErrors([])
    setFiles((current) => [...current, ...added.filter((file) => !current.some((known) => known.name === file.name && known.size === file.size))])
  }
  const receive = async () => {
    const groups = together ? [files] : files.map((file) => [file])
    const ids = []
    const problems = []
    const left = []
    setErrors([])
    for (const [index, group] of groups.entries()) {
      const of = groups.length > 1 ? ` ${index + 1} of ${groups.length}` : ''
      try {
        setStep(`Saving check${of}…`)
        const id = await createCheck(group)
        toast(groups.length > 1 ? `Check ${index + 1} of ${groups.length} saved.` : 'Check saved.')
        onChanged()
        setStep(`Reading check${of} with AI. It can take a minute…`)
        // A check that could not be read stays in the list, to read it again or type it in.
        ids.push(...await readCheck(id).catch((error) => { problems.push(error.message); return [id] }))
      } catch (error) {
        problems.push(error.message)
        left.push(...group)
      }
    }
    onChanged()
    setStep(null)
    if (left.length === 0) onDone(ids)
    else { setFiles(left); setErrors([...new Set(problems)]) }
  }
  const byHand = async () => {
    setStep('Opening a new check…')
    try {
      const id = await createCheck()
      toast('New check started.')
      onDone([id])
    } catch (error) {
      setErrors([error.message])
      setStep(null)
    }
  }

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="sm">
      <DialogTitle>Receive check</DialogTitle>
      <DialogContent>
        <Box
          onDragOver={(event) => { event.preventDefault(); setOver(true) }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => { event.preventDefault(); setOver(false); if (!busy) add(event.dataTransfer.files) }}
          sx={{ border: '2px dashed', borderColor: over ? 'primary.main' : 'divider', borderRadius: 2, p: 3, textAlign: 'center', bgcolor: over ? 'action.hover' : 'transparent' }}
        >
          <UploadFileRoundedIcon color="action" sx={{ fontSize: 36 }} />
          <Typography variant="body2" sx={{ mb: 1.5 }}>Drop here the check, its stub or its remittance: PDF, JPG, PNG or WebP.</Typography>
          <Button variant="outlined" disabled={busy} onClick={() => input.current.click()}>Choose files</Button>
          <input ref={input} hidden multiple type="file" accept={ACCEPTED_FILES} aria-label="Files of the check" onChange={(event) => { add(event.target.files); event.target.value = '' }} />
        </Box>
        {files.length > 0 && (
          <List dense disablePadding sx={{ mt: 1.5 }}>
            {files.map((file) => (
              <ListItem
                key={`${file.name}-${file.size}`} disableGutters
                secondaryAction={!busy && <IconButton edge="end" size="small" aria-label={`Remove ${file.name}`} onClick={() => setFiles((list) => list.filter((item) => item !== file))}><CloseRoundedIcon fontSize="small" /></IconButton>}
              >
                <ListItemText primary={file.name} secondary={`${Math.max(1, Math.round(file.size / 1024)).toLocaleString('en-US')} KB`} />
              </ListItem>
            ))}
          </List>
        )}
        {files.length > 1 && (
          <RadioGroup value={together ? 'one' : 'each'} onChange={(event) => setTogether(event.target.value === 'one')} aria-label={`What the ${files.length} files are`}>
            <FormControlLabel value="each" disabled={busy} control={<Radio size="small" />} label="Each file is a different check" />
            <FormControlLabel value="one" disabled={busy} control={<Radio size="small" />} label="They are all of the same check (the check and its remittance)" />
          </RadioGroup>
        )}
        {step && <Box role="status" sx={{ mt: 2 }}><LinearProgress /><Typography variant="body2" color="textSecondary" sx={{ mt: 1 }}>{step}</Typography></Box>}
        {errors.map((error) => <Alert key={error} severity="error" sx={{ mt: 2 }}>{error}</Alert>)}
        <Typography variant="caption" color="textSecondary" component="p" sx={{ mt: 2, mb: 0 }}>
          The AI only reads what is printed. Nothing is applied until you review it, and nothing is sent to QuickBooks.
        </Typography>
      </DialogContent>
      <DialogActions sx={{ justifyContent: 'space-between' }}>
        <Button onClick={byHand} disabled={busy}>Type it in by hand</Button>
        <Box>
          <Button onClick={onClose} disabled={busy} sx={{ mr: 1 }}>Cancel</Button>
          <Button variant="contained" onClick={receive} disabled={busy || files.length === 0}>{files.length > 1 && !together ? `Read ${plural(files.length, 'check')}` : 'Read check'}</Button>
        </Box>
      </DialogActions>
    </Dialog>
  )
}
