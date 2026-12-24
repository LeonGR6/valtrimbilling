import { useEffect, useMemo, useState } from 'react'
import {
  Alert, Box, Button, CircularProgress, FormControl, IconButton, InputAdornment, InputLabel, MenuItem, Paper, Select,
  Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Tooltip, Typography,
} from '@mui/material'
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import { requireSupabase } from '../../../services/api.js'
import { createCustomerServiceEmailInboxRepository } from '../services/customerServiceEmailInboxRepository.js'
import { importedEmailLinkLabel } from '../utils/emailInboxPresentation.js'
import { formatEmailImportDate } from '../utils/emailImportProblems.js'
import {
  emptyImportedEmailFilters, filterImportedEmails, importedEmailRows, importedEmailStageOptions,
} from '../utils/importedEmailHistory.js'
import { historyPageSizeOptions, paginateRequestInbox, requestWorkflowStages } from '../utils/requestInbox.js'
import ListPagination from './ListPagination.jsx'
import Pill from './Pill.jsx'

const repository = createCustomerServiceEmailInboxRepository({ getClient: requireSupabase })
const filterFieldSx = { flex: '1 1 160px' }

// Imported emails (3 Dec 2026): the Outlook emails that already have a request, one line each,
// with the same filters as the completed requests above. They left the top of Requests, which now
// shows only the emails that still need someone. All are loaded so the filters see every email.
// Since finding H-10 (14 Dec 2026) the emails marked "Not a request" are listed too. Every state
// is read and the two are kept here, so a server without that change still answers.
export default function ImportedEmailHistory({ inboxRepository = repository, requests = [], revision, onOpenRequest }) {
  const [emails, setEmails] = useState([])
  // False when there are more imported emails than the list reads (finding H-18).
  const [complete, setComplete] = useState(true)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [reload, setReload] = useState(0)
  const [openError, setOpenError] = useState(null)
  const [filters, setFilters] = useState(emptyImportedEmailFilters)
  const [page, setPage] = useState(0)
  const [rowsPerPage, setRowsPerPage] = useState(historyPageSizeOptions[0])

  // A later reload (a new Outlook check, or Retry) keeps the current list on screen.
  useEffect(() => {
    let current = true
    inboxRepository.listAll()
      .then(({ items, complete: all }) => {
        if (!current) return
        setEmails(items.filter((item) => ['REGISTERED', 'DISMISSED'].includes(item.state)))
        setComplete(all)
        setError(null)
      })
      .catch((reason) => { if (current) setError(reason.message || 'Refresh the page.') })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [inboxRepository, revision, reload])

  const rows = useMemo(() => importedEmailRows(emails, requests), [emails, requests])
  const stageOptions = useMemo(() => importedEmailStageOptions(rows), [rows])
  const filteredRows = useMemo(() => filterImportedEmails(rows, filters), [rows, filters])
  const visible = paginateRequestInbox(filteredRows, page, rowsPerPage, historyPageSizeOptions)
  const filtered = Object.keys(emptyImportedEmailFilters).some((field) => filters[field] !== emptyImportedEmailFilters[field])
  const change = (field) => (event) => {
    setFilters((value) => ({ ...value, [field]: event.target.value }))
    setPage(0)
  }
  const openRequest = async (item) => {
    setOpenError(null)
    try { await onOpenRequest?.(item.requestId) }
    catch (reason) { setOpenError(reason.message || 'The request could not be opened. Refresh the page.') }
  }

  return (
    <Stack spacing={2} component="section" aria-labelledby="imported-emails-title">
      <Box>
        <Typography id="imported-emails-title" component="h2" variant="subtitle1" sx={{ fontWeight: 800 }}>Imported emails</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          Outlook emails that already have a request, and those marked as not a request. Emails that need review show at
          the top of Requests.
        </Typography>
      </Box>

      <Paper variant="outlined" sx={{ p: 2 }}>
        <Stack direction="row" spacing={1.25} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
          <TextField
            size="small"
            label="Search"
            placeholder="Subject, sender, folio, customer or address"
            value={filters.search}
            onChange={change('search')}
            sx={{ flex: '2 1 260px' }}
            slotProps={{
              input: { startAdornment: <InputAdornment position="start"><SearchRoundedIcon fontSize="small" /></InputAdornment> },
            }}
          />
          <FormControl size="small" sx={filterFieldSx}>
            <InputLabel id="imported-emails-stage-label">Stage</InputLabel>
            <Select labelId="imported-emails-stage-label" label="Stage" value={filters.stage} onChange={change('stage')}>
              <MenuItem value="all">All stages</MenuItem>
              {stageOptions.map((option) => <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>)}
            </Select>
          </FormControl>
          <TextField size="small" type="date" label="Received from" value={filters.from} onChange={change('from')}
            sx={filterFieldSx} slotProps={{ inputLabel: { shrink: true }, htmlInput: { max: filters.to || undefined } }} />
          <TextField size="small" type="date" label="Received to" value={filters.to} onChange={change('to')}
            sx={filterFieldSx} slotProps={{ inputLabel: { shrink: true }, htmlInput: { min: filters.from || undefined } }} />
          {filtered && (
            <Button color="inherit" onClick={() => { setFilters(emptyImportedEmailFilters); setPage(0) }}>Clear filters</Button>
          )}
        </Stack>
      </Paper>

      {error && <Alert severity="warning" action={<Button color="inherit" onClick={() => { setLoading(true); setReload((value) => value + 1) }}>Retry</Button>}>
        Imported emails could not be loaded. {error}
      </Alert>}
      {openError && <Alert severity="warning">{openError}</Alert>}
      {!error && !loading && (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {filteredRows.length} of {rows.length} imported {rows.length === 1 ? 'email' : 'emails'} · newest first
        </Typography>
      )}
      {!error && !loading && !complete && (
        <Alert severity="info" variant="outlined">
          Only the newest {rows.length} imported emails are listed, so the search and filters do not reach older ones.
          Their requests are not affected.
        </Alert>
      )}

      <TableContainer component={Paper} variant="outlined">
        <Table size="small" aria-label="Imported emails">
          <TableHead>
            <TableRow>
              <TableCell>Received</TableCell>
              <TableCell>Email</TableCell>
              <TableCell>Request</TableCell>
              <TableCell>Stage</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading && emails.length === 0 ? (
              <TableRow>
                <TableCell colSpan={4}>
                  <Stack role="status" direction="row" spacing={1} sx={{ alignItems: 'center', py: 1 }}>
                    <CircularProgress size={18} /><Typography variant="body2">Loading imported emails…</Typography>
                  </Stack>
                </TableCell>
              </TableRow>
            ) : visible.items.map(({ item, stage: stageKey }) => {
              const stage = requestWorkflowStages[stageKey]
              const link = importedEmailLinkLabel(item)
              return (
                <TableRow key={`${item.sourceKind}:${item.id}`}>
                  <TableCell sx={{ whiteSpace: 'nowrap', verticalAlign: 'top' }}>
                    <Typography variant="body2">{formatEmailImportDate(item.receivedAt ?? item.createdAt)}</Typography>
                  </TableCell>
                  <TableCell sx={{ minWidth: 240, verticalAlign: 'top' }}>
                    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'flex-start' }}>
                      <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                        <Typography variant="body2" sx={{ fontWeight: 700 }}>{item.subject}</Typography>
                        <Typography variant="caption" component="div" sx={{ color: 'text.secondary' }}>
                          {[item.sender, link].filter(Boolean).join(' · ')}
                        </Typography>
                      </Box>
                      {item.webLink && (
                        <Tooltip title="Open the original email in Outlook">
                          <IconButton size="small" component="a" href={item.webLink} target="_blank" rel="noopener noreferrer"
                            referrerPolicy="no-referrer" aria-label={`Open the original email in Outlook: ${item.subject}`}>
                            <OpenInNewRoundedIcon fontSize="inherit" />
                          </IconButton>
                        </Tooltip>
                      )}
                    </Stack>
                  </TableCell>
                  <TableCell sx={{ verticalAlign: 'top' }}>
                    {item.requestId ? (
                      <Button size="small" onClick={() => { void openRequest(item) }} aria-label={`View ${item.requestFolio}`}
                        sx={{ px: 0.5, minWidth: 0, fontWeight: 800, whiteSpace: 'nowrap' }}>
                        {item.requestFolio}
                      </Button>
                    ) : '—'}
                  </TableCell>
                  <TableCell sx={{ verticalAlign: 'top' }}>
                    {stage ? <Pill dense label={stage.label} color={stage.color} />
                      : item.state === 'DISMISSED' ? <Pill dense label="Not a request" color="neutral" /> : '—'}
                  </TableCell>
                </TableRow>
              )
            })}
            {!loading && !error && filteredRows.length === 0 && (
              <TableRow>
                <TableCell colSpan={4}>
                  <Typography variant="body2" sx={{ color: 'text.secondary', py: 2, textAlign: 'center' }}>
                    {rows.length === 0
                      ? 'No imported emails yet. An Outlook email shows here once it has a request.'
                      : 'No imported emails match these filters.'}
                  </Typography>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        {filteredRows.length > 0 && (
          <ListPagination
            count={filteredRows.length}
            page={visible.page}
            rowsPerPage={visible.rowsPerPage}
            rowsPerPageOptions={historyPageSizeOptions}
            onPageChange={(_event, next) => setPage(next)}
            onRowsPerPageChange={(event) => { setRowsPerPage(Number(event.target.value)); setPage(0) }}
          />
        )}
      </TableContainer>
    </Stack>
  )
}
