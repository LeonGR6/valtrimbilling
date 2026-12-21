import { useEffect, useMemo, useState } from 'react'
import { Link as RouterLink, useSearchParams } from 'react-router-dom'
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  Drawer,
  Link,
  IconButton,
  InputAdornment,
  MenuItem,
  Stack,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded'
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded'
import InboxRoundedIcon from '@mui/icons-material/InboxRounded'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'

import {
  CatalogEmptyState,
  CatalogPageHeader,
  CatalogSkeletonRows,
  StatusTabs,
} from '../../../components/common/CatalogPage'
import { ADMIN_ROLES, canWork } from '../../auth/authorization/roleAccess.js'
import { useAuth } from '../../auth/context/useAuth.js'
import { useBuilders } from '../../builders/context/useBuilders.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { jobSequenceSheetPath } from '../../jobs/utils/jobRoutes.js'
import {
  BADGE_HELP,
  KIND_LABELS,
  LINK_STATUS_HELP,
  LINK_STATUS_LABELS,
  ORDER_STATUS_HELP,
  NO_BUILDER,
  RESPONSE_TARGETS,
  buildResponse,
  builderChoices,
  factsOf,
  filterInbox,
  filterOrders,
  hasReversalLines,
  kindHelp,
  linesOf,
  responsesFor,
  reviewHelp,
  reviewedHelp,
} from '../services/hyphenOrderRecord.js'
import {
  assignHyphenAccount,
  assignHyphenSubdivisionJob,
  getHyphenMessage,
  getHyphenOrder,
  listHyphenMessages,
  listHyphenOrders,
  relinkHyphenOrders,
  reviewHyphenMessage,
} from '../services/hyphenOrdersRepository.js'
import { formatUsd } from '../../../utils/format.js'
import HyphenSheets from './HyphenSheets.jsx'

const KIND_COLORS = {
  ORDER: 'primary',
  CHANGE_ORDER: 'warning',
  GOODS_RECEIPT: 'success',
  UNKNOWN: 'default',
}

const money = (value) => (value === null || value === undefined
  ? '—'
  : formatUsd(value))

const dateTime = (value) => (value
  ? new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  : '—')

const shortDate = (value) => (value ? value.slice(0, 10) : null)

function KindChip({ row }) {
  const label = row.kindLabel + (row.kind === 'CHANGE_ORDER' && row.changeOrderSequence ? ` #${row.changeOrderSequence}` : '')
  return (
    <Tooltip title={kindHelp(row)}>
      <Chip
        size="small"
        variant="outlined"
        label={label}
        color={row.isCancellation ? 'error' : (KIND_COLORS[row.kind] ?? 'default')}
        sx={{ fontWeight: 600 }}
      />
    </Tooltip>
  )
}

function Fact({ label, value }) {
  if (value === null || value === undefined || value === '') return null
  return (
    <Box>
      <Typography variant="caption" color="text.secondary">{label}</Typography>
      <Typography variant="body2" sx={{ fontWeight: 600, wordBreak: 'break-word' }}>{value}</Typography>
    </Box>
  )
}

function LinesTable({ detail }) {
  const lines = linesOf(detail.payload)
  if (!lines.length) return <Typography variant="body2" color="text.secondary">No lines.</Typography>
  const receipt = detail.kind === 'GOODS_RECEIPT'

  return (
    <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1 }}>
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>Line</TableCell>
            {!receipt && <TableCell>Description</TableCell>}
            {receipt
              ? ['Received', 'Damaged', 'Returned', 'Unusable', 'Cancelled'].map((label) => (
                <TableCell key={label} align="right">{label}</TableCell>
              ))
              : (
                <>
                  <TableCell align="right">Qty</TableCell>
                  <TableCell align="right">Unit price</TableCell>
                  <TableCell align="right">Total</TableCell>
                </>
              )}
          </TableRow>
        </TableHead>
        <TableBody>
          {lines.map((line) => (
            <TableRow key={line.key} sx={(line.quantity ?? 0) < 0 ? { bgcolor: 'action.hover' } : undefined}>
              <TableCell sx={{ verticalAlign: 'top', whiteSpace: 'nowrap' }}>
                <Typography variant="body2">{line.lineNum ?? '—'}</Typography>
                {line.sku && <Typography variant="caption" color="text.secondary">{line.sku}</Typography>}
              </TableCell>
              {!receipt && (
                <TableCell sx={{ verticalAlign: 'top' }}>
                  <Typography variant="body2">{line.description ?? '—'}</Typography>
                  {line.options.map((option, index) => (
                    <Typography key={`${option.name}-${index}`} variant="caption" color="text.secondary" component="div">
                      {option.name}
                      {option.locations.map((location) => [
                        location.location,
                        location.quantity && location.quantity !== '0' ? `×${location.quantity}` : null,
                        location.preferences.length ? `(${location.preferences.join(', ')})` : null,
                      ].filter(Boolean).join(' ')).filter(Boolean).map((text) => ` · ${text}`).join('')}
                    </Typography>
                  ))}
                </TableCell>
              )}
              {receipt
                ? ['received', 'damaged', 'returned', 'unusable', 'cancelled'].map((field) => (
                  <TableCell key={field} align="right">{line.received?.[field] ?? '—'}</TableCell>
                ))
                : (
                  <>
                    <TableCell align="right" sx={{ verticalAlign: 'top' }}>{line.quantity ?? '—'} {line.unit}</TableCell>
                    <TableCell align="right" sx={{ verticalAlign: 'top' }}>{money(line.unitPrice)}</TableCell>
                    <TableCell align="right" sx={{ verticalAlign: 'top', fontWeight: 600 }}>{money(line.total)}</TableCell>
                  </>
                )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  )
}

function ResponsePanel({ detail }) {
  const kinds = responsesFor(detail)
  const [kind, setKind] = useState(null)
  const [copied, setCopied] = useState(false)
  const text = useMemo(
    () => (kind ? JSON.stringify(buildResponse(kind, detail), null, 2) : ''),
    [kind, detail],
  )

  if (!kinds.length) return null
  const target = kind ? RESPONSE_TARGETS[kind] : null
  const fileName = kind ? `${kind}-${detail.orderId}${detail.changeOrderSequence ? `-${detail.changeOrderSequence}` : ''}.json` : ''

  const copy = async () => {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = fileName
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <Box>
      <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 1 }}>Prepare a response</Typography>
      <Stack direction="row" spacing={1} sx={{ mb: 1.5, flexWrap: 'wrap' }}>
        {kinds.map((value) => (
          <Button
            key={value}
            size="small"
            variant={kind === value ? 'contained' : 'outlined'}
            onClick={() => setKind(value)}
          >
            {RESPONSE_TARGETS[value].label}
          </Button>
        ))}
      </Stack>
      {kind && (
        <>
          <Alert severity="info" sx={{ mb: 1 }}>
            Every line accepted at Hyphen&apos;s quantity and price. Review it, then send it from Postman to
            {' '}<strong>…/inbound/v1/{target.endpoint}</strong>.
            {kind === 'asn' && ' Delivered today, complete order.'}
            {kind !== 'asn' && detail.kind === 'ORDER' && ' Send it before any Change Order Response of this order.'}
          </Alert>
          {kind === 'asn' && hasReversalLines(detail) && (
            <Alert severity="warning" sx={{ mb: 1 }}>
              This Change Order undoes lines (quantity -1). The line they undo is still in the ASN: remove it before sending.
            </Alert>
          )}
          <TextField
            value={text}
            multiline
            fullWidth
            minRows={8}
            maxRows={18}
            slotProps={{ input: { readOnly: true, sx: { fontFamily: 'monospace', fontSize: 12 } } }}
          />
          <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
            <Button size="small" startIcon={<ContentCopyRoundedIcon />} onClick={copy}>
              {copied ? 'Copied' : 'Copy'}
            </Button>
            <Button size="small" startIcon={<DownloadRoundedIcon />} onClick={download}>Download</Button>
          </Stack>
        </>
      )}
    </Box>
  )
}

function BuilderCell({ row }) {
  return (
    <>
      {row.valtrimBuilderName
        ? <Typography variant="body2" sx={{ fontWeight: 600 }}>{row.valtrimBuilderName}</Typography>
        : (
          <Tooltip title={BADGE_HELP.noValtrimBuilder}>
            <Chip size="small" color="warning" variant="outlined" label="No Valtrim Builder" />
          </Tooltip>
        )}
      <Typography variant="caption" color="text.secondary" component="div" noWrap title={row.builderName ?? ''} sx={{ maxWidth: 220 }}>
        {[row.builderName, row.accountNumber].filter(Boolean).join(' · ')}
      </Typography>
    </>
  )
}

// Which Valtrim Builder the Hyphen account of this message belongs to. The
// choice is saved for the account, so every message from it follows.
function BuilderPanel({ row, onSaved }) {
  const { builders } = useBuilders()
  const [builderId, setBuilderId] = useState(row.builderId === null ? '' : String(row.builderId))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const choices = useMemo(
    () => builders
      .filter((builder) => builder.isActive !== false || builder.id === row.builderId)
      .sort((a, b) => a.name.localeCompare(b.name)),
    [builders, row.builderId],
  )
  const changed = builderId !== (row.builderId === null ? '' : String(row.builderId))

  if (!row.accountNumber) return null

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await assignHyphenAccount(row.accountNumber, builderId === '' ? null : Number(builderId))
      onSaved()
    } catch (saveError) {
      setError(saveError.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Box>
      <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5 }}>Valtrim Builder</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        Hyphen account {row.accountNumber}{row.builderName ? ` (${row.builderName})` : ''}. The Builder chosen here applies to every message from this account.
      </Typography>
      {row.builderId === null && (
        <Alert severity="warning" sx={{ mb: 1 }}>This Hyphen account is not tied to a Valtrim Builder yet.</Alert>
      )}
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <TextField
          select
          size="small"
          label="Builder"
          value={builderId}
          onChange={(event) => setBuilderId(event.target.value)}
          sx={{ minWidth: 280 }}
        >
          <MenuItem value=""><em>Not assigned</em></MenuItem>
          {choices.map((builder) => (
            <MenuItem key={builder.id} value={String(builder.id)}>{builder.name}</MenuItem>
          ))}
        </TextField>
        <Button variant="contained" size="small" disabled={!changed || saving} onClick={save}>Save</Button>
      </Stack>
      {error && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}
    </Box>
  )
}

function ReviewPanel({ detail, onSaved }) {
  const [note, setNote] = useState(detail.reviewNote ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const reviewed = Boolean(detail.reviewedAt)

  const save = async (nextReviewed) => {
    setSaving(true)
    setError(null)
    try {
      await reviewHyphenMessage(detail.id, { reviewed: nextReviewed, note })
      onSaved()
    } catch (saveError) {
      setError(saveError.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Box>
      <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 1 }}>Review</Typography>
      {reviewed && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          Reviewed {dateTime(detail.reviewedAt)}{detail.reviewedByName ? ` by ${detail.reviewedByName}` : ''}.
        </Typography>
      )}
      <TextField
        label="Note"
        placeholder="e.g. Order Response sent, correlationId …"
        value={note}
        onChange={(event) => setNote(event.target.value)}
        multiline
        minRows={2}
        fullWidth
        size="small"
        slotProps={{ htmlInput: { maxLength: 2000 } }}
      />
      {error && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}
      <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
        <Button variant="contained" size="small" disabled={saving} onClick={() => save(true)}>
          {reviewed ? 'Save note' : 'Mark reviewed'}
        </Button>
        {reviewed && (
          <Button size="small" disabled={saving} onClick={() => save(false)}>Back to pending</Button>
        )}
      </Stack>
    </Box>
  )
}

function MessageDrawer({ messageId, row, onClose, onChanged }) {
  const [detail, setDetail] = useState(null)
  const [error, setError] = useState(null)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    let active = true
    getHyphenMessage(messageId)
      .then((data) => { if (active) { setDetail(data); setError(null) } })
      .catch((loadError) => { if (active) setError(loadError.message) })
    return () => { active = false }
  }, [messageId, version])

  const facts = detail ? factsOf(detail) : null
  const cancellation = facts?.purpose?.toLowerCase() === 'cancellation'
  const chipRow = detail ? {
    kind: detail.kind,
    kindLabel: cancellation ? 'Cancellation' : (KIND_LABELS[detail.kind] ?? detail.kind),
    isCancellation: cancellation,
    changeOrderSequence: detail.changeOrderSequence,
  } : null

  return (
    <Drawer anchor="right" open onClose={onClose}>
      <Box sx={{ width: { xs: '100vw', md: 720 }, p: 3 }} role="region" aria-label="Hyphen message">
        <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
          <Typography variant="h6" sx={{ fontWeight: 800 }}>
            {detail ? `Hyphen ${detail.orderId ?? 'message'}` : 'Hyphen message'}
          </Typography>
          <IconButton onClick={onClose} aria-label="Close"><CloseRoundedIcon /></IconButton>
        </Stack>
        {error && <Alert severity="error">{error}</Alert>}
        {!detail && !error && <CircularProgress size={28} />}
        {detail && (
          <Stack spacing={2.5}>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <KindChip row={chipRow} />
              {facts.changeType && (
                <Tooltip title={BADGE_HELP.changeType}>
                  <Chip size="small" label={facts.changeType} />
                </Tooltip>
              )}
              {detail.environment !== 'PROD' && (
                <Tooltip title={BADGE_HELP.environment}>
                  <Chip size="small" color="warning" label={detail.environment} />
                </Tooltip>
              )}
              <Typography variant="body2" color="text.secondary">
                Received {dateTime(detail.receivedAt)} · message {detail.id}
              </Typography>
            </Stack>

            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(3, 1fr)' }, gap: 1.5 }}>
              <Fact label="PO" value={facts.poNumber} />
              <Fact label="Builder" value={row?.valtrimBuilderName ?? facts.builderName} />
              <Fact label="Community" value={facts.subdivision} />
              <Fact label="Lot" value={facts.lot} />
              <Fact label="Plan" value={facts.plan} />
              <Fact label="Elevation · swing" value={[facts.elevation, facts.swing].filter(Boolean).join(' · ') || null} />
              <Fact label="Address" value={[facts.street, facts.city].filter(Boolean).join(', ') || null} />
              <Fact label="Task" value={facts.taskName} />
              <Fact label="Dates" value={[shortDate(facts.startDate), shortDate(facts.endDate)].filter(Boolean).join(' → ') || null} />
              <Fact label="Issued (Central time)" value={facts.issueDate?.replace('T', ' ')} />
              <Fact label="Order total" value={facts.orderTotal === null ? null : money(facts.orderTotal)} />
              <Fact label="Delivery complete" value={facts.deliveryComplete} />
              <Fact label="Receipt" value={detail.receiptId} />
            </Box>

            {facts.note && <Alert severity="info">{facts.note}</Alert>}

            <Box>
              <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 1 }}>Lines</Typography>
              <LinesTable detail={detail} />
            </Box>

            {facts.options.length > 0 && (
              <Box>
                <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5 }}>Options</Typography>
                {facts.options.map((option, index) => (
                  <Typography key={`${option.name}-${index}`} variant="body2">
                    <strong>{option.name}</strong>{option.descriptions.length ? ` — ${option.descriptions.join(' · ')}` : ''}
                  </Typography>
                ))}
              </Box>
            )}

            {row?.accountNumber && (
              <>
                <Divider />
                <BuilderPanel
                  key={`${row.accountNumber}-${row.builderId ?? 'none'}`}
                  row={row}
                  onSaved={onChanged}
                />
              </>
            )}
            <Divider />
            <ResponsePanel detail={detail} />
            <Divider />
            <ReviewPanel
              key={`${detail.id}-${detail.reviewedAt ?? 'pending'}`}
              detail={detail}
              onSaved={() => { setVersion((value) => value + 1); onChanged() }}
            />
          </Stack>
        )}
      </Box>
    </Drawer>
  )
}

const ORDER_STATUS_COLORS = {
  OPEN: 'primary',
  COMPLETE: 'success',
  CANCELLED: 'error',
}

function OrderStatusChip({ row }) {
  return (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5 }}>
      <Tooltip title={ORDER_STATUS_HELP[row.status] ?? ''}>
        <Chip
          size="small"
          variant="outlined"
          label={row.statusLabel}
          color={ORDER_STATUS_COLORS[row.status] ?? 'default'}
          sx={{ fontWeight: 600 }}
        />
      </Tooltip>
      {row.needsReview && (
        <Tooltip title={reviewHelp(row.reviewReasons)}>
          <Chip size="small" color="warning" label="Review" />
        </Tooltip>
      )}
    </Stack>
  )
}

// The Valtrim Job and Lot an order was tied to, or why it was not.
function LinkCell({ row }) {
  if (row.linkStatus === 'LINKED') {
    return (
      <>
        <Typography variant="body2">Job {row.jobCode} · {row.jobCommunity}</Typography>
        <Typography variant="caption" color="text.secondary">Lot {row.lotNumber}</Typography>
      </>
    )
  }
  if (!row.linkStatus || row.linkStatus === 'NO_DATA') {
    return <Typography variant="body2" color="text.disabled">—</Typography>
  }
  return (
    <>
      <Tooltip title={LINK_STATUS_HELP[row.linkStatus] ?? ''}>
        <Chip size="small" color="warning" variant="outlined" label={LINK_STATUS_LABELS[row.linkStatus] ?? row.linkStatus} />
      </Tooltip>
      {row.jobCode && (
        <Typography variant="caption" color="text.secondary" component="div">Job {row.jobCode} · {row.jobCommunity}</Typography>
      )}
    </>
  )
}

// The Valtrim Job of the order's Hyphen subdivision, and the Lot address it filled. The Job chosen
// here applies to every order of the subdivision.
function JobLinkPanel({ row, order, onSaved }) {
  const { jobs } = useJobs()
  const [jobId, setJobId] = useState(row.jobId === null ? '' : String(row.jobId))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const choices = useMemo(
    () => jobs
      .filter((job) => (row.builderId === null || job.builderId === row.builderId) && (job.isActive || job.id === row.jobId))
      .sort((a, b) => String(a.community ?? '').localeCompare(String(b.community ?? '')) || String(a.code).localeCompare(String(b.code))),
    [jobs, row.builderId, row.jobId],
  )
  const changed = jobId !== (row.jobId === null ? '' : String(row.jobId))

  if (!row.accountNumber || !row.subdivision) return null

  // The Sequence Sheet Phase that holds the Lot.
  const sequenceSheetPath = row.jobId !== null && order.job_builder_id != null && order.lot_phase_id != null
    ? jobSequenceSheetPath(order.job_builder_id, row.jobId, order.lot_phase_id)
    : null

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await assignHyphenSubdivisionJob(row.accountNumber, row.subdivision, jobId === '' ? null : Number(jobId))
      onSaved()
    } catch (saveError) {
      setError(saveError.message)
      setSaving(false)
    }
  }

  return (
    <Box>
      <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5 }}>Valtrim Job and Lot</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        Hyphen community &quot;{row.subdivision}&quot;. The Job chosen here applies to every order of this community.
      </Typography>
      {row.linkStatus === 'LINKED' && (
        <Alert severity="success" sx={{ mb: 1 }}>
          {sequenceSheetPath ? (
            <Link component={RouterLink} to={sequenceSheetPath} color="inherit" underline="hover" sx={{ fontWeight: 600 }}>
              Linked to Job {row.jobCode} · {row.jobCommunity}, Lot {row.lotNumber}.
            </Link>
          ) : (
            <>Linked to Job {row.jobCode} · {row.jobCommunity}, Lot {row.lotNumber}.</>
          )}
        </Alert>
      )}
      {row.linkStatus === 'NO_JOB' && (
        <Alert severity="warning" sx={{ mb: 1 }}>This community is not tied to a Valtrim Job yet.</Alert>
      )}
      {row.linkStatus === 'NO_LOT' && (
        <Alert severity="warning" sx={{ mb: 1 }}>
          Job {row.jobCode} has no active Lot {row.lot}. Add it to the Sequence Sheet, then use Match Lots again.
        </Alert>
      )}
      {row.linkStatus === 'SEVERAL_LOTS' && (
        <Alert severity="warning" sx={{ mb: 1 }}>Job {row.jobCode} has more than one active Lot {row.lot}.</Alert>
      )}
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1.5, mb: 1.5 }}>
        <Fact label="House address (Hyphen)" value={row.address} />
        <Fact
          label={`Lot address in Valtrim${order.lot_address_source === 'MANUAL' ? ' (entered by hand)' : order.lot_address_source === 'HYPHEN' ? ' (from Hyphen)' : ''}`}
          value={row.lotId ? order.lot_address ?? null : null}
        />
      </Box>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <TextField
          select
          size="small"
          label="Valtrim Job"
          value={jobId}
          onChange={(event) => setJobId(event.target.value)}
          sx={{ minWidth: 280 }}
        >
          <MenuItem value=""><em>Not assigned</em></MenuItem>
          {choices.map((job) => (
            <MenuItem key={job.id} value={String(job.id)}>Job {job.code} · {job.community}</MenuItem>
          ))}
        </TextField>
        <Button variant="contained" size="small" disabled={!changed || saving} onClick={save}>Save</Button>
      </Stack>
      {error && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}
    </Box>
  )
}

function OrderDrawer({ orderId, row, onClose, onOpenMessage, onChanged }) {
  const [order, setOrder] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    let active = true
    getHyphenOrder(orderId)
      .then((data) => { if (active) { setOrder(data); setError(null) } })
      .catch((loadError) => { if (active) setError(loadError.message) })
    return () => { active = false }
  }, [orderId])

  const lines = order?.lines ?? []
  const messages = order?.messages ?? []

  return (
    <Drawer anchor="right" open onClose={onClose}>
      <Box sx={{ width: { xs: '100vw', md: 760 }, p: 3 }} role="region" aria-label="Hyphen order">
        <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
          <Typography variant="h6" sx={{ fontWeight: 800 }}>Hyphen order {orderId}</Typography>
          <IconButton onClick={onClose} aria-label="Close"><CloseRoundedIcon /></IconButton>
        </Stack>
        {error && <Alert severity="error">{error}</Alert>}
        {!order && !error && <CircularProgress size={28} />}
        {order && row && (
          <Stack spacing={2.5}>
            <OrderStatusChip row={row} />
            {row.needsReview && (
              <Alert severity="warning">{row.reviewReasons.join(' ')}</Alert>
            )}
            {!row.hasOriginal && (
              <Alert severity="info">
                Only a Goods Receipt arrived: the Order was issued before the integration, so its community, Lot and lines are unknown.
              </Alert>
            )}

            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(3, 1fr)' }, gap: 1.5 }}>
              <Fact label="PO" value={row.poNumber} />
              <Fact label="Builder" value={row.valtrimBuilderName ?? row.builderName} />
              <Fact label="Hyphen account" value={row.accountNumber} />
              <Fact label="Community" value={row.subdivision} />
              <Fact label="Lot" value={row.lot} />
              <Fact label="Plan" value={row.plan} />
              <Fact label="Elevation · swing" value={[order.elevation, order.swing].filter(Boolean).join(' · ') || null} />
              <Fact label="Hyphen job" value={order.job_num} />
              <Fact label="Task" value={row.taskName} />
              <Fact label="Order type" value={row.orderType} />
              <Fact label="Dates" value={[row.startDate, row.endDate].filter(Boolean).join(' → ') || null} />
              <Fact label="Issued (Central time)" value={row.issueDate?.replace('T', ' ')} />
              <Fact label="Order total" value={row.hasOriginal ? money(row.orderTotal) : null} />
              <Fact label="Completed (Central time)" value={row.completedAt?.replace('T', ' ')} />
              <Fact label="Cancelled" value={row.cancelledAt ? dateTime(row.cancelledAt) : null} />
            </Box>

            <JobLinkPanel row={row} order={order} onSaved={onChanged} />

            {order.notes?.length > 0 && (
              <Alert severity="info">{order.notes.join(' · ')}</Alert>
            )}

            {lines.length > 0 && (
              <Box>
                <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 1 }}>Lines</Typography>
                <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1 }}>
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>Line</TableCell>
                        <TableCell>Description</TableCell>
                        <TableCell align="right">Qty</TableCell>
                        <TableCell align="right">Unit price</TableCell>
                        <TableCell align="right">Total</TableCell>
                        <TableCell align="right">Received</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {lines.map((line) => (
                        <TableRow key={line.line_num} sx={Number(line.quantity) < 0 ? { bgcolor: 'action.hover' } : undefined}>
                          <TableCell sx={{ verticalAlign: 'top', whiteSpace: 'nowrap' }}>
                            <Typography variant="body2">{line.line_num}</Typography>
                            {line.sku && <Typography variant="caption" color="text.secondary">{line.sku}</Typography>}
                          </TableCell>
                          <TableCell sx={{ verticalAlign: 'top' }}>
                            {line.description ?? '—'}
                            {line.changed && (
                              <Tooltip title={BADGE_HELP.changedLine}>
                                <Chip size="small" color="warning" label="Changed" sx={{ ml: 1 }} />
                              </Tooltip>
                            )}
                          </TableCell>
                          <TableCell align="right" sx={{ verticalAlign: 'top' }}>{line.quantity ?? '—'} {line.unit}</TableCell>
                          <TableCell align="right" sx={{ verticalAlign: 'top' }}>{money(line.unit_price === null ? null : Number(line.unit_price))}</TableCell>
                          <TableCell align="right" sx={{ verticalAlign: 'top', fontWeight: 600 }}>{money(line.total === null ? null : Number(line.total))}</TableCell>
                          <TableCell align="right" sx={{ verticalAlign: 'top' }}>{line.received ?? '—'}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TableContainer>
              </Box>
            )}

            <Box>
              <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 1 }}>Messages</Typography>
              <Stack divider={<Divider flexItem />} sx={{ border: 1, borderColor: 'divider', borderRadius: 1 }}>
                {messages.map((message) => {
                  const cancellation = message.purpose?.toLowerCase() === 'cancellation'
                  return (
                    <Stack
                      key={message.id}
                      direction="row"
                      spacing={1.5}
                      onClick={() => onOpenMessage(message.id)}
                      sx={{ px: 1.5, py: 1, alignItems: 'center', cursor: 'pointer', '&:hover': { bgcolor: 'action.hover' } }}
                    >
                      <KindChip
                        row={{
                          kind: message.kind,
                          kindLabel: cancellation ? 'Cancellation' : (KIND_LABELS[message.kind] ?? message.kind),
                          isCancellation: cancellation,
                          changeOrderSequence: message.change_order_sequence,
                        }}
                      />
                      <Typography variant="body2" sx={{ flex: 1 }}>
                        {[message.change_type, message.buyer_status].filter(Boolean).join(' · ') || ' '}
                      </Typography>
                      {message.process_error && (
                        <Tooltip title={BADGE_HELP.processError}>
                          <Chip size="small" color="error" label="Error" />
                        </Tooltip>
                      )}
                      <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
                        {dateTime(message.received_at)}
                      </Typography>
                      {message.reviewed_at ? (
                        <Tooltip title={reviewedHelp(message.review_note)}>
                          <Chip size="small" color="success" variant="outlined" label="Reviewed" />
                        </Tooltip>
                      ) : (
                        <Tooltip title={BADGE_HELP.pending}>
                          <Chip size="small" color="warning" label="Pending" />
                        </Tooltip>
                      )}
                    </Stack>
                  )
                })}
              </Stack>
            </Box>
          </Stack>
        )}
      </Box>
    </Drawer>
  )
}

function Filters({ builder, onBuilder, choices, search, onSearch }) {
  return (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
      <TextField
        select
        size="small"
        label="Builder"
        value={builder}
        onChange={(event) => onBuilder(event.target.value)}
        sx={{ minWidth: 220 }}
      >
        <MenuItem value="all">All Builders</MenuItem>
        {choices.builders.map((choice) => (
          <MenuItem key={choice.id} value={String(choice.id)}>{choice.name}</MenuItem>
        ))}
        {choices.unassigned > 0 && (
          <MenuItem value={NO_BUILDER}>No Valtrim Builder ({choices.unassigned})</MenuItem>
        )}
      </TextField>
      <TextField
        size="small"
        placeholder="Search order, PO, community, Lot…"
        value={search}
        onChange={(event) => onSearch(event.target.value)}
        sx={{ minWidth: { md: 320 } }}
        slotProps={{
          input: {
            startAdornment: <InputAdornment position="start"><SearchRoundedIcon fontSize="small" /></InputAdornment>,
          },
        }}
      />
    </Stack>
  )
}

function EmptyRow({ columns, hasRows }) {
  return (
    <TableRow>
      <TableCell colSpan={columns}>
        <CatalogEmptyState
          icon={<InboxRoundedIcon color="disabled" sx={{ fontSize: 36 }} aria-hidden="true" />}
          title={hasRows ? 'Nothing matches' : 'Nothing from Hyphen yet'}
          description={hasRows ? 'Try another search or status.' : 'Orders appear here as soon as Hyphen sends them.'}
        />
      </TableCell>
    </TableRow>
  )
}

function OrdersTable({ rows, openOrderId, onOpen }) {
  const [status, setStatus] = useState('open')
  const [search, setSearch] = useState('')
  const [builder, setBuilder] = useState('all')
  const counts = useMemo(() => ({
    open: rows?.filter((row) => row.status === 'OPEN').length ?? 0,
    complete: rows?.filter((row) => row.status === 'COMPLETE').length ?? 0,
    cancelled: rows?.filter((row) => row.status === 'CANCELLED').length ?? 0,
    review: rows?.filter((row) => row.needsReview).length ?? 0,
    all: rows?.length ?? 0,
  }), [rows])
  const choices = useMemo(() => builderChoices(rows ?? []), [rows])
  const visible = useMemo(() => filterOrders(rows ?? [], { status, search, builder }), [rows, status, search, builder])

  return (
    <>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ mb: 2, alignItems: { md: 'center' }, justifyContent: 'space-between' }}>
        <StatusTabs
          value={status}
          onChange={setStatus}
          label="Order status"
          options={[
            { value: 'open', label: 'Open', count: counts.open },
            { value: 'complete', label: 'Complete', count: counts.complete },
            { value: 'cancelled', label: 'Cancelled', count: counts.cancelled },
            { value: 'review', label: 'Needs review', count: counts.review },
            { value: 'all', label: 'All', count: counts.all },
          ]}
        />
        <Filters builder={builder} onBuilder={setBuilder} choices={choices} search={search} onSearch={setSearch} />
      </Stack>
      <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Last message</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Hyphen order · PO</TableCell>
              <TableCell>Builder</TableCell>
              <TableCell>Community · Lot</TableCell>
              <TableCell>Valtrim Job · Lot</TableCell>
              <TableCell>Task</TableCell>
              <TableCell align="right">Total</TableCell>
              <TableCell>Dates</TableCell>
              <TableCell align="right">Messages</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows === null && <CatalogSkeletonRows columns={10} />}
            {rows !== null && visible.length === 0 && <EmptyRow columns={10} hasRows={rows.length > 0} />}
            {visible.map((row) => (
              <TableRow key={row.id} hover onClick={() => onOpen(row.id)} sx={{ cursor: 'pointer' }} selected={row.id === openOrderId}>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{dateTime(row.lastMessageAt)}</TableCell>
                <TableCell><OrderStatusChip row={row} /></TableCell>
                <TableCell>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>{row.orderId}</Typography>
                  <Typography variant="caption" color="text.secondary">{row.poNumber ?? ''}</Typography>
                </TableCell>
                <TableCell><BuilderCell row={row} /></TableCell>
                <TableCell>
                  {row.hasOriginal ? (
                    <>
                      <Typography variant="body2">{row.subdivision ?? '—'}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {[row.lot && `Lot ${row.lot}`, row.plan].filter(Boolean).join(' · ')}
                      </Typography>
                    </>
                  ) : (
                    <Typography variant="caption" color="text.secondary">Receipt only (order before the integration)</Typography>
                  )}
                </TableCell>
                <TableCell><LinkCell row={row} /></TableCell>
                <TableCell sx={{ maxWidth: 220 }}>
                  <Typography variant="body2" noWrap title={row.taskName ?? ''}>{row.taskName ?? '—'}</Typography>
                </TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap', color: (row.orderTotal ?? 0) < 0 ? 'error.main' : undefined }}>
                  {row.hasOriginal ? money(row.orderTotal) : '—'}
                </TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>
                  {[row.startDate, row.endDate].filter(Boolean).join(' → ') || '—'}
                </TableCell>
                <TableCell align="right">
                  {row.messageCount}
                  {row.pendingMessages > 0 && (
                    <Typography variant="caption" color="warning.main" component="div">{row.pendingMessages} pending</Typography>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </>
  )
}

function MessagesTable({ rows, openMessageId, onOpen }) {
  const [status, setStatus] = useState('pending')
  const [search, setSearch] = useState('')
  const [builder, setBuilder] = useState('all')
  const counts = useMemo(() => ({
    pending: rows?.filter((row) => !row.reviewedAt).length ?? 0,
    reviewed: rows?.filter((row) => row.reviewedAt).length ?? 0,
    all: rows?.length ?? 0,
  }), [rows])
  const choices = useMemo(() => builderChoices(rows ?? []), [rows])
  const visible = useMemo(() => filterInbox(rows ?? [], { status, search, builder }), [rows, status, search, builder])

  return (
    <>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ mb: 2, alignItems: { md: 'center' }, justifyContent: 'space-between' }}>
        <StatusTabs
          value={status}
          onChange={setStatus}
          label="Review status"
          options={[
            { value: 'pending', label: 'Pending', count: counts.pending },
            { value: 'reviewed', label: 'Reviewed', count: counts.reviewed },
            { value: 'all', label: 'All', count: counts.all },
          ]}
        />
        <Filters builder={builder} onBuilder={setBuilder} choices={choices} search={search} onSearch={setSearch} />
      </Stack>
      <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Received</TableCell>
              <TableCell>Type</TableCell>
              <TableCell>Hyphen order · PO</TableCell>
              <TableCell>Builder</TableCell>
              <TableCell>Community · Lot</TableCell>
              <TableCell>Task</TableCell>
              <TableCell align="right">Total</TableCell>
              <TableCell>Dates</TableCell>
              <TableCell>Review</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows === null && <CatalogSkeletonRows columns={9} />}
            {rows !== null && visible.length === 0 && <EmptyRow columns={9} hasRows={rows.length > 0} />}
            {visible.map((row) => (
              <TableRow key={row.id} hover onClick={() => onOpen(row.id)} sx={{ cursor: 'pointer' }} selected={row.id === openMessageId}>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{dateTime(row.receivedAt)}</TableCell>
                <TableCell>
                  <KindChip row={row} />
                  {row.changeType && (
                    <Typography variant="caption" color="text.secondary" component="div">{row.changeType}</Typography>
                  )}
                </TableCell>
                <TableCell>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>{row.orderId ?? '—'}</Typography>
                  <Typography variant="caption" color="text.secondary">{row.poNumber ?? ''}</Typography>
                </TableCell>
                <TableCell><BuilderCell row={row} /></TableCell>
                <TableCell>
                  <Typography variant="body2">{row.subdivision ?? '—'}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    {[row.lot && `Lot ${row.lot}`, row.plan].filter(Boolean).join(' · ')}
                  </Typography>
                </TableCell>
                <TableCell sx={{ maxWidth: 220 }}>
                  <Typography variant="body2" noWrap title={row.taskName ?? ''}>{row.taskName ?? '—'}</Typography>
                </TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>{money(row.orderTotal)}</TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>
                  {[row.startDate, row.endDate].filter(Boolean).join(' → ') || '—'}
                </TableCell>
                <TableCell>
                  {row.reviewedAt ? (
                    <Tooltip title={reviewedHelp(row.reviewNote)}>
                      <Chip size="small" color="success" variant="outlined" label="Reviewed" />
                    </Tooltip>
                  ) : (
                    <Tooltip title={BADGE_HELP.pending}>
                      <Chip size="small" color="warning" label="Pending" />
                    </Tooltip>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </>
  )
}

const VIEWS = ['orders', 'messages', 'sheets']

// Scheduling owns the Sequence Sheets, so it gets that part alone. The database gives it nothing else of Hyphen.
function SchedulingHyphenOrders() {
  const [version, setVersion] = useState(0)
  const reload = () => setVersion((value) => value + 1)

  return (
    <Box>
      <CatalogPageHeader
        title="Hyphen Orders"
        subtitle="Hyphen fills in the Sequence Sheets from the builders' orders. Check them and confirm."
        actions={<Button variant="outlined" startIcon={<RefreshRoundedIcon />} onClick={reload}>Refresh</Button>}
      />
      <Box sx={{ px: { xs: 2.5, md: 4 }, py: 2 }}>
        <HyphenSheets version={version} onSaved={reload} />
      </Box>
    </Box>
  )
}

/** Admins see every order and message; Scheduling sees only the Sequence Sheets part. */
export default function HyphenOrders() {
  const { profile } = useAuth()
  return canWork(profile?.roles, ADMIN_ROLES) ? <AdminHyphenOrders /> : <SchedulingHyphenOrders />
}

function AdminHyphenOrders() {
  const [messages, setMessages] = useState(null)
  const [orders, setOrders] = useState(null)
  const [error, setError] = useState(null)
  const [version, setVersion] = useState(0)
  const [searchParams, setSearchParams] = useSearchParams()
  const view = VIEWS.includes(searchParams.get('view')) ? searchParams.get('view') : 'orders'
  const openMessageId = Number(searchParams.get('message')) || null
  const openOrderId = Number(searchParams.get('order')) || null

  useEffect(() => {
    let active = true
    Promise.all([listHyphenOrders(), listHyphenMessages()])
      .then(([orderRows, messageRows]) => {
        if (active) { setOrders(orderRows); setMessages(messageRows); setError(null) }
      })
      .catch((loadError) => {
        if (active) { setError(loadError.message); setOrders([]); setMessages([]) }
      })
    return () => { active = false }
  }, [version])

  const reload = () => setVersion((value) => value + 1)
  const [relinking, setRelinking] = useState(false)

  const setParams = (next) => {
    const params = {}
    if (next.view && next.view !== 'orders') params.view = next.view
    if (next.order) params.order = String(next.order)
    if (next.message) params.message = String(next.message)
    setSearchParams(params)
  }
  const current = { view, order: openOrderId, message: openMessageId }

  const openMessageRow = messages?.find((row) => row.id === openMessageId) ?? null
  const openOrderRow = orders?.find((row) => row.id === openOrderId) ?? null

  return (
    <Box>
      <CatalogPageHeader
        title="Hyphen Orders"
        subtitle="Orders Hyphen SupplyPro sends, each rebuilt from its messages (Order, Change Orders, cancellation, Goods Receipts). Homeowner details are left out."
        actions={(
          <Stack direction="row" spacing={1}>
            <Tooltip title="Ties every order to its Valtrim Job and Lot again, and fills Lot addresses. Use it after adding Lots or Jobs.">
              <span>
                <Button
                  variant="outlined"
                  color="inherit"
                  disabled={relinking}
                  onClick={async () => {
                    setRelinking(true)
                    try {
                      await relinkHyphenOrders()
                      setOrders(null)
                      reload()
                    } catch (relinkError) {
                      setError(relinkError.message)
                    } finally {
                      setRelinking(false)
                    }
                  }}
                >
                  {relinking ? 'Matching…' : 'Match Lots again'}
                </Button>
              </span>
            </Tooltip>
            <Button variant="outlined" startIcon={<RefreshRoundedIcon />} onClick={() => { setOrders(null); setMessages(null); reload() }}>
              Refresh
            </Button>
          </Stack>
        )}
      />
      <Box sx={{ px: { xs: 2.5, md: 4 }, py: 2 }}>
        <Tabs
          value={view}
          onChange={(event, value) => setParams({ view: value })}
          sx={{ mb: 2, borderBottom: 1, borderColor: 'divider' }}
        >
          <Tab value="orders" label={`Orders${orders ? ` (${orders.length})` : ''}`} />
          <Tab value="messages" label={`Messages${messages ? ` (${messages.length})` : ''}`} />
          <Tab value="sheets" label="Sequence Sheets" />
        </Tabs>

        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

        {view === 'orders' && (
          <OrdersTable rows={orders} openOrderId={openOrderId} onOpen={(id) => setParams({ ...current, order: id, message: null })} />
        )}
        {view === 'messages' && (
          <MessagesTable rows={messages} openMessageId={openMessageId} onOpen={(id) => setParams({ ...current, message: id })} />
        )}
        {view === 'sheets' && (
          <HyphenSheets version={version} onSaved={reload} />
        )}
      </Box>

      {openOrderId && (
        <OrderDrawer
          key={`${openOrderId}-${version}`}
          orderId={openOrderId}
          row={openOrderRow}
          onClose={() => setParams({ ...current, order: null, message: null })}
          onOpenMessage={(id) => setParams({ ...current, message: id })}
          onChanged={reload}
        />
      )}
      {openMessageId && (
        <MessageDrawer
          key={openMessageId}
          messageId={openMessageId}
          row={openMessageRow}
          onClose={() => setParams({ ...current, message: null })}
          onChanged={reload}
        />
      )}
    </Box>
  )
}
