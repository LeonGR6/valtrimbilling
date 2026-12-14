import {
  Box,
  Button,
  Card,
  CardContent,
  Divider,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  Typography,
} from '@mui/material'
import EditOutlinedIcon from '@mui/icons-material/EditOutlined'
import PictureAsPdfRoundedIcon from '@mui/icons-material/PictureAsPdfRounded'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import VisibilityOutlinedIcon from '@mui/icons-material/VisibilityOutlined'
import { formatPhoneNumber } from '../../../utils/phoneNumbers.js'
import RequestEmailsButton from './RequestEmailsButton.jsx'
import { formatLongDate, formatTime } from '../utils/dates.js'
import { customerAnswerLine, formatCaliforniaDateTime, proposalListFlag, sentAgoLabel } from '../utils/proposalAnswers.js'
import {
  effectiveRequestWorkflowStage,
  proposalQueueOf,
  inboxPageSizeOptions,
  isNewRequest,
  isRequestAtRisk,
  isRequestOverdue,
  requestLocationLabel,
  requestWorkflowStages,
} from '../utils/requestInbox.js'
import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import { possibleDuplicateText } from '../utils/possibleDuplicates.js'
import Pill from './Pill.jsx'
import PriorityIndicator from './PriorityIndicator.jsx'

// Overdue in red. At risk in orange: still to review or propose and due today or on the next
// business day (plan v2 step 3.2). Same label style as the stage.
function DueDateChip({ request }) {
  if (isRequestOverdue(request)) return <Pill dense label="Overdue" color="error" />
  if (!isRequestAtRisk(request)) return null
  return (
    <Box component="span" sx={{ display: 'inline-flex' }} title={`Due ${formatLongDate(request.dueOn)}`}>
      <Pill dense label="At risk" color="atRisk" />
    </Box>
  )
}

// "New" for a request created in the last 24 hours, in the same style as the stage label.
function NewRequestChip({ request }) {
  if (!isNewRequest(request)) return null
  return (
    <Box component="span" sx={{ display: 'inline-flex' }} title={`Created ${formatCaliforniaDateTime(request.createdAt)}`}>
      <Pill dense label="New" color="success" />
    </Box>
  )
}

// Possible duplicate warning (2 Dec 2026): the request's view says which ones and what to do.
function PossibleDuplicateChip({ request }) {
  const { possibleDuplicates } = useCustomerServicePrototype()
  const matches = possibleDuplicates.get(request.id) ?? []
  if (!matches.length) return null
  return (
    <Box component="span" sx={{ display: 'inline-flex' }}
      title={`Possible duplicate of ${matches.map(possibleDuplicateText).join('; ')}`}>
      <Pill dense label="Possible duplicate" color="warning" />
    </Box>
  )
}

function customerWindowLabel(window) {
  if (!window) return ''
  return `${formatLongDate(window.date)} · ${formatTime(window.start)}–${formatTime(window.end)}`
}

function hasSourcePdf(request) {
  const sourceEmail = request.sourceEmail ?? {}
  return Number(sourceEmail.attachmentCount) > 0
    || sourceEmail.attachmentNames?.some((name) => name.toLowerCase().endsWith('.pdf'))
}

function workSummary(request) {
  const itemCount = request.requestedWorkItems?.length ?? 0
  const details = [
    itemCount > 0 ? `${itemCount} ${itemCount === 1 ? 'item' : 'items'}` : null,
    request.estimatedDurationMinutes ? `${request.estimatedDurationMinutes} min` : null,
    request.crewSize ? `${request.crewSize} ${request.crewSize === 1 ? 'person' : 'people'}` : null,
  ].filter(Boolean)

  return details.join(' · ')
}

// "Sent 26 hours ago" under a request waiting on a proposal (block B, step B6), and a
// label when the coordinator must act: days passed, Builder call due (step B7), a day
// the customer picked or a call they asked for (step B5).
function ProposalWaiting({ request, technicians }) {
  const proposal = request.latestProposal
  const stage = effectiveRequestWorkflowStage(request)
  const waiting = stage === 'AWAITING_CUSTOMER' && proposal?.status === 'SENT'
  // What the customer answered, in plain text under Customer answered (1 Dec 2026).
  const answer = stage === 'READY_TO_PROPOSE' ? customerAnswerLine(request, technicians) : ''
  const flag = proposalListFlag(request, stage)
  if (!waiting && !answer && !flag) return null
  return (
    <>
      {(waiting || answer) && (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
          {waiting ? sentAgoLabel(proposal) : answer}
        </Typography>
      )}
      {/* The same tinted label as New and the stage, so it reads as part of the record. */}
      {flag && <Box sx={{ mt: 0.5, maxWidth: '100%', overflow: 'hidden' }}><Pill dense label={flag.label} color={flag.color} /></Box>}
    </>
  )
}

function RequestActions({ request, onView, onEdit, onViewPdf, onOpenProposal, compact = false }) {
  const pdfAvailable = hasSourcePdf(request)
  const needsReview = effectiveRequestWorkflowStage(request) === 'NEEDS_REVIEW'
  // Awaiting customer and Needs contact open there too, to record the answer or plan again.
  const opensProposal = ['READY_TO_PROPOSE', 'AWAITING_CUSTOMER', 'NEEDS_CONTACT'].includes(effectiveRequestWorkflowStage(request))
    && Boolean(onOpenProposal)

  return (
    <Stack
      direction="row"
      spacing={0.75}
      useFlexGap
      sx={{ flexWrap: 'wrap', justifyContent: compact ? 'flex-start' : 'flex-end' }}
    >
      <Button
        size="small"
        variant="contained"
        startIcon={<VisibilityOutlinedIcon />}
        onClick={() => opensProposal ? onOpenProposal(request) : onView(request)}
      >
        {opensProposal ? 'Open Proposal Workspace' : needsReview ? 'Review request' : 'View'}
      </Button>
      {opensProposal && (
        <Button size="small" variant="outlined" onClick={() => onView(request)}>View</Button>
      )}
      {onEdit && <Button
        size="small"
        variant="outlined"
        startIcon={<EditOutlinedIcon />}
        onClick={() => onEdit(request)}
      >
        Edit
      </Button>}
      <Button
        size="small"
        variant="outlined"
        color="inherit"
        startIcon={<PictureAsPdfRoundedIcon />}
        disabled={!pdfAvailable}
        onClick={() => onViewPdf(request)}
      >
        PDF
      </Button>
      {/* A request in review has sent nothing yet (10 Dec 2026). */}
      {!needsReview && <RequestEmailsButton request={request} />}
    </Stack>
  )
}

// canEdit(request): whether a row offers Edit; every row does when it is not given.
function DesktopRequestTable({ requests, technicians, onView, onEdit, canEdit, onViewPdf, onOpenProposal }) {
  return (
    <TableContainer sx={{ display: { xs: 'none', md: 'block' } }}>
      <Table aria-label="Customer Service requests">
        <TableHead>
          <TableRow>
            <TableCell>Request</TableCell>
            <TableCell>Property</TableCell>
            <TableCell>Customer</TableCell>
            <TableCell>Work</TableCell>
            <TableCell>Planning</TableCell>
            <TableCell align="right">Actions</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {requests.map((request) => {
            // Customer answered shows as such; the stored stage is still Ready to propose (1 Dec 2026).
            const stage = requestWorkflowStages[proposalQueueOf(request)]

            return (
              <TableRow key={request.id} hover>
                <TableCell sx={{ minWidth: 150, verticalAlign: 'top' }}>
                  <Typography variant="body2" sx={{ fontWeight: 800 }}>
                    {request.requestNumber}
                  </Typography>
                  <Stack direction="row" spacing={0.5} useFlexGap sx={{ mt: 0.75, flexWrap: 'wrap', alignItems: 'center' }}>
                    <NewRequestChip request={request} />
                    <PossibleDuplicateChip request={request} />
                    <Pill dense label={stage.label} color={stage.color} />
                    <DueDateChip request={request} />
                  </Stack>
                  <ProposalWaiting request={request} technicians={technicians} />
                  <Box sx={{ mt: 0.75 }}>
                    <PriorityIndicator priority={request.priority} />
                  </Box>
                </TableCell>
                <TableCell sx={{ minWidth: 190, maxWidth: 260, verticalAlign: 'top' }}>
                  <Typography variant="body2" sx={{ fontWeight: 700 }}>
                    {requestLocationLabel(request) || 'Location not provided'}
                  </Typography>
                  {request.builderName && (
                    <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                      {request.builderName}
                    </Typography>
                  )}
                </TableCell>
                <TableCell sx={{ minWidth: 180, verticalAlign: 'top' }}>
                  <Typography variant="body2" sx={{ fontWeight: 700 }}>
                    {request.contactName || 'Customer not provided'}
                  </Typography>
                  <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
                    {formatPhoneNumber(request.contactPhone) || 'No phone'}
                  </Typography>
                </TableCell>
                <TableCell sx={{ minWidth: 220, maxWidth: 330, verticalAlign: 'top' }}>
                  <Typography variant="body2" sx={{ fontWeight: 700 }}>
                    {request.issue || request.description || 'Work not described'}
                  </Typography>
                  <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                    {[request.serviceKind, workSummary(request)].filter(Boolean).join(' · ')}
                  </Typography>
                </TableCell>
                <TableCell sx={{ minWidth: 210, verticalAlign: 'top' }}>
                  <Typography variant="body2" sx={{ fontWeight: 700 }}>
                    {request.customerWindow
                      ? customerWindowLabel(request.customerWindow)
                      : stage.nextAction}
                  </Typography>
                  <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
                    {request.dueOn ? `Due ${formatLongDate(request.dueOn)}` : 'Due date pending'}
                  </Typography>
                  {request.technicianName && (
                    <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                      {request.technicianName}
                    </Typography>
                  )}
                </TableCell>
                <TableCell align="right" sx={{ minWidth: 300, verticalAlign: 'top' }}>
                  <RequestActions
                    request={request}
                    onView={onView}
                    onEdit={!canEdit || canEdit(request) ? onEdit : undefined}
                    onViewPdf={onViewPdf}
                    onOpenProposal={onOpenProposal}
                  />
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </TableContainer>
  )
}

function MobileRequestCards({ requests, technicians, onView, onEdit, canEdit, onViewPdf, onOpenProposal }) {
  return (
    <Stack spacing={1.5} sx={{ display: { xs: 'flex', md: 'none' }, p: 1.5 }}>
      {requests.map((request) => {
        const stage = requestWorkflowStages[proposalQueueOf(request)]

        return (
          <Card key={request.id} variant="outlined">
            <CardContent>
              <Stack
                direction="row"
                spacing={1}
                useFlexGap
                sx={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}
              >
                <Typography sx={{ fontWeight: 800 }}>{request.requestNumber}</Typography>
                <NewRequestChip request={request} />
                <PossibleDuplicateChip request={request} />
                <Pill dense label={stage.label} color={stage.color} />
                <DueDateChip request={request} />
              </Stack>
              <ProposalWaiting request={request} technicians={technicians} />
              <Typography variant="body2" sx={{ fontWeight: 700, mt: 1.25 }}>
                {requestLocationLabel(request) || 'Location not provided'}
              </Typography>
              <Typography variant="body2" sx={{ mt: 0.75 }}>
                {request.issue || request.description || 'Work not described'}
              </Typography>
              <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
                {[request.contactName, workSummary(request)].filter(Boolean).join(' · ')}
              </Typography>
              <Stack direction="row" spacing={2} sx={{ mt: 1 }}>
                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                  {request.dueOn ? `Due ${formatLongDate(request.dueOn)}` : 'Due date pending'}
                </Typography>
                <PriorityIndicator priority={request.priority} />
              </Stack>
              <Divider sx={{ my: 1.5 }} />
              <RequestActions
                request={request}
                onView={onView}
                onEdit={!canEdit || canEdit(request) ? onEdit : undefined}
                onViewPdf={onViewPdf}
                onOpenProposal={onOpenProposal}
                compact
              />
            </CardContent>
          </Card>
        )
      })}
    </Stack>
  )
}

export default function RequestInboxList({
  requests,
  totalCount,
  page,
  rowsPerPage,
  onPageChange,
  onRowsPerPageChange,
  onView,
  onEdit,
  canEdit,
  onViewPdf,
  onOpenProposal,
  // Names for the day a customer picked (Customer answered); optional.
  technicians = [],
}) {
  if (!totalCount) {
    return (
      <Stack sx={{ alignItems: 'center', py: 8, px: 3, textAlign: 'center' }}>
        <SearchRoundedIcon color="action" sx={{ fontSize: 42 }} />
        <Typography sx={{ fontWeight: 700, mt: 1.25 }}>
          No requests found
        </Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
          Create a new request, or try another search or filter.
        </Typography>
      </Stack>
    )
  }

  return (
    <Box>
      <DesktopRequestTable
        requests={requests}
        technicians={technicians}
        onView={onView}
        onEdit={onEdit}
        canEdit={canEdit}
        onViewPdf={onViewPdf}
        onOpenProposal={onOpenProposal}
      />
      <MobileRequestCards
        requests={requests}
        technicians={technicians}
        onView={onView}
        onEdit={onEdit}
        canEdit={canEdit}
        onViewPdf={onViewPdf}
        onOpenProposal={onOpenProposal}
      />
      <Divider />
      <TablePagination
        component="div"
        count={totalCount}
        page={page}
        rowsPerPage={rowsPerPage}
        rowsPerPageOptions={inboxPageSizeOptions}
        onPageChange={(_, nextPage) => onPageChange(nextPage)}
        onRowsPerPageChange={(event) => onRowsPerPageChange(Number(event.target.value))}
        labelRowsPerPage="Requests per page"
      />
    </Box>
  )
}
