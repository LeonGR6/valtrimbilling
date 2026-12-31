import { useState } from 'react'
import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Table, TableBody, TableCell,
  TableContainer, TableHead, TableRow, Typography,
} from '@mui/material'
import { useToast } from '../../../components/common/Toasts'

import { LAYOUT_FIELDS } from '../services/kbOrderRecord.js'
import { getKbChangedPage, proposeKbLayout, saveKbLayout } from '../services/kbOrdersRepository.js'

/** KB Home changed the columns of its list: the AI proposes how to read them, and an Admin approves it. */
export default function KbChangedPage({ onApproved }) {
  const toast = useToast()
  const [proposal, setProposal] = useState(null)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState(null)

  const run = async (work) => {
    setWorking(true)
    setError(null)
    try {
      await work()
    } catch (workError) {
      setError(workError.message)
    } finally {
      setWorking(false)
    }
  }
  const propose = () => run(async () => {
    const [page, answer] = await Promise.all([getKbChangedPage(), proposeKbLayout()])
    if (page?.id !== answer.sampleId) throw new Error('KB Home was read again meanwhile. Try once more.')
    setProposal({ ...answer, page })
  })
  const approve = () => run(async () => {
    await saveKbLayout(proposal.sampleId, proposal.fields)
    toast('The new way to read KB Home is saved.')
    setProposal(null)
    onApproved()
  })

  const { page, fields, check } = proposal ?? {}
  const unused = page?.columns.filter((heading, position) => heading && !Object.values(fields).includes(position)) ?? []
  return (
    <>
      <Alert
        severity="warning" sx={{ mb: 2 }}
        action={(
          <Button color="inherit" size="small" sx={{ whiteSpace: 'nowrap' }} disabled={working} onClick={propose} startIcon={working ? <CircularProgress size={14} color="inherit" /> : null}>
            {working ? 'Looking…' : 'See how to read it'}
          </Button>
        )}
      >
        KB Home changed the columns of its list of orders, so it cannot be read; the orders saved before stay as they were. The AI can propose which column is which, and you decide.
        {error && !proposal && <Box sx={{ mt: 0.5, fontWeight: 600 }}>{error}</Box>}
      </Alert>
      {proposal && (
        <Dialog open onClose={() => setProposal(null)} maxWidth="md" fullWidth>
          <DialogTitle>How to read the new list</DialogTitle>
          <DialogContent>
            {proposal.summary && <Typography variant="body2" sx={{ mb: 2 }}>{proposal.summary}</Typography>}
            <Alert severity={check.ok ? 'success' : 'error'} sx={{ mb: 2 }}>
              {check.ok
                ? `Read this way, ${check.compared} orders have the same amounts, Lots and dates Valtrim had already saved.`
                : (
                  <>
                    This reading is not right, so it cannot be approved. The reader needs a programmer.
                    <Box component="ul" sx={{ m: 0, pl: 2.5 }}>{check.problems.map((problem) => <li key={problem}>{problem}</li>)}</Box>
                  </>
                )}
            </Alert>
            <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1 }}>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Valtrim reads</TableCell>
                    <TableCell>From the column</TableCell>
                    <TableCell>First orders of the list</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {Object.entries(LAYOUT_FIELDS).map(([field, label]) => (
                    <TableRow key={field}>
                      <TableCell sx={{ fontWeight: 600 }}>{label}</TableCell>
                      <TableCell>{field in fields ? page.columns[fields[field]] || '(no heading)' : <em>Not in the list</em>}</TableCell>
                      <TableCell>{field in fields ? page.rows.slice(0, 3).map((row) => row[fields[field]] || '—').join('  ·  ') : ''}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
            {unused.length > 0 && <Typography variant="body2" color="textSecondary" sx={{ mt: 1 }}>Columns not used: {unused.join(', ')}.</Typography>}
            {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setProposal(null)}>Close</Button>
            <Button variant="contained" disabled={working || !check.ok} onClick={approve}>Approve</Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  )
}
