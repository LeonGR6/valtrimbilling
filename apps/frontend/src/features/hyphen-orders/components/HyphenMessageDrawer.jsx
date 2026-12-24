import { useEffect, useMemo, useState } from 'react'
import {
  Alert, Box, Button, Chip, CircularProgress, Divider, Drawer, IconButton, Stack, Table, TableBody, TableCell, TableContainer, TableHead,
  TableRow, TextField, Tooltip, Typography,
} from '@mui/material'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded'
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded'

import { formatMoney as money, formatMoment as dateTime } from '../../../utils/format.js'
import {
  BADGE_HELP, KIND_LABELS, RESPONSE_TARGETS, buildResponse, factsOf, hasReversalLines, linesOf, responsesFor,
} from '../services/hyphenOrderRecord.js'
import { getHyphenMessage, reviewHyphenMessage } from '../services/hyphenOrdersRepository.js'
import { KindChip } from './HyphenBits.jsx'
import { BuilderPanel } from './HyphenMatchPanels.jsx'

const shortDate = (value) => (value ? value.slice(0, 10) : null)

function Fact({ label, value }) {
  if (value === null || value === undefined || value === '') return null
  return (
    <Box>
      <Typography variant="caption" color="textSecondary">{label}</Typography>
      <Typography variant="body2" sx={{ fontWeight: 600, wordBreak: 'break-word' }}>{value}</Typography>
    </Box>
  )
}

function LinesTable({ detail }) {
  const lines = linesOf(detail.payload)
  if (!lines.length) return <Typography variant="body2" color="textSecondary">No lines.</Typography>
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
                {line.sku && <Typography variant="caption" color="textSecondary">{line.sku}</Typography>}
              </TableCell>
              {!receipt && (
                <TableCell sx={{ verticalAlign: 'top' }}>
                  <Typography variant="body2">{line.description ?? '—'}</Typography>
                  {line.options.map((option, index) => (
                    <Typography key={`${option.name}-${index}`} variant="caption" color="textSecondary" component="div">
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
        <Typography variant="body2" color="textSecondary" sx={{ mb: 1 }}>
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

/** One message as Hyphen sent it, with the answer to send back by hand. */
export function HyphenMessageDrawer({ messageId, row, onClose, onChanged }) {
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
              <Typography variant="body2" color="textSecondary">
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
