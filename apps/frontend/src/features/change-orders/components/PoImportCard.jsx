import { useMemo, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  Chip,
  CircularProgress,
  Collapse,
  IconButton,
  LinearProgress,
  Link,
  Menu,
  MenuItem,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import MoreVertRoundedIcon from '@mui/icons-material/MoreVertRounded'
import PictureAsPdfRoundedIcon from '@mui/icons-material/PictureAsPdfRounded'
import WorkOutlineRoundedIcon from '@mui/icons-material/WorkOutlineRounded'

import { jobFullLabel } from '../utils/jobChoices.js'
import { chargedText } from '../utils/chargedLots.js'
import { poNumberTarget, poOrderLabel, poPrintedProject, reviewPath } from '../utils/poImport.js'
import { jobsToAssign } from '../utils/poJobMatch.js'

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`

/** What the PDF is at, in two words, next to its name. */
function statusOf(item) {
  if (item.phase === 'queued') return { label: 'Waiting…', color: 'default' }
  if (item.phase === 'uploading') return { label: 'Uploading…', color: 'default' }
  if (item.phase === 'reading') return { label: 'Reading…', color: 'info' }
  if (item.phase === 'failed') return { label: 'Could not be read', color: 'error' }
  if (!item.jobId) return { label: 'Needs its Job', color: 'warning' }
  const outcomes = Object.values(item.outcomes)
  if (item.busy || outcomes.some((outcome) => outcome.state === 'creating')) return { label: 'Creating Drafts…', color: 'info' }
  const open = outcomes.filter((outcome) => ['review', 'failed', 'ready', 'charged'].includes(outcome.state)).length
  if (open > 0) return { label: `${open} to review`, color: 'warning' }
  return { label: 'Done', color: 'success' }
}

/** The notes of an order ("To look at"), folded until asked for. */
function Notes({ notes }) {
  const [open, setOpen] = useState(false)
  if (!notes?.length) return null
  return (
    <Box>
      <Link component="button" type="button" variant="caption" underline="hover" onClick={() => setOpen((value) => !value)}>
        {open ? 'Hide' : plural(notes.length, 'thing to look at', 'things to look at')}
      </Link>
      <Collapse in={open} unmountOnExit>
        <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5, color: 'text.secondary', typography: 'caption' }}>
          {notes.map((note) => <li key={note}>{note}</li>)}
        </Box>
      </Collapse>
    </Box>
  )
}

/** One order read from the PDF and what became of it. */
function OrderRow({ item, order, outcome, canManage, onCreate, onCreateAnyway, onWritePo }) {
  const state = outcome?.state
  const target = poNumberTarget(outcome)
  return (
    <Box
      component="li"
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) auto' },
        gap: 1,
        alignItems: 'start',
        py: 1.25,
        borderTop: 1,
        borderColor: 'divider',
      }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" fontWeight={650}>{poOrderLabel(order)}</Typography>
        {order.description && (
          <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0 }} noWrap title={order.description}>
            {order.description}
          </Typography>
        )}

        {state === 'creating' && (
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mt: 0.5 }}>
            <CircularProgress size={14} />
            <Typography variant="caption" color="text.secondary">Creating the Draft…</Typography>
          </Stack>
        )}
        {state === 'created' && (
          <Stack spacing={0.25} sx={{ mt: 0.5 }}>
            <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', color: 'success.main' }}>
              <CheckCircleRoundedIcon sx={{ fontSize: 16 }} />
              <Typography variant="caption" fontWeight={650}>
                Draft {outcome.number} created{outcome.lines ? ` · ${plural(outcome.lines, 'line', 'lines')}` : ''}
              </Typography>
            </Stack>
            <Notes notes={outcome.notes} />
          </Stack>
        )}
        {state === 'charged' && (
          <Stack spacing={0.25} sx={{ mt: 0.5 }}>
            <Stack direction="row" spacing={0.75} sx={{ alignItems: 'flex-start', color: 'warning.dark' }}>
              <InfoOutlinedIcon sx={{ fontSize: 16, mt: '1px' }} />
              <Typography variant="caption" fontWeight={650}>
                {chargedText(outcome.lots)} A Draft would charge them twice.
                {target
                  ? ` Write this PO's number on ${target.number || 'it'} so the PO backs that charge.`
                  : ' Open it to check, or create the Draft if this is other work.'}
              </Typography>
            </Stack>
            <Typography variant="caption" component="p" sx={{ m: 0 }}>
              {outcome.changeOrders.map((changeOrder, index) => (
                <span key={changeOrder.id}>
                  {index > 0 && ', '}
                  <Link component={RouterLink} to={`/change-orders/${changeOrder.id}`} underline="always">
                    Open {changeOrder.number || 'the Extra / CO'}
                  </Link>
                </span>
              ))}
            </Typography>
            {outcome.error && <Typography variant="caption" color="error">{outcome.error}</Typography>}
          </Stack>
        )}
        {state === 'exists' && (
          <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', mt: 0.5, color: outcome.written ? 'success.main' : 'text.secondary' }}>
            {outcome.written ? <CheckCircleRoundedIcon sx={{ fontSize: 16 }} /> : <InfoOutlinedIcon sx={{ fontSize: 16 }} />}
            <Typography variant="caption" fontWeight={outcome.written ? 650 : 400}>
              {outcome.written ? 'PO # written on ' : 'Already on '}
              {outcome.changeOrders.map((changeOrder, index) => (
                <span key={changeOrder.id}>
                  {index > 0 && ', '}
                  <Link component={RouterLink} to={`/change-orders/${changeOrder.id}`} underline="always">
                    {changeOrder.number || 'an Extra / CO'}
                  </Link>
                </span>
              ))}
            </Typography>
          </Stack>
        )}
        {state === 'ready' && (
          <Stack spacing={0.25} sx={{ mt: 0.5 }}>
            <Typography variant="caption" color="text.secondary">Nothing is missing: it can be saved as a Draft.</Typography>
            <Notes notes={outcome.notes} />
          </Stack>
        )}
        {(state === 'review' || state === 'failed') && (
          <Stack spacing={0.25} sx={{ mt: 0.5 }}>
            <Stack direction="row" spacing={0.75} sx={{ alignItems: 'flex-start', color: 'warning.dark' }}>
              <ErrorOutlineRoundedIcon sx={{ fontSize: 16, mt: '1px' }} />
              <Typography variant="caption" fontWeight={650}>
                {state === 'failed'
                  ? `The Draft could not be saved: ${outcome.error}`
                  : `Needs you: ${outcome.reasons.join(' ')}`}
              </Typography>
            </Stack>
            <Notes notes={outcome.notes} />
          </Stack>
        )}
      </Box>

      <Box sx={{ justifySelf: { sm: 'end' } }}>
        {state === 'created' && (
          <Button size="small" variant="contained" disableElevation component={RouterLink} to={`/change-orders/${outcome.changeOrderId}/edit`}>
            Review Draft
          </Button>
        )}
        {state === 'ready' && canManage && (
          <Button size="small" variant="outlined" onClick={() => onCreate(order.id)}>Create Draft</Button>
        )}
        {state === 'charged' && canManage && (
          <Stack direction={{ xs: 'row', sm: 'column' }} spacing={0.75} sx={{ alignItems: { sm: 'flex-end' }, flexWrap: 'wrap' }}>
            {target && order.number && (
              <Button size="small" variant="contained" disableElevation disabled={outcome.writing} onClick={() => onWritePo(order.id)}>
                {outcome.writing ? 'Writing…' : `Write PO # on ${target.number || 'it'}`}
              </Button>
            )}
            <Button size="small" color="inherit" disabled={outcome.writing} onClick={() => onCreateAnyway(order.id)}>
              Create Draft anyway
            </Button>
          </Stack>
        )}
        {(state === 'review' || state === 'failed') && canManage && (
          <Button
            size="small"
            variant="contained"
            disableElevation
            component={RouterLink}
            to={reviewPath(item.jobId, item.file.id, order.id)}
          >
            Finish in the form
          </Button>
        )}
      </Box>
    </Box>
  )
}

/** Choosing the Job of a PDF: the suggested ones first, then the Jobs of the same builder, then the rest. */
function JobPicker({ item, jobs, busy, onChoose, onCancel }) {
  const options = useMemo(() => jobsToAssign({ orders: item.orders }, jobs, item.match ?? { suggestions: [] }), [item.orders, item.match, jobs])
  const suggested = item.match?.jobId ? options.find((option) => String(option.job.id) === String(item.match.jobId)) ?? null : null
  const [chosen, setChosen] = useState(suggested)
  const printed = poPrintedProject(item.orders)

  return (
    <Box sx={{ p: 1.5, borderRadius: 1.5, bgcolor: 'action.hover' }}>
      <Typography variant="body2" fontWeight={700}>Which Job is this PO for?</Typography>
      <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0, mb: 1.25 }}>
        {printed ? `The PO prints: ${printed}. ` : ''}
        {suggested
          ? `Suggested because ${item.match.reason}. Confirm it or choose another.`
          : 'No Job of the app matches what it prints. It is kept here until you choose.'}
      </Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'flex-start' } }}>
        <Autocomplete
          size="small"
          sx={{ flex: 1, minWidth: 0 }}
          options={options}
          groupBy={(option) => option.group}
          value={chosen}
          onChange={(_event, value) => setChosen(value)}
          getOptionLabel={(option) => jobFullLabel(option.job)}
          isOptionEqualToValue={(option, value) => String(option.job.id) === String(value.job.id)}
          renderInput={(params) => (
            <TextField
              {...params}
              placeholder="Search by Job #, Builder or Community"
              slotProps={{
                ...params.slotProps,
                htmlInput: { ...params.slotProps.htmlInput, 'aria-label': `Job of ${item.name}` },
              }}
            />
          )}
        />
        <Button
          variant="contained"
          disableElevation
          disabled={!chosen || busy}
          onClick={() => onChoose(chosen.job.id)}
          sx={{ whiteSpace: 'nowrap' }}
        >
          {busy ? 'Filing…' : suggested && chosen === suggested ? 'Yes, this Job' : 'File under this Job'}
        </Button>
        {onCancel && <Button color="inherit" onClick={onCancel} disabled={busy}>Cancel</Button>}
      </Stack>
    </Box>
  )
}

/**
 * One PDF of the "upload the PO first" screen: where it is at (uploading, being read), its Job (worked
 * out, or to choose) and every order read from it with the Draft it became or what it still needs.
 */
export default function PoImportCard({
  item, jobs, canManage, onChooseJob, onCreateDraft, onCreateAnyway, onWritePo, onReadAgain, onRemove, onDismiss, onOpen,
}) {
  const [menuAnchor, setMenuAnchor] = useState(null)
  const [changingJob, setChangingJob] = useState(false)
  const status = statusOf(item)
  const job = item.jobId ? jobs.find((candidate) => String(candidate.id) === String(item.jobId)) ?? null : null
  const outcomes = Object.values(item.outcomes)
  // Once an Extra / CO exists for it, the PDF stays with its Job: moving it would leave them apart.
  const canMove = canManage && item.phase === 'ready' && !item.busy
    && !outcomes.some((outcome) => ['created', 'exists', 'creating', 'charged'].includes(outcome.state))
  const working = item.phase === 'queued' || item.phase === 'uploading' || item.phase === 'reading'
  const closeMenu = () => setMenuAnchor(null)

  return (
    <Card variant="outlined" component="article" aria-label={item.name} sx={{ p: { xs: 1.75, sm: 2 } }}>
      <Stack direction="row" spacing={1.5} sx={{ alignItems: 'flex-start' }}>
        <Box
          aria-hidden
          sx={{
            width: 40, height: 40, flexShrink: 0, borderRadius: 1.5, display: 'grid', placeItems: 'center',
            bgcolor: 'primary.light', color: 'primary.main',
          }}
        >
          <PictureAsPdfRoundedIcon fontSize="small" />
        </Box>
        <Box sx={{ minWidth: 0, flex: 1 }}>
          {item.file ? (
            <Link
              component="button"
              type="button"
              variant="body2"
              fontWeight={700}
              underline="hover"
              color="text.primary"
              onClick={onOpen}
              sx={{ display: 'block', maxWidth: '100%', textAlign: 'left', overflowWrap: 'anywhere' }}
            >
              {item.name}
            </Link>
          ) : (
            <Typography variant="body2" fontWeight={700} sx={{ overflowWrap: 'anywhere' }}>{item.name}</Typography>
          )}
          <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0 }}>
            {[
              item.orders.length > 0 && plural(item.orders.length, 'order', 'orders'),
              item.file?.pageCount && plural(item.file.pageCount, 'page', 'pages'),
              item.file?.ocrPages?.length > 0 && 'scanned, read with OCR',
              item.reused && 'it was already uploaded',
            ].filter(Boolean).join(' · ') || (working ? 'Kept in Documents once it is read' : '')}
          </Typography>
          {/* On a narrow screen the status goes under the name, so the name keeps the width. */}
          <Chip
            size="small"
            label={status.label}
            color={status.color}
            variant={status.color === 'default' ? 'outlined' : 'filled'}
            sx={{ display: { xs: 'inline-flex', sm: 'none' }, mt: 0.5 }}
          />
        </Box>
        <Chip
          size="small"
          label={status.label}
          color={status.color}
          variant={status.color === 'default' ? 'outlined' : 'filled'}
          sx={{ display: { xs: 'none', sm: 'inline-flex' } }}
        />
        {canManage && item.file && !working && (
          <>
            <Tooltip title="More">
              <IconButton size="small" aria-label={`More for ${item.name}`} onClick={(event) => setMenuAnchor(event.currentTarget)}>
                <MoreVertRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Menu anchorEl={menuAnchor} open={Boolean(menuAnchor)} onClose={closeMenu}>
              <MenuItem onClick={() => { closeMenu(); onOpen() }}>Open the PDF</MenuItem>
              <MenuItem onClick={() => { closeMenu(); onReadAgain() }}>Read it again</MenuItem>
              {canMove && item.jobId && (
                <MenuItem onClick={() => { closeMenu(); setChangingJob(true) }}>Change its Job</MenuItem>
              )}
              {item.jobId && <MenuItem onClick={() => { closeMenu(); onDismiss() }}>Hide from this list</MenuItem>}
              <MenuItem onClick={() => { closeMenu(); onRemove() }} sx={{ color: 'error.main' }}>Delete the PDF</MenuItem>
            </Menu>
          </>
        )}
      </Stack>

      {working && (
        <Box sx={{ mt: 1.5 }} role="status" aria-live="polite">
          <Typography variant="caption" color="text.secondary">
            {item.phase === 'queued' ? 'Waiting for its turn: two PDFs are read at a time.'
              : item.phase === 'uploading' ? 'Uploading…' : 'Reading the PO with AI… it can take up to a minute.'}
          </Typography>
          <LinearProgress
            variant={item.phase === 'queued' ? 'determinate' : 'indeterminate'}
            value={0}
            sx={{ mt: 0.5, borderRadius: 1 }}
          />
        </Box>
      )}

      {item.phase === 'failed' && (
        <Alert
          severity="error"
          sx={{ mt: 1.5 }}
          action={canManage && item.file ? <Button color="inherit" size="small" onClick={onReadAgain}>Try again</Button> : undefined}
        >
          {item.error || 'The PDF could not be read.'}
        </Alert>
      )}
      {item.phase !== 'failed' && item.error && <Alert severity="error" sx={{ mt: 1.5 }}>{item.error}</Alert>}

      {item.phase === 'ready' && (
        <Stack spacing={1.5} sx={{ mt: 1.5 }}>
          {job && !changingJob && (
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', minWidth: 0 }}>
              <WorkOutlineRoundedIcon fontSize="small" color="action" />
              <Box sx={{ minWidth: 0 }}>
                <Typography variant="body2" fontWeight={650} noWrap>{jobFullLabel(job)}</Typography>
                {(item.jobChosen || item.jobReason) && (
                  <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0 }}>
                    {item.jobChosen ? 'You chose this Job.' : `Job found: ${item.jobReason}.`}
                  </Typography>
                )}
              </Box>
            </Stack>
          )}
          {canManage && (!item.jobId || changingJob) && (
            <JobPicker
              item={item}
              jobs={jobs}
              busy={item.busy}
              onChoose={async (jobId) => {
                await onChooseJob(jobId)
                setChangingJob(false)
              }}
              onCancel={changingJob ? () => setChangingJob(false) : undefined}
            />
          )}
          {!canManage && !item.jobId && (
            <Typography variant="body2" color="text.secondary">Waiting for someone to choose its Job.</Typography>
          )}

          <Box component="ul" aria-label={`Orders in ${item.name}`} sx={{ m: 0, p: 0, listStyle: 'none' }}>
            {item.orders.map((order) => (
              <OrderRow
                key={order.id}
                item={item}
                order={order}
                outcome={item.outcomes[order.id]}
                canManage={canManage}
                onCreate={onCreateDraft}
                onCreateAnyway={onCreateAnyway}
                onWritePo={onWritePo}
              />
            ))}
          </Box>
        </Stack>
      )}
    </Card>
  )
}
