import { useState } from 'react'
import { Alert, Box, Button, Chip, CircularProgress, Stack, TextField, Typography } from '@mui/material'
import AutoAwesomeRoundedIcon from '@mui/icons-material/AutoAwesomeRounded'

import { explainKbLot } from '../services/kbOrdersRepository.js'

const CERTAINTY = {
  SURE: { label: 'The data shows it', color: 'success' },
  LIKELY: { label: 'Likely, not proven', color: 'warning' },
  UNKNOWN: { label: 'Cause not known', color: 'default' },
}

/** Asks the AI about one Lot. `onUseAsNote`: puts the answer in the note of the difference, or null without one. */
export default function KbLotAi({ target, onUseAsNote }) {
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState(null)
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState(null)

  const ask = async (event) => {
    event.preventDefault()
    setAsking(true)
    setError(null)
    try {
      setAnswer(await explainKbLot(target, question.trim()))
    } catch (askError) {
      setError(askError.message)
    } finally {
      setAsking(false)
    }
  }

  const certainty = answer && CERTAINTY[answer.certainty]
  return (
    <Box component="form" onSubmit={ask} >
      <Typography variant="subtitle2" component="h3" sx={{ fontWeight: 700, mb: 1 }}>Ask the AI about this Lot</Typography>
      <Stack direction="row" spacing={1}>
        <TextField
          size="small" fullWidth value={question} onChange={(event) => setQuestion(event.target.value)}
          placeholder="Explain this Lot, or write a question"
          slotProps={{ htmlInput: { 'aria-label': 'Question about this Lot', maxLength: 1000 } }}
        />
        <Button
          type="submit" variant="outlined" disabled={asking} sx={{ flexShrink: 0 }}
          startIcon={asking ? <CircularProgress size={16} color="inherit" /> : <AutoAwesomeRoundedIcon />}
        >
          {question.trim() ? 'Ask' : 'Explain'}
        </Button>
      </Stack>
      {error && <Alert severity="error" sx={{ mt: 1.5 }}>{error}</Alert>}
      {answer && (
        <Box sx={{ mt: 1.5 }} aria-live="polite">
          <Chip size="small" variant="outlined" color={certainty.color} label={certainty.label} sx={{ mb: 1, fontWeight: 600 }} />
          <Typography variant="body2" sx={{ whiteSpace: 'pre-line' }}>{answer.explanation}</Typography>
          {answer.check.length > 0 && (
            <>
              <Typography variant="body2" sx={{ fontWeight: 600, mt: 1 }}>What to check</Typography>
              <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                {answer.check.map((item) => <Typography key={item} component="li" variant="body2">{item}</Typography>)}
              </Box>
            </>
          )}
          <Stack direction="row" spacing={1} sx={{ mt: 1, alignItems: 'center', justifyContent: 'space-between' }}>
            <Typography variant="caption" color="textSecondary">Written by AI from the amounts on this page. It changes nothing.</Typography>
            {onUseAsNote && <Button size="small" onClick={() => onUseAsNote(answer.explanation)}>Use as note</Button>}
          </Stack>
        </Box>
      )}
    </Box>
  )
}
