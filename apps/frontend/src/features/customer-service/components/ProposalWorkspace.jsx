import { useMemo, useState } from 'react'
import {
  Alert, Box, Button, Chip, CircularProgress, FormControl, InputLabel, Link, MenuItem,
  Paper, Select, Stack, TextField, Typography,
} from '@mui/material'
import { formatPhoneNumber } from '../../../utils/phoneNumbers.js'
import {
  canEditRequestInView, defaultProposalQueue, effectiveRequestWorkflowStage, filterAndSortRequestInbox,
  findRequestForView, isRequestOverdue,
  paginateRequestInbox, proposalFilterOptions, proposalQueueOf, proposalSelectionNotice, requestLocationLabel,
  requestsForView, requestWorkflowStages,
} from '../utils/requestInbox.js'
import { latestProposalAnswer, proposalOptionsStatus } from '../utils/proposalAnswers.js'
import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import RequestInboxList from './RequestInboxList.jsx'
import ProposalAnswerPanel from './ProposalAnswerPanel.jsx'
import ProposalDraftPlanner from './ProposalDraftPlanner.jsx'
import { labelColor } from '../utils/labelColor.js'
import Pill from './Pill.jsx'
import RequestEmailsButton from './RequestEmailsButton.jsx'

// In place of the planner and the answer panel until the technicians, visits and proposals load
// for the first time: with none of them it said "No active technicians are registered" and
// offered times as free (finding 31, 22 Dec 2026).
function ScheduleNotLoaded({ error, onRetry }) {
  return (
    <Paper variant="outlined" sx={{ p: { xs: 2, md: 3 } }}>
      {error ? (
        <Alert severity="warning" variant="outlined" action={<Button color="inherit" size="small" onClick={onRetry}>Retry</Button>}>
          The schedule could not be loaded, so this request cannot be planned or answered yet.
        </Alert>
      ) : (
        <Stack direction="row" spacing={1.5} role="status" sx={{ alignItems: 'center' }}>
          <CircularProgress size={22} aria-hidden />
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>Loading the schedule…</Typography>
        </Stack>
      )}
    </Paper>
  )
}

export default function ProposalWorkspace({
  requests, selectedRequestId, onSelectRequest, onView, onEdit, onViewSource, onBackToRequests,
  proposalDrafts, onSaveDraft, technicians, onDraftDirtyChange, onBeforeLeave, onRegistered, onProposalSent, onProposalAnswered,
}) {
  const { scheduleReady, scheduleError, reloadRequests } = useCustomerServicePrototype()
  const [search, setSearch] = useState('')
  const [stage, setStage] = useState(() => {
    const initial = findRequestForView(requests, selectedRequestId, 'PROPOSALS')
    return initial ? proposalQueueOf(initial) : defaultProposalQueue(requests)
  })
  const [page, setPage] = useState(0)
  const [rowsPerPage, setRowsPerPage] = useState(10)
  const queue = useMemo(() => requestsForView(requests, 'PROPOSALS'), [requests])
  const matches = useMemo(() => filterAndSortRequestInbox(requests, {
    view: 'PROPOSALS', search, stage,
  }), [requests, search, stage])
  const pagination = paginateRequestInbox(matches, page, rowsPerPage)
  const selected = findRequestForView(requests, selectedRequestId, 'PROPOSALS')
  const selectedStage = selected && effectiveRequestWorkflowStage(selected)
  // The header shows the list the request is in: Customer answered when the customer replied.
  const selectedWorkflow = selected && requestWorkflowStages[proposalQueueOf(selected)]
  const lastAnswer = selected && latestProposalAnswer(selected, selectedStage)
  // Every offered day started without an answer: plan again; the new proposal or visit
  // closes the old one (decided 23 Nov 2026).
  const daysPassed = selectedStage === 'AWAITING_CUSTOMER' && proposalOptionsStatus(selected).allStarted
  // The request in the link is not one this tab shows: registered, closed, back in review or
  // none at all (finding H-19).
  const selectionNotice = proposalSelectionNotice(requests, selectedRequestId)
  const changeStage = (value) => {
    const change = () => {
      setStage(value)
      setPage(0)
      if (selected && value !== 'all' && value !== proposalQueueOf(selected)) {
        onSelectRequest(undefined)
      }
    }
    if (selected && value !== 'all' && value !== proposalQueueOf(selected)) onBeforeLeave(change)
    else change()
  }
  const selectRequest = (request) => {
    if (request?.id === selected?.id) return
    onBeforeLeave(() => {
      setStage(request ? proposalQueueOf(request) : defaultProposalQueue(requests))
      setPage(0)
      onSelectRequest(request)
    })
  }

  return (
    <Stack spacing={2.5}>
      <Alert severity="info" variant="outlined">
        Pick a Ready to propose request, use its recommended slot or plan it by hand, and use Send to customer: email a
        proposal that holds its days until the customer answers, or register the visit they accepted by phone. Record
        their answer in Awaiting customer. When the customer picks another day or asks for other dates, the request waits
        in Customer answered for you to confirm it. Ready to propose, Customer answered and Needs contact requests can be
        edited here; changing the property or the work sends them back to Needs review.
      </Alert>

      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }} aria-label="Proposal workflow stages">
        {proposalFilterOptions.filter((option) => option.value !== 'all').map((option) => {
          const count = queue.filter((request) => proposalQueueOf(request) === option.value).length
          return (
          <Chip
            key={option.value}
            // Which ones the customer answered comes with the schedule.
            label={scheduleReady || !['READY_TO_PROPOSE', 'CUSTOMER_ANSWERED'].includes(option.value)
              ? `${option.label} (${count})` : option.label}
            color={requestWorkflowStages[option.value].color}
            title={option.value === 'CUSTOMER_ANSWERED' ? 'Customers who answered and wait for you to confirm' : undefined}
            variant={stage === option.value ? 'filled' : 'outlined'}
            aria-pressed={stage === option.value}
            onClick={() => changeStage(option.value)}
            sx={(theme) => {
              const color = labelColor(theme, requestWorkflowStages[option.value].color)
              return stage === option.value ? { bgcolor: color, color: theme.palette.getContrastText(color) } : { color }
            }}
          />
          )
        })}
      </Stack>

      <FormControl fullWidth sx={{ maxWidth: 650 }}>
        <InputLabel id="proposal-request-label">Selected request</InputLabel>
        <Select
          labelId="proposal-request-label"
          label="Selected request"
          value={selected?.id ?? ''}
          onChange={(event) => selectRequest(queue.find((request) => request.id === event.target.value))}
        >
          <MenuItem value="">Select a request</MenuItem>
          {queue.map((request) => (
            <MenuItem key={request.id} value={request.id}>
              {request.requestNumber} · {request.contactName || 'Customer pending'} · {requestWorkflowStages[proposalQueueOf(request)].label}
            </MenuItem>
          ))}
        </Select>
      </FormControl>

      {selectionNotice && (
        <Alert severity={selectionNotice.severity} variant="outlined"
          action={selectionNotice.action === 'REQUESTS'
            ? <Button color="inherit" onClick={onBackToRequests}>Requests</Button>
            : <Button color="inherit" onClick={() => onSelectRequest(undefined)}>Close</Button>}>
          {selectionNotice.message}
        </Alert>
      )}

      {selected && (
        <Paper variant="outlined" sx={{ p: { xs: 2, md: 3 } }}>
          <Stack spacing={2}>
            <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <Typography variant="h6" sx={{ fontWeight: 800 }}>{selected.requestNumber}</Typography>
              {/* The same labels as the request list (4 Dec 2026). */}
              <Pill dense color={selectedWorkflow.color} label={selectedWorkflow.label} />
              {isRequestOverdue(selected) && <Pill dense color="error" label="Overdue" />}
            </Stack>
            {selectedStage === 'NEEDS_CONTACT' && scheduleReady && !lastAnswer && (
              <Alert severity="warning" variant="outlined">
                Request review is complete. Contact the customer before continuing with a new proposal.
              </Alert>
            )}
            {lastAnswer && (
              <Alert severity={lastAnswer.severity} color={lastAnswer.color} variant="outlined">
                <Typography variant="body2" sx={{ fontWeight: 700 }}>{lastAnswer.title}</Typography>
                {lastAnswer.detail}
                {lastAnswer.warning && <Typography variant="body2" sx={{ mt: 0.5 }}>{lastAnswer.warning}</Typography>}
                {lastAnswer.note && <Typography variant="body2" sx={{ mt: 0.5 }}>Customer note: {lastAnswer.note}</Typography>}
              </Alert>
            )}
            {selectedStage === 'AWAITING_CUSTOMER' && (
              <Alert severity="info" variant="outlined">
                A proposal has been sent. The appointment is not confirmed until the customer accepts it.
              </Alert>
            )}
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 2 }}>
              <Box>
                <Typography variant="caption" sx={{ color: 'text.secondary' }}>Property</Typography>
                <Typography variant="body2">{requestLocationLabel(selected)}</Typography>
              </Box>
              <Box>
                <Typography variant="caption" sx={{ color: 'text.secondary' }}>Customer</Typography>
                <Typography variant="body2">
                  {selected.contactName || 'Customer pending'} · {selected.contactPhone
                    ? <Link href={`tel:${selected.contactPhone}`}>{formatPhoneNumber(selected.contactPhone)}</Link>
                    : 'Phone pending'}
                  {' · '}{selected.contactEmail || 'Email pending'}
                </Typography>
              </Box>
              <Box>
                <Typography variant="caption" sx={{ color: 'text.secondary' }}>Work and planning estimate</Typography>
                <Typography variant="body2">
                  {selected.workType} · {selected.estimatedDurationMinutes ? `${selected.estimatedDurationMinutes} min` : 'Duration pending'}
                  {' · '}{selected.crewSize ? `${selected.crewSize} crew` : 'Crew pending'}
                </Typography>
              </Box>
              <Box>
                <Typography variant="caption" sx={{ color: 'text.secondary' }}>Work items</Typography>
                <Typography variant="body2">{selected.requestedWorkItems?.length ?? 0} recorded</Typography>
              </Box>
            </Box>
            <Typography variant="body2">{selected.issue || selected.description}</Typography>
            {selected.customerAvailabilityNotes && (
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>Customer notes: {selected.customerAvailabilityNotes}</Typography>
            )}
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
              <Button variant="outlined" onClick={() => onView(selected)}>View full request</Button>
              <Button variant="outlined" onClick={() => onViewSource(selected)}>View source & extraction</Button>
              <RequestEmailsButton request={selected} size="medium" />
            </Stack>
          </Stack>
        </Paper>
      )}

      {selected && !scheduleReady && <ScheduleNotLoaded error={scheduleError} onRetry={reloadRequests} />}

      {selectedStage === 'AWAITING_CUSTOMER' && scheduleReady && (
        <ProposalAnswerPanel key={`answer-${selected.id}`} request={selected} technicians={technicians} onAnswered={onProposalAnswered} />
      )}

      {/* After a rejection the coordinator calls the customer, then plans again from Needs contact. */}
      {scheduleReady && (['READY_TO_PROPOSE', 'NEEDS_CONTACT'].includes(selectedStage) || daysPassed) && (
        <ProposalDraftPlanner
          // Its own key: with every offered day started it shows next to the answer panel, and
          // the same key on both made React repeat the panel (10 Dec 2026).
          key={`plan-${selected.id}`}
          request={selected}
          requests={requests}
          technicians={technicians}
          savedDraft={proposalDrafts[selected.id]}
          onSave={onSaveDraft}
          onDirtyChange={onDraftDirtyChange}
          onRegistered={onRegistered}
          onProposalSent={onProposalSent}
        />
      )}

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
        <TextField
          size="small" label="Search proposals" value={search} fullWidth
          onChange={(event) => { setSearch(event.target.value); setPage(0) }}
        />
        <FormControl size="small" sx={{ minWidth: 220 }}>
          <InputLabel id="proposal-stage-label">Stage</InputLabel>
          <Select
            labelId="proposal-stage-label" label="Stage" value={stage}
            onChange={(event) => changeStage(event.target.value)}
          >
            {proposalFilterOptions.map((option) => <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>)}
          </Select>
        </FormControl>
      </Stack>

      <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 800, px: 2.5, pt: 2 }}>
          {stage === 'all' ? 'Proposal queue' : requestWorkflowStages[stage].label}
        </Typography>
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', px: 2.5, pb: 2 }}>
          {matches.length} of {queue.length} requests · Ready to propose, Awaiting customer, Customer answered and Needs contact
        </Typography>
        <RequestInboxList
          requests={pagination.items}
          technicians={technicians} totalCount={matches.length} page={pagination.page} rowsPerPage={pagination.rowsPerPage}
          onPageChange={setPage} onRowsPerPageChange={(value) => { setRowsPerPage(value); setPage(0) }}
          onView={onView} onViewPdf={onViewSource} onOpenProposal={selectRequest}
          onEdit={onEdit} canEdit={(request) => canEditRequestInView(request, 'PROPOSALS')}
        />
      </Paper>

    </Stack>
  )
}
