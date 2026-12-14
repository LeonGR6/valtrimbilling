import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  Drawer,
  IconButton,
  InputAdornment,
  MenuItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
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
import { useBuilders } from '../../builders/context/useBuilders.js'
import {
  KIND_LABELS,
  NO_BUILDER,
  RESPONSE_TARGETS,
  buildResponse,
  builderChoices,
  factsOf,
  filterInbox,
  hasReversalLines,
  linesOf,
  responsesFor,
} from '../services/hyphenOrderRecord.js'
import {
  assignHyphenAccount,
  getHyphenMessage,
  listHyphenMessages,
  reviewHyphenMessage,
} from '../services/hyphenOrdersRepository.js'

const KIND_COLORS = {
  ORDER: 'primary',
  CHANGE_ORDER: 'warning',
  GOODS_RECEIPT: 'success',
  UNKNOWN: 'default',
}

const money = (value) => (value === null || value === undefined
  ? '—'
  : value.toLocaleString('en-US', { style: 'currency', currency: 'USD' }))

const dateTime = (value) => (value
  ? new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  : '—')

const shortDate = (value) => (value ? value.slice(0, 10) : null)

function KindChip({ row }) {
  const label = row.kindLabel + (row.kind === 'CHANGE_ORDER' && row.changeOrderSequence ? ` #${row.changeOrderSequence}` : '')
  return (
    <Chip
      size="small"
      variant="outlined"
      label={label}
      color={row.isCancellation ? 'error' : (KIND_COLORS[row.kind] ?? 'default')}
      sx={{ fontWeight: 600 }}
    />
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
        : <Chip size="small" color="warning" variant="outlined" label="No Valtrim Builder" />}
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
              {facts.changeType && <Chip size="small" label={facts.changeType} />}
              {detail.environment !== 'PROD' && <Chip size="small" color="warning" label={detail.environment} />}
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

export default function HyphenOrders() {
  const [rows, setRows] = useState(null)
  const [error, setError] = useState(null)
  const [status, setStatus] = useState('pending')
  const [search, setSearch] = useState('')
  const [builder, setBuilder] = useState('all')
  const [searchParams, setSearchParams] = useSearchParams()
  const openId = Number(searchParams.get('message')) || null

  const [version, setVersion] = useState(0)

  useEffect(() => {
    let active = true
    listHyphenMessages()
      .then((data) => { if (active) { setRows(data); setError(null) } })
      .catch((loadError) => { if (active) { setError(loadError.message); setRows([]) } })
    return () => { active = false }
  }, [version])

  const reload = () => setVersion((value) => value + 1)

  const counts = useMemo(() => ({
    pending: rows?.filter((row) => !row.reviewedAt).length ?? 0,
    reviewed: rows?.filter((row) => row.reviewedAt).length ?? 0,
    all: rows?.length ?? 0,
  }), [rows])
  const choices = useMemo(() => builderChoices(rows ?? []), [rows])
  const visible = useMemo(
    () => filterInbox(rows ?? [], { status, search, builder }),
    [rows, status, search, builder],
  )
  const openRow = rows?.find((row) => row.id === openId) ?? null

  const open = (id) => setSearchParams(id ? { message: String(id) } : {})

  return (
    <Box>
      <CatalogPageHeader
        title="Hyphen Orders"
        subtitle="Orders, Change Orders, cancellations and Goods Receipts Hyphen SupplyPro sends. Homeowner details are left out."
        actions={(
          <Button variant="outlined" startIcon={<RefreshRoundedIcon />} onClick={() => { setRows(null); reload() }}>
            Refresh
          </Button>
        )}
      />
      <Box sx={{ px: { xs: 2.5, md: 4 }, py: 2 }}>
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
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
            <TextField
              select
              size="small"
              label="Builder"
              value={builder}
              onChange={(event) => setBuilder(event.target.value)}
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
              onChange={(event) => setSearch(event.target.value)}
              sx={{ minWidth: { md: 320 } }}
              slotProps={{
                input: {
                  startAdornment: <InputAdornment position="start"><SearchRoundedIcon fontSize="small" /></InputAdornment>,
                },
              }}
            />
          </Stack>
        </Stack>

        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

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
              {rows !== null && visible.length === 0 && (
                <TableRow>
                  <TableCell colSpan={9}>
                    <CatalogEmptyState
                      icon={<InboxRoundedIcon color="disabled" sx={{ fontSize: 36 }} aria-hidden="true" />}
                      title={rows.length ? 'Nothing matches' : 'No messages from Hyphen yet'}
                      description={rows.length
                        ? 'Try another search or status.'
                        : 'Orders appear here as soon as Hyphen sends them.'}
                    />
                  </TableCell>
                </TableRow>
              )}
              {visible.map((row) => (
                <TableRow
                  key={row.id}
                  hover
                  onClick={() => open(row.id)}
                  sx={{ cursor: 'pointer' }}
                  selected={row.id === openId}
                >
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
                      <Tooltip title={row.reviewNote ?? ''}>
                        <Chip size="small" color="success" variant="outlined" label="Reviewed" />
                      </Tooltip>
                    ) : (
                      <Chip size="small" color="warning" label="Pending" />
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </Box>

      {openId && (
        <MessageDrawer key={openId} messageId={openId} row={openRow} onClose={() => open(null)} onChanged={reload} />
      )}
    </Box>
  )
}
