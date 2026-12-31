import { useEffect, useState } from 'react'
import {
  Alert, Box, Button, Chip, CircularProgress, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  TextField, Typography,
} from '@mui/material'
import { useToast } from '../../../components/common/Toasts'
import AutoAwesomeRoundedIcon from '@mui/icons-material/AutoAwesomeRounded'

import { CatalogEmptyState, CatalogSkeletonRows } from '../../../components/common/CatalogPage'
import { catalogTableSx } from '../../../components/common/CatalogPage/catalogStyles.js'
import { formatMoment, formatSignedMoney } from '../../../utils/format.js'
import { describeKbRule, describeRuleEffect } from '../services/kbOrderRecord.js'
import { listKbRules, proposeKbRules, saveKbRule, stopKbRule } from '../services/kbOrdersRepository.js'

const EXAMPLES = [
  'A difference of up to $15 is fine when KB Home pays less',
  'Do not ask me to review Customer Service orders',
  'Show "Call the superintendent" next to Field POs over $500',
]

/** One rule the AI understood: what it does in the app's own words, and what it would do right now. */
function Proposal({ proposal, overview, saving, onSave, onDiscard }) {
  const { does, where } = describeKbRule(proposal.rule, overview)
  const left = proposal.count - proposal.examples.length
  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Typography variant="body1" sx={{ fontWeight: 700 }}>{does}</Typography>
      <Typography variant="body2" color="textSecondary">{where}</Typography>
      <Typography variant="body2" sx={{ mt: 1 }}>{describeRuleEffect(proposal)}</Typography>
      {proposal.examples.length > 0 && (
        <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
          {proposal.examples.map((example, index) => (
            <Typography key={`${example.place}-${index}`} component="li" variant="body2" color="textSecondary">
              {example.place}: {formatSignedMoney(example.amount).replace(/^\+/, '')}
            </Typography>
          ))}
          {left > 0 && <Typography component="li" variant="body2" color="textSecondary">and {left} more</Typography>}
        </Box>
      )}
      <Stack direction="row" spacing={1} sx={{ mt: 1.5 }}>
        <Button variant="contained" size="small" disabled={saving} onClick={onSave}>Save rule</Button>
        <Button size="small" disabled={saving} onClick={onDiscard}>Discard</Button>
      </Stack>
    </Paper>
  )
}

/** Instructions in plain words. The AI turns them into rules; each one works only after a person saves it. */
export default function KbRules({ overview, onChanged }) {
  const toast = useToast()
  const [rules, setRules] = useState(null)
  const [instruction, setInstruction] = useState('')
  // What was asked, with its proposals: the box may be changed meanwhile.
  const [answer, setAnswer] = useState(null)
  const [asking, setAsking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    let active = true
    listKbRules()
      .then((data) => { if (active) setRules(data) })
      .catch((loadError) => { if (active) { setError(loadError.message); setRules([]) } })
    return () => { active = false }
  }, [version])

  const ask = async (event) => {
    event.preventDefault()
    const asked = instruction.trim()
    setAsking(true)
    setError(null)
    setAnswer(null)
    try {
      setAnswer({ asked, ...await proposeKbRules(asked) })
    } catch (askError) {
      setError(askError.message)
    } finally {
      setAsking(false)
    }
  }

  const change = async (work, said) => {
    setSaving(true)
    setError(null)
    try {
      await work()
      toast(said)
      setVersion((value) => value + 1)
      onChanged()
      return true
    } catch (saveError) {
      setError(saveError.message)
      return false
    } finally {
      setSaving(false)
    }
  }
  const remove = (proposal) => setAnswer((current) => ({ ...current, proposals: current.proposals.filter((item) => item !== proposal) }))
  const save = async (proposal) => {
    if (await change(() => saveKbRule(answer.asked, proposal.rule), 'Rule saved.')) {
      remove(proposal)
      setInstruction('')
    }
  }

  return (
    <Stack spacing={2.5}>
      <Box component="form" onSubmit={ask} sx={{ maxWidth: 760 }}>
        <Typography variant="body2" color="textSecondary" sx={{ mb: 1 }}>
          Write what KB Orders should do, in English or Spanish. You see what it understood before anything is saved. A rule never changes a
          price, bills, or hides an amount that changed.
        </Typography>
        <TextField
          label="Instruction" value={instruction} onChange={(event) => setInstruction(event.target.value)} multiline minRows={2} fullWidth
          placeholder="A difference of up to $15 in Sample Oaks is fine"
          slotProps={{ htmlInput: { maxLength: 1000 } }}
        />
        {!instruction && !answer && (
          <Stack direction="row" useFlexGap spacing={1} sx={{ mt: 1, flexWrap: 'wrap', alignItems: 'center' }}>
            <Typography variant="body2" color="textSecondary">For example:</Typography>
            {EXAMPLES.map((example) => (
              <Chip key={example} label={example} variant="outlined" onClick={() => setInstruction(example)} sx={{ height: 'auto', minHeight: 32, '& .MuiChip-label': { whiteSpace: 'normal', py: 0.5 } }} />
            ))}
          </Stack>
        )}
        <Button
          type="submit" variant="contained" disabled={asking || !instruction.trim()} sx={{ mt: 1 }}
          startIcon={asking ? <CircularProgress size={16} color="inherit" /> : <AutoAwesomeRoundedIcon />}
        >
          {asking ? 'Reading…' : 'See what it does'}
        </Button>
      </Box>
      {error && <Alert severity="error">{error}</Alert>}
      {answer?.reply && <Alert severity="info">{answer.reply}</Alert>}
      {answer?.proposals.map((proposal) => (
        <Proposal
          key={JSON.stringify(proposal.rule)} proposal={proposal} overview={overview} saving={saving}
          onSave={() => save(proposal)} onDiscard={() => remove(proposal)}
        />
      ))}

      <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
        <Table size="small" sx={catalogTableSx}>
          <TableHead>
            <TableRow>
              <TableCell>Rule</TableCell>
              <TableCell>Where</TableCell>
              <TableCell>Instruction</TableCell>
              <TableCell>Saved</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {rules === null && <CatalogSkeletonRows columns={5} />}
            {rules?.length === 0 && (
              <TableRow>
                <TableCell colSpan={5}><CatalogEmptyState title="No rules yet" description="The ones you save appear here." /></TableCell>
              </TableRow>
            )}
            {rules?.map((item) => {
              const { does, where } = describeKbRule(item.rule, overview)
              return (
                <TableRow key={item.id} hover>
                  <TableCell sx={{ fontWeight: 600 }}>{does}</TableCell>
                  <TableCell>{where}</TableCell>
                  <TableCell>{item.instruction}</TableCell>
                  <TableCell>
                    <Typography variant="body2" sx={{ whiteSpace: 'nowrap' }}>{formatMoment(item.createdAt)}</Typography>
                    <Typography variant="caption" color="textSecondary">{item.createdBy}</Typography>
                  </TableCell>
                  <TableCell align="right">
                    <Button size="small" disabled={saving} onClick={() => change(() => stopKbRule(item.id), 'Rule stopped.')}>Stop</Button>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </TableContainer>
    </Stack>
  )
}
