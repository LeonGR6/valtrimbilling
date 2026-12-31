import { useEffect, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, ButtonBase, Drawer, IconButton, Link, Skeleton, Stack, Table, TableBody,
  TableCell, TableHead, TableRow, TextField, Tooltip, Typography,
} from '@mui/material'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import ErrorRoundedIcon from '@mui/icons-material/ErrorRounded'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'
import InfoRoundedIcon from '@mui/icons-material/InfoRounded'
import KeyboardArrowDownRoundedIcon from '@mui/icons-material/KeyboardArrowDownRounded'
import KeyboardArrowUpRoundedIcon from '@mui/icons-material/KeyboardArrowUpRounded'
import WarningRoundedIcon from '@mui/icons-material/WarningRounded'

import { focusRingSx } from '../../../components/common/CatalogPage'
import { formatMoment, formatMoney } from '../../../utils/format.js'
import { jobSequenceSheetPath } from '../../jobs/utils/jobRoutes.js'
import { CODED_STATE, compareCodedOptions, describeCoded, needsAPerson, placeOf } from '../services/hyphenCodedOptions.js'
import { linesInForce } from '../services/hyphenLines.js'
import { KIND_LABELS } from '../services/hyphenOrderRecord.js'
import { getHyphenOrder, reviewHyphenMessage } from '../services/hyphenOrdersRepository.js'
import { WORK_LABELS, cleanTask, dayRange, lotName, nextStep, orderVerdict, placeName, sameHouse, whatIsLeft, workKind } from '../services/hyphenToDo.js'
import { KindChip } from './HyphenBits.jsx'
import { listTableSx } from './hyphenListStyles.js'
import { BuilderPanel, JobLinkPanel } from './HyphenMatchPanels.jsx'

const TONE_ICON = { error: ErrorRoundedIcon, warning: WarningRoundedIcon, info: InfoRoundedIcon, success: CheckCircleRoundedIcon }
const PADDING = { xs: 2, sm: 3 }
const medium = { display: { xs: 'none', sm: 'table-cell' } }

function SectionTitle({ children }) {
  return <Typography variant="subtitle2" component="h3" sx={{ fontWeight: 700, mb: 1 }}>{children}</Typography>
}

/** The answer first, with the button that takes to where it is solved; then anything else the order asks for. */
function Verdict({ verdict: { tone, title, detail }, steps }) {
  const Icon = TONE_ICON[tone]
  return (
    <Stack direction="row" spacing={1.25} sx={{ alignItems: 'flex-start' }}>
      <Icon color={tone} aria-hidden sx={{ mt: '3px' }} />
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="h6" component="p" sx={{ fontWeight: 700, lineHeight: 1.35 }}>{title}</Typography>
        {detail.map((text) => <Typography key={text} variant="body2" sx={{ mt: 0.25 }}>{text}</Typography>)}
        {steps[0]?.to && <Button component={RouterLink} to={steps[0].to} variant="contained" size="small" sx={{ mt: 1.5 }}>{steps[0].action}</Button>}
        {steps.slice(1).map((step, index) => (
          <Box key={`${step.key}${index}`} sx={{ mt: 1.5 }}>
            <Typography variant="body2"><strong>{step.title}.</strong> {step.detail}</Typography>
            {step.to && step.to !== steps[0].to && <Link component={RouterLink} to={step.to} variant="body2">{step.action}</Link>}
          </Box>
        ))}
      </Box>
    </Stack>
  )
}

/** The lines of the order; when they name Options, what the Lot has next to each one. */
function Lines({ lines, coded, total }) {
  const byIndex = new Map(coded.map((row) => [Number(row.key.split('|')[1]), row]))
  const received = lines.some((line) => line.received !== null && line.received !== undefined)
  return (
    <Table size="small" sx={{ ...listTableSx, border: 1, borderColor: 'divider', '& .MuiTableCell-root': { ...listTableSx['& .MuiTableCell-root'], px: 1.5, verticalAlign: 'top' } }}>
      <TableHead>
        <TableRow>
          <TableCell>What it says</TableCell>
          {coded.length > 0 && <TableCell>In Valtrim</TableCell>}
          <TableCell align="right" sx={medium}>Qty</TableCell>
          {received && <TableCell align="right">Received</TableCell>}
          <TableCell align="right">Amount</TableCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {lines.map((line, index) => {
          const option = byIndex.get(index)
          const quantity = Number(line.quantity)
          return (
            <TableRow key={line.line_num} sx={quantity < 0 ? { bgcolor: 'action.hover' } : undefined}>
              <TableCell sx={{ overflowWrap: 'anywhere' }}>
                {option ? <><strong>{option.code}</strong> {option.description}</> : (line.description ?? '—').replace(/^_+/u, '')}
                {line.changed && <Typography variant="caption" color="warning" component="div">Changed by the builder</Typography>}
                {quantity < 0 && <Typography variant="caption" color="textSecondary" component="div">Takes out an earlier line</Typography>}
              </TableCell>
              {coded.length > 0 && (
                <TableCell sx={{ color: option && needsAPerson(option) ? 'warning.main' : 'text.secondary', fontWeight: option && needsAPerson(option) ? 600 : 400 }}>
                  {option ? describeCoded(option, formatMoney) : ''}
                </TableCell>
              )}
              <TableCell align="right" sx={medium}>{Number.isFinite(quantity) && line.quantity !== null ? quantity : '—'}</TableCell>
              {received && <TableCell align="right">{line.received ?? '—'}</TableCell>}
              <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>{formatMoney(line.total === null ? null : Number(line.total))}</TableCell>
            </TableRow>
          )
        })}
        {lines.length > 1 && (
          <TableRow>
            <TableCell colSpan={1 + (coded.length > 0 ? 1 : 0) + (received ? 1 : 0)} sx={{ fontWeight: 700 }}>Total</TableCell>
            <TableCell sx={medium} />
            <TableCell align="right" sx={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{formatMoney(total)}</TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  )
}

function Fact({ label, value, wide = false }) {
  // Some builders send "**N/A" for what they leave empty.
  if (!value || /^\W*n\/a\W*$/iu.test(String(value))) return null
  return (
    <Box sx={{ gridColumn: wide ? '1 / -1' : undefined, minWidth: 0 }}>
      <Typography component="dt" variant="caption" color="textSecondary">{label}</Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0, fontWeight: 600, overflowWrap: 'anywhere' }}>{value}</Typography>
    </Box>
  )
}

function RowButton({ onClick, children }) {
  return (
    <ButtonBase
      onClick={onClick}
      sx={{ ...focusRingSx, width: '100%', px: 1.5, py: 1, gap: 1.5, justifyContent: 'flex-start', textAlign: 'left', borderTop: 1, borderColor: 'divider', '&:first-of-type': { borderTop: 0 }, '&:hover': { bgcolor: 'action.hover' } }}
    >
      {children}
    </ButtonBase>
  )
}

const listSx = { border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }

/** What a person closes here: nothing else in Valtrim tells when a visit was made or a notice was read. */
function SeenFooter({ steps, messages, onSaved }) {
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const pending = messages.filter((message) => !message.reviewed_at)
  if (pending.length === 0 || !steps.some((step) => step.seen)) return null

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      for (const message of pending) await reviewHyphenMessage(message.id, { reviewed: true, note })
      onSaved()
    } catch (saveError) {
      setError(saveError.message)
      setSaving(false)
    }
  }

  return (
    <Box component="footer" sx={{ px: PADDING, py: 2, borderTop: 1, borderColor: 'divider' }}>
      {error && <Alert severity="error" sx={{ mb: 1.5 }}>{error}</Alert>}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { sm: 'center' } }}>
        <TextField label="Note (optional)" value={note} onChange={(event) => setNote(event.target.value)} fullWidth size="small" slotProps={{ htmlInput: { maxLength: 2000 } }} />
        <Button variant="contained" disabled={saving} onClick={save} sx={{ flexShrink: 0 }}>{saving ? 'Saving…' : 'Mark as handled'}</Button>
      </Stack>
      <Typography variant="caption" color="textSecondary" component="p" sx={{ mt: 0.75, mb: 0 }}>
        It leaves To do, and comes back if the builder sends something new. Nothing is sent to Hyphen.
      </Typography>
    </Box>
  )
}

function OrderContent({ row, orders, toDo, jobs, onOpenOrder, onOpenMessage, onChanged }) {
  const [order, setOrder] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    let active = true
    getHyphenOrder(row.id)
      .then((data) => { if (active) { setOrder(data); setError(null) } })
      .catch((loadError) => { if (active) setError(loadError.message) })
    return () => { active = false }
  }, [row])

  const steps = toDo?.byOrder.get(row.id) ?? []
  const place = placeOf(row, jobs)
  const lines = order?.lines ?? []
  const messages = order?.messages ?? []
  // A line the builder took out later is not an Option of the Lot.
  const inForce = new Set(linesInForce(lines).kept)
  const coded = compareCodedOptions(lines, place).filter((option) => inForce.has(lines[Number(option.key.split('|')[1])]))
  const house = sameHouse(row, orders)
  const kind = workKind(row, lines)
  const verdict = orderVerdict(row, steps, lines)
  const left = whatIsLeft(order?.notes, lines, verdict)
  // Open only when this order asks for it: a warranty visit of an old community needs no Job.
  const choosesHere = steps.some((step) => step.key === 'account' || step.key === 'job')

  return (
    <>
      <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto', px: PADDING, pb: 3 }}>
        <Typography variant="body2">{[kind !== 'RECEIPT' && placeName(row), row.address].filter(Boolean).join(', ')}</Typography>
        <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: 'wrap', color: 'text.secondary', typography: 'body2' }}>
          {(row.valtrimBuilderName ?? row.builderName) && <span>{row.valtrimBuilderName ?? row.builderName}</span>}
          {row.jobCode && <span>Job {row.jobCode}</span>}
          {place && <span>Phase {place.phase.name}</span>}
          {place?.plan && <span>Plan {place.plan.code}</span>}
          {place && <Link component={RouterLink} to={jobSequenceSheetPath(place.job.builderId, place.job.id, place.phase.id)}>Open Sequence Sheet</Link>}
        </Stack>
        {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
        {!order && !error && (
          <Stack spacing={1.5} sx={{ mt: 3 }} role="status" aria-label="Loading the order">
            <Skeleton variant="rounded" height={64} /><Skeleton variant="rounded" height={120} /><Skeleton variant="rounded" height={180} />
          </Stack>
        )}
        {order && (
          <Stack spacing={3} sx={{ mt: 2.5 }}>
            <Verdict verdict={verdict} steps={steps} />

            {left.notes.length > 0 && (
              <Box>
                <SectionTitle>Note from the builder</SectionTitle>
                <Typography variant="body2" sx={{ whiteSpace: 'pre-line' }}>{left.notes.join('\n')}</Typography>
              </Box>
            )}

            {left.lines.length > 0 && (
              <Box>
                <SectionTitle>What the builder ordered</SectionTitle>
                <Lines lines={lines} coded={coded} total={row.orderTotal} />
                {coded.some((option) => option.state === CODED_STATE.STANDARD) && (
                  <Typography variant="caption" color="textSecondary" component="p" sx={{ mt: 0.75, mb: 0 }}>A standard finish at $0 is not listed in the Sequence Sheet.</Typography>
                )}
              </Box>
            )}

            <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(3, 1fr)' }, columnGap: 3, rowGap: 1.25 }}>
              <Fact label="Task" value={cleanTask(row.taskName)} />
              <Fact label="Type" value={WORK_LABELS[kind]} />
              <Fact label="Dates" value={dayRange(row.startDate, row.endDate)} />
              <Fact label="PO" value={row.poNumber} />
              <Fact label="Hyphen order" value={row.orderId} />
              <Fact label="Hyphen Plan" value={row.plan} />
              <Fact label="Elevation" value={order.elevation} />
              <Fact label="Swing" value={order.swing} />
              <Fact label="Received by the builder" value={row.completedAt?.slice(0, 10) && dayRange(row.completedAt.slice(0, 10))} />
            </Box>

            {house.length > 0 && (
              <Box>
                <SectionTitle>Other orders of this Lot</SectionTitle>
                <Box sx={listSx}>
                  {house.map((other) => (
                    <RowButton key={other.id} onClick={() => onOpenOrder(other.id)}>
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography variant="body2" sx={{ fontWeight: 600 }}>{cleanTask(other.taskName) || `Order ${other.orderId}`}</Typography>
                        <Typography variant="body2" color="textSecondary">{nextStep(other, toDo?.byOrder.get(other.id)).text}</Typography>
                      </Box>
                      <Typography variant="body2" color="textSecondary" sx={{ whiteSpace: 'nowrap' }}>{dayRange(other.startDate)}</Typography>
                      <Typography variant="body2" sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{formatMoney(other.orderTotal)}</Typography>
                    </RowButton>
                  ))}
                </Box>
              </Box>
            )}

            <Box>
              <SectionTitle>What Hyphen sent</SectionTitle>
              <Box sx={listSx}>
                {messages.map((message) => {
                  const cancellation = message.purpose?.toLowerCase() === 'cancellation'
                  return (
                    <RowButton key={message.id} onClick={() => onOpenMessage(message.id)}>
                      <KindChip
                        row={{
                          kind: message.kind, isCancellation: cancellation, changeOrderSequence: message.change_order_sequence,
                          kindLabel: cancellation ? 'Cancellation' : (KIND_LABELS[message.kind] ?? message.kind),
                        }}
                      />
                      <Typography variant="body2" sx={{ flex: 1 }}>{formatMoment(message.received_at)}</Typography>
                      {message.process_error && <Typography variant="body2" color="error">Not fully read</Typography>}
                      {message.reviewed_at && <Typography variant="body2" color="textSecondary">Seen</Typography>}
                    </RowButton>
                  )
                })}
              </Box>
            </Box>

            {row.hasOriginal && row.accountNumber && (
              <Accordion disableGutters elevation={0} defaultExpanded={choosesHere} sx={{ ...listSx, backgroundImage: 'none', '&::before': { display: 'none' } }}>
                <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
                  <Typography variant="subtitle2" component="h3" sx={{ fontWeight: 700 }}>Builder and Job of this community</Typography>
                </AccordionSummary>
                <AccordionDetails>
                  <Stack spacing={2.5}>
                    <BuilderPanel key={`${row.accountNumber}-${row.builderId}`} row={row} onSaved={onChanged} />
                    <JobLinkPanel key={`${row.subdivision}-${row.jobId}`} row={row} onSaved={onChanged} />
                  </Stack>
                </AccordionDetails>
              </Accordion>
            )}
          </Stack>
        )}
      </Box>
      {order && <SeenFooter steps={steps} messages={messages} onSaved={onChanged} />}
    </>
  )
}

/**
 * One order, explained: what it asks for, what it says and what it has in Valtrim. `position`: { at, of } in the list
 * it was opened from, to go on with `onStep(-1 | 1)`; null when it came from a link.
 */
export default function HyphenOrderDrawer({ row, position, onStep, onClose, ...content }) {
  const [closing, setClosing] = useState(false)
  return (
    <Drawer
      anchor="right" open={!closing} onClose={() => setClosing(true)}
      slotProps={{
        transition: { onExited: onClose },
        paper: { sx: { width: { xs: '100%', sm: 640 }, backgroundImage: 'none' }, 'aria-labelledby': 'hyphen-order-title', role: 'dialog' },
      }}
    >
      <Stack direction="row" component="header" sx={{ px: PADDING, pt: 2, pb: 0.5, alignItems: 'center' }}>
        <Typography id="hyphen-order-title" variant="h5" component="h2" sx={{ fontWeight: 800, flex: 1 }}>{lotName(row)}</Typography>
        {position && position.of > 1 && (
          <>
            <Typography variant="body2" color="textSecondary" sx={{ mr: 0.5, fontVariantNumeric: 'tabular-nums' }}>{position.at + 1} of {position.of}</Typography>
            <Tooltip title="Previous">
              <span><IconButton aria-label="Previous in the list" disabled={position.at === 0} onClick={() => onStep(-1)}><KeyboardArrowUpRoundedIcon /></IconButton></span>
            </Tooltip>
            <Tooltip title="Next">
              <span><IconButton aria-label="Next in the list" disabled={position.at === position.of - 1} onClick={() => onStep(1)}><KeyboardArrowDownRoundedIcon /></IconButton></span>
            </Tooltip>
          </>
        )}
        <Tooltip title="Close"><IconButton edge="end" onClick={() => setClosing(true)} aria-label="Close"><CloseRoundedIcon /></IconButton></Tooltip>
      </Stack>
      <OrderContent key={row.id} row={row} {...content} />
    </Drawer>
  )
}
