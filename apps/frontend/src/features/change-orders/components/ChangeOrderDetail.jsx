import { useEffect, useMemo, useRef, useState } from 'react'
import { Link as RouterLink, useLocation, useNavigate, useParams } from 'react-router-dom'
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  Link,
  Paper,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  useMediaQuery,
} from '@mui/material'
import PictureAsPdfOutlinedIcon from '@mui/icons-material/PictureAsPdfOutlined'
import TableRowsOutlinedIcon from '@mui/icons-material/TableRowsOutlined'
import ViewAgendaOutlinedIcon from '@mui/icons-material/ViewAgendaOutlined'
import EmailOutlinedIcon from '@mui/icons-material/EmailOutlined'

import {
  CatalogEmptyState,
  CatalogPageHeader,
  catalogTableSx,
} from '../../../components/common/CatalogPage'
import {
  formatCurrency,
  formatDate,
  formatDateTime,
} from '../../draw-invoice/utils/drawInvoiceFormatters.js'
import { useAuth } from '../../auth/context/useAuth.js'
import { canOpenPage } from '../../auth/authorization/roleAccess.js'
import { usePersistentState } from '../../../hooks/usePersistentState.js'
import { allChangeOrderStatuses } from '../data/changeOrders.js'
import {
  useApprovalEmails,
  useChangeOrder,
  useChangeOrderEvents,
  useSchedulingEmails,
} from '../hooks/useChangeOrderData.js'
import {
  canAnnounceApproval,
  canTellScheduling,
  describeApprovalEmailHistory,
  describeEmailHistory,
} from '../services/changeOrderEmailRecord.js'
import {
  canEditChangeOrders,
  canSetPoCoNumber,
  groupDetailEvents,
  groupDetailLines,
  groupLinesByPlan,
  isPlanChangeOrder,
  splitDetailLines,
  summarizeDetailLines,
} from '../services/changeOrderRecord.js'
import { formatEventDate, placeLotNumber } from '../utils/calendarEvents.js'
import ApprovedEmailDialog from './ApprovedEmailDialog.jsx'
import ChangeOrderActions from './ChangeOrderActions.jsx'
import ChangeOrderApprovalSteps from './ChangeOrderApprovalSteps.jsx'
import ChangeOrderInvoiceCard from './ChangeOrderInvoiceCard.jsx'
import ChangeOrderInvoiceButton from './ChangeOrderInvoiceButton.jsx'
import ChangeOrderPackageButton from './ChangeOrderPackageButton.jsx'
import ChangeOrderStatusChip from './ChangeOrderStatusChip.jsx'
import PoCoNumberDialog from './PoCoNumberDialog.jsx'
import SchedulingEmailDialog from './SchedulingEmailDialog.jsx'
import ChangeOrderOwnEvents from './ChangeOrderOwnEvents.jsx'
import ChangeOrderPosCard from './ChangeOrderPosCard.jsx'
import ChangeOrderPoViewer from './ChangeOrderPoViewer.jsx'
import LinePoChip from './LinePoChip.jsx'
import { useChangeOrderLinePos } from '../hooks/useChangeOrderLinePos.js'
import { useChangeOrderPoDocuments } from '../hooks/useChangeOrderPoDocuments.js'
import { useScrollBoxHeight } from '../hooks/useScrollBoxHeight.js'

const plural = (count, singular) => `${count} ${singular}${count === 1 ? '' : 's'}`

const LIST = { label: 'Extra / Change Orders', to: '/change-orders' }

// The colour of a status in the history; Draft has none of its own.
const STATUS_COLORS = {
  DRAFT: 'text.disabled',
  PENDING: 'warning.main',
  APPROVED: 'success.main',
  CANCELLED: 'error.main',
}

const money = { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }

/** "3 lots and 2 lines without a lot" */
function countsText({ lots, places }) {
  return [
    lots > 0 && plural(lots, 'lot'),
    places > 0 && `${plural(places, 'line')} without a lot`,
  ].filter(Boolean).join(' and ')
}

/**
 * Who asked and when: one row under the number, only what was written. The PO / CO # is the exception:
 * whoever may write it sees it even when empty, with the button to add or change it (it often arrives
 * after the Extra / CO was approved).
 */
function Facts({ order, onEditPoCo }) {
  const facts = [
    { label: 'Builder', value: order.builderName },
    { label: 'Community', value: order.community },
    { label: 'Job', value: order.jobCode ? `#${order.jobCode}` : '' },
    { label: 'PO / CO #', value: order.poCoNumber, onEdit: onEditPoCo },
    { label: 'Requested by', value: order.requestedBy },
    { label: 'Requested on', value: order.requestDate ? formatDate(order.requestDate) : '' },
    { label: 'Needed by', value: order.neededByDate ? formatDate(order.neededByDate) : '' },
    // The CO number is the internal one unless the office wrote its own.
    {
      label: 'Internal #',
      value: order.internalNumber && order.internalNumber !== order.number ? order.internalNumber : '',
    },
    // Made from a Package: the Extra / CO it charges for, and the Package that billed its Lots.
    {
      label: 'Charged for',
      value: order.sourceNumber,
      to: order.sourceChangeOrderId ? `/change-orders/${order.sourceChangeOrderId}` : '',
    },
    { label: 'From Package', value: order.sourcePackageNumber },
  ].filter((fact) => fact.value || fact.onEdit)

  return (
    <Box
      component="dl"
      aria-label="Who asked and when"
      sx={{ m: 0, mt: 2, display: 'flex', flexWrap: 'wrap', columnGap: { xs: 3, md: 5 }, rowGap: 1.5 }}
    >
      {facts.map((fact) => (
        <Box key={fact.label} sx={{ minWidth: 0 }}>
          <Typography component="dt" variant="caption" color="textSecondary">
            {fact.label}
          </Typography>
          <Typography
            component="dd"
            variant="body2"
            sx={{ fontWeight: 600, m: 0, overflowWrap: 'anywhere', display: 'flex', alignItems: 'center', gap: 0.5 }}
          >
            <Box component="span" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              {fact.to
                ? <Link component={RouterLink} to={fact.to} sx={{ fontWeight: 600 }}>{fact.value}</Link>
                : fact.value || <Box component="span" sx={{ color: 'text.disabled', fontWeight: 400 }}>Not written yet</Box>}
            </Box>
            {fact.onEdit && (
              // The button never shrinks: a long number wraps instead, so "Change" is not cut in two.
              <Button
                size="small"
                onClick={fact.onEdit}
                aria-label={`${fact.value ? 'Change' : 'Add'} ${fact.label}`}
                sx={{ minWidth: 0, flexShrink: 0, whiteSpace: 'nowrap', px: 0.75, py: 0, fontWeight: 600 }}
              >
                {fact.value ? 'Change' : 'Add'}
              </Button>
            )}
          </Typography>
        </Box>
      ))}
    </Box>
  )
}

function Row({ label, children }) {
  return (
    <>
      <Typography component="dt" variant="body2" color="textSecondary">
        {label}
      </Typography>
      <Typography component="dd" variant="body2" sx={{ fontWeight: 600, m: 0, overflowWrap: 'anywhere' }}>
        {children}
      </Typography>
    </>
  )
}

/** One piece of work: what is done, what each lot is charged and where. */
function WorkGroup({ work }) {
  const planText = work.plans.map(({ plan, count }) => `Plan ${plan} on ${plural(count, 'lot')}`).join(', ')

  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', columnGap: 3, rowGap: 1 }}>
      <Typography variant="body1" sx={{ fontWeight: 600, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {work.scope || <Box component="span" sx={{ color: 'text.disabled' }}>No Scope of Work</Box>}
      </Typography>
      <Box sx={{ textAlign: 'right' }}>
        <Typography variant="body1" sx={{ fontWeight: 700, ...money }}>
          {formatCurrency(work.subtotal)}
        </Typography>
        {work.count > 1 && (
          <Typography variant="caption" color="textSecondary" sx={money} component="div">
            {formatCurrency(work.amount)} × {work.count}
          </Typography>
        )}
      </Box>

      <Box sx={{ gridColumn: '1 / -1' }}>
        <Box
          component="dl"
          sx={{ m: 0, display: 'grid', gridTemplateColumns: 'minmax(120px, auto) 1fr', columnGap: 2, rowGap: 0.5 }}
        >
          {work.locations.map((spot) => (
            <Row key={`${spot.phase}-${spot.building}`} label={[
              spot.phase && `Phase ${spot.phase}`,
              spot.building && `Building ${spot.building}`,
            ].filter(Boolean).join(', ') || 'Lots'}
            >
              {/[,–]/.test(spot.lots) ? `Lots ${spot.lots}` : `Lot ${spot.lots}`}
            </Row>
          ))}
        </Box>
        {planText && (
          <Typography variant="caption" color="textSecondary" component="p" sx={{ mt: 0.75 }}>
            {planText}
          </Typography>
        )}
      </Box>
    </Box>
  )
}

/** A line that is not on a lot: the Sales Office, a restroom. */
function PlaceGroup({ place }) {
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', columnGap: 3, rowGap: 1 }}>
      <Typography variant="body1" sx={{ fontWeight: 600, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {place.scope}
      </Typography>
      <Typography variant="body1" sx={{ fontWeight: 700, ...money }}>
        {formatCurrency(place.amount)}
      </Typography>
      <Box
        component="dl"
        sx={{
          gridColumn: '1 / -1',
          m: 0,
          display: 'grid',
          gridTemplateColumns: 'minmax(120px, auto) 1fr',
          columnGap: 2,
        }}
      >
        <Row label="Not on a lot">{place.location}</Row>
      </Box>
    </Box>
  )
}

/**
 * One Plan chosen on a "Specific Plan Types" Extra / CO: the Plan, what is done and what it charges, and its Lots
 * in short (the ones of the PO that are not on the Sequence Sheet yet are counted apart).
 */
function PlanWorkGroup({ plan }) {
  const each = plan.sameAmount ? formatCurrency(plan.amount) : 'different amounts'
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', columnGap: 3, rowGap: 0.75 }}>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="h6" component="h3" sx={{ fontWeight: 800, lineHeight: 1.25 }}>
          Plan {plan.plan}
        </Typography>
        <Typography variant="body2" color="textSecondary" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {plan.scope}
        </Typography>
      </Box>
      <Box sx={{ textAlign: 'right' }}>
        <Typography variant="body1" sx={{ fontWeight: 700, ...money }}>
          {plan.count > 0 ? formatCurrency(plan.subtotal) : formatCurrency(plan.amount)}
        </Typography>
        <Typography variant="caption" color="textSecondary" sx={money} component="div">
          {plan.count > 0 ? `${plural(plan.count, 'lot')} × ${each}` : 'per lot'}
        </Typography>
      </Box>
      <Typography variant="body2" sx={{ gridColumn: '1 / -1', overflowWrap: 'anywhere' }}>
        {plan.count > 0
          ? `${plan.count === 1 ? 'Lot' : 'Lots'} ${plan.lots}`
          : 'No lots on this Extra / CO yet: a Lot of this Plan is charged when a Package bills it.'}
        {plan.notYet > 0 && (
          <Typography component="span" variant="body2" color="textSecondary">
            {plan.onSheet > 0 ? ` · ${plan.notYet} not on the Sequence Sheet yet` : ' · not on the Sequence Sheet yet'}
          </Typography>
        )}
      </Typography>
    </Box>
  )
}

/**
 * "By work" of a "Specific Plan Types" Extra / CO: the Plans chosen, at a glance, then one row per Plan; the work
 * of no chosen Plan (the Sales Office, a Lot of another Plan) follows as usual.
 */
function PlanWork({ order }) {
  const { plans, rest } = useMemo(() => groupLinesByPlan(order.lines, order.planRules), [order.lines, order.planRules])
  const { works, places } = useMemo(() => groupDetailLines(rest), [rest])
  const itemSx = { px: { xs: 2, md: 3 }, py: 2.25 }
  // Lots of these Plans on the Sequence Sheet it leaves out (they were not on the builder's PO).
  const left = order.coverage?.excludedLotIds?.length ?? 0

  return (
    <Box sx={{ borderTop: 1, borderColor: 'divider' }}>
      <Box sx={{ ...itemSx, bgcolor: 'action.hover' }}>
        <Typography variant="body2" sx={{ fontWeight: 700, mb: 1 }}>
          Specific Plan Types · {plural(plans.length, 'Plan')} chosen
        </Typography>
        <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap' }} aria-label="Plans chosen">
          {plans.map((plan) => (
            <Chip key={plan.planId} label={`Plan ${plan.plan}`} color="primary" sx={{ fontWeight: 700 }} />
          ))}
        </Stack>
        <Typography variant="caption" color="textSecondary" component="p" sx={{ mt: 1, mb: 0 }}>
          {order.status === 'CANCELLED'
            ? 'It was cancelled: Lots of these Plans added later are no longer charged.'
            : order.status === 'APPROVED'
              ? 'A Lot of these Plans added to the Job later is charged too, from the first Package that bills it.'
              : 'Once approved, a Lot of these Plans added to the Job later is charged too, from the first Package that bills it.'}
          {left > 0 && ` ${left === 1 ? '1 Lot' : `${left} Lots`} of these Plans already on the Sequence Sheet ${left === 1 ? 'is' : 'are'} left out: ${left === 1 ? 'it is' : 'they are'} not on the builder's PO, and this Extra / CO does not charge ${left === 1 ? 'it' : 'them'}.`}
        </Typography>
      </Box>
      <Stack
        component="ul"
        divider={<Box component="li" aria-hidden sx={{ borderTop: 1, borderColor: 'divider', listStyle: 'none' }} />}
        sx={{ m: 0, p: 0, listStyle: 'none', borderTop: 1, borderColor: 'divider' }}
      >
        {plans.map((plan) => (
          <Box component="li" key={plan.planId} sx={itemSx}>
            <PlanWorkGroup plan={plan} />
          </Box>
        ))}
        {works.length + places.length > 0 && (
          <Box component="li" sx={{ ...itemSx, py: 1.25, bgcolor: 'action.hover' }}>
            <Typography variant="body2" sx={{ fontWeight: 700 }}>Other work</Typography>
          </Box>
        )}
        {works.map((work) => (
          <Box component="li" key={work.key} sx={itemSx}>
            <WorkGroup work={work} />
          </Box>
        ))}
        {places.map((place) => (
          <Box component="li" key={place.id} sx={itemSx}>
            <PlaceGroup place={place} />
          </Box>
        ))}
      </Stack>
    </Box>
  )
}

/** "Phase 2, Building 1", or '' when there is neither. */
const phaseText = (phase, building) => [
  phase && `Phase ${phase}`,
  building && `Building ${building}`,
].filter(Boolean).join(', ')

/** "Phase 2, Building 1", or "Lots" when the Job has neither ("Other lines" when it only holds lines without a Lot). */
const spotLabel = (spot) => phaseText(spot.phase, spot.building) || (spot.lots ? 'Lots' : 'Other lines')

/**
 * What the event of a line without a Lot goes with: the Lot it names once the Sequence Sheet has it, or (older
 * lines) the Phase / Building whose event it was charged with.
 */
function placeEventCaption(line) {
  if (line.billingPhaseId != null) return `of ${phaseText(line.billingPhase, line.billingBuilding) || 'its Phase'}`
  if (line.billingEventDate) return 'Its Phase is no longer in the Job'
  const lot = placeLotNumber(line.location)
  return lot ? `of Lot ${lot}, once it is on the Sequence Sheet` : 'Not on the Calendar'
}

const lotsText = (lots) => (/[,–]/.test(lots) ? `Lots ${lots}` : `Lot ${lots}`)

/** What a spot of an event holds: its Lots, then the lines without a Lot charged with it, by their place. */
const spotText = (spot) => [spot.lots && lotsText(spot.lots), ...(spot.places ?? [])].filter(Boolean).join(' · ')

/**
 * Which Calendar event the lots are charged with (and the date it had when it was saved), and which
 * lots have none and need an event of their own in the Extra / CO calendar. The lines without a Lot are in
 * both too: kept with EXT, DM or HW (not on the Calendar until their Lot is), or waiting for an event of their own.
 */
function EventCard({ order }) {
  const { profile } = useAuth()
  const { ties, own } = useMemo(() => groupDetailEvents(order.lines), [order.lines])
  const needsOwn = own.spots.length > 0 || own.places > 0
  const hasTies = ties.length > 0
  const {
    events: ownEvents,
    loading: ownLoading,
    error: ownError,
    refresh: refreshOwnEvents,
  } = useChangeOrderEvents(needsOwn ? order.id : null)
  const hasDates = hasTies || ownEvents.length > 0
  // Scheduling is told about the lots charged with an event or with an event of their own, once the
  // Extra / CO is more than a Draft.
  const canSend = hasDates && canEditChangeOrders(profile?.roles) && canTellScheduling(order.status)
  const { emails, refresh: refreshEmails } = useSchedulingEmails(order.id, hasDates)
  const [asking, setAsking] = useState(false)
  const [sentMessage, setSentMessage] = useState('')
  if (!hasTies && !needsOwn) return null

  const history = describeEmailHistory(emails, formatDateTime)

  return (
    <Paper variant="outlined" component="section" aria-label="Calendar event" sx={{ p: 2.5, borderRadius: 2 }}>
      <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 700, mb: 1.5 }}>
        Calendar event
      </Typography>

      <Stack spacing={2}>
        {ties.map(({ event, spots }) => (
          <Box key={event}>
            <Typography variant="body2" sx={{ fontWeight: 700, mb: 0.75 }}>
              Charged with {event}
            </Typography>
            <Box
              component="dl"
              sx={{ m: 0, display: 'grid', gridTemplateColumns: 'minmax(120px, auto) 1fr', columnGap: 2, rowGap: 0.5 }}
            >
              {spots.map((spot) => (
                <Row key={`${spot.phase}-${spot.building}-${spot.date}`} label={spotLabel(spot)}>
                  {spotText(spot)}
                  <Typography component="span" variant="body2" color="textSecondary" sx={{ fontWeight: 400 }}>
                    {spot.date ? ` · ${event} on ${formatEventDate(spot.date)}` : ' · not on the Calendar yet'}
                  </Typography>
                </Row>
              ))}
            </Box>
          </Box>
        ))}

        {needsOwn && (
          <ChangeOrderOwnEvents
            order={order}
            events={ownEvents}
            loading={ownLoading}
            error={ownError}
            onChanged={refreshOwnEvents}
            onEmailScheduling={canSend || (canEditChangeOrders(profile?.roles) && canTellScheduling(order.status))
              ? () => {
                setSentMessage('')
                setAsking(true)
              }
              : undefined}
          />
        )}
      </Stack>

      {hasDates && (
        <Box sx={{ mt: 2, pt: 2, borderTop: 1, borderColor: 'divider' }}>
          <Stack
            direction={{ xs: 'column', sm: 'row' }}
            spacing={1.5}
            sx={{ alignItems: { sm: 'center' }, justifyContent: 'space-between' }}
          >
            <Typography variant="body2" color="textSecondary" sx={{ minWidth: 0 }}>
              {history
                || (canTellScheduling(order.status)
                  ? 'Scheduling has not been told about these lots yet.'
                  : 'Scheduling can be told once this is Pending or Approved.')}
            </Typography>
            {canSend && (
              <Button
                size="small"
                variant="outlined"
                startIcon={<EmailOutlinedIcon />}
                onClick={() => {
                  setSentMessage('')
                  setAsking(true)
                }}
                sx={{ flexShrink: 0 }}
              >
                {emails.length > 0 ? 'Email Scheduling again' : 'Email Scheduling'}
              </Button>
            )}
          </Stack>
          {sentMessage && (
            <Alert severity="success" onClose={() => setSentMessage('')} sx={{ mt: 1.5 }}>
              {sentMessage}
            </Alert>
          )}
        </Box>
      )}

      {asking && (
        <SchedulingEmailDialog
          changeOrderId={order.id}
          onClose={() => setAsking(false)}
          onSent={(message) => {
            setAsking(false)
            setSentMessage(message)
            refreshEmails()
          }}
        />
      )}
    </Paper>
  )
}

/** A row across the table that names the group of lines under it. */
function SectionRow({ title, detail }) {
  return (
    <TableRow>
      <TableCell colSpan={8} sx={{ bgcolor: 'action.hover', py: 1 }}>
        <Typography variant="body2" sx={{ fontWeight: 700 }} component="span">{title}</Typography>
        {detail && (
          <Typography variant="body2" color="textSecondary" component="span">{` · ${detail}`}</Typography>
        )}
      </TableCell>
    </TableRow>
  )
}

function LinesTable({ order, totals, linePos, compact = false }) {
  // The Lot lines first; then the Lots of the PO that are not on the Sequence Sheet yet ("Lot 45"), said once
  // above them; then the places that are not a Lot (the Sales Office). Each group keeps the order of the lines.
  const { lots, pending, places } = useMemo(() => splitDetailLines(order.lines), [order.lines])
  const renderLine = (line) => (
    <TableRow key={line.id} hover>
      <TableCell>
        {line.isPlace
          ? <Typography variant="body2" sx={{ fontWeight: 600 }}>{line.location}</Typography>
          : line.lot}
        {line.linkedFrom && (
          <Typography variant="caption" color="textSecondary" component="div">
            {`"${line.linkedFrom}" on the PO · linked${line.linkedAt ? ` ${formatDate(line.linkedAt)}` : ''}`}
          </Typography>
        )}
      </TableCell>
      <TableCell>{line.phase || '—'}</TableCell>
      <TableCell>{line.building || '—'}</TableCell>
      <TableCell>{line.plan ? `Plan ${line.plan}` : '—'}</TableCell>
      <TableCell sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{line.scope}</TableCell>
      <TableCell sx={{ whiteSpace: 'nowrap' }}>
        {line.billingEvent
          ? [line.billingEvent, line.billingEventDate && formatDate(line.billingEventDate)].filter(Boolean).join(' · ')
          : <Box component="span" sx={{ color: 'text.secondary' }}>Own CO event</Box>}
        {line.isPlace && line.billingEvent && (
          <Typography variant="caption" color="textSecondary" component="div">
            {placeEventCaption(line)}
          </Typography>
        )}
      </TableCell>
      <TableCell sx={{ whiteSpace: 'nowrap' }}>
        {linePos ? (
          <LinePoChip
            matches={linePos.byLine[String(line.id)]}
            fallback={line.poNumber}
            openingId={linePos.openingId}
            onOpen={linePos.open}
          />
        ) : (line.poNumber || '—')}
      </TableCell>
      <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
        {formatCurrency(line.amount)}
      </TableCell>
    </TableRow>
  )

  return (
    <TableContainer>
      {/* Next to the PO there is less room: the columns give way before the table scrolls sideways. */}
      <Table size="small" aria-label="Every line" sx={[{ minWidth: compact ? 760 : 1000 }, catalogTableSx]}>
        <TableHead>
          <TableRow>
            <TableCell>Lot / Place</TableCell>
            <TableCell>Phase</TableCell>
            <TableCell>Building</TableCell>
            <TableCell>Plan Type</TableCell>
            <TableCell sx={{ minWidth: 260 }}>Scope of Work</TableCell>
            <TableCell>Charged with</TableCell>
            <TableCell>PO</TableCell>
            <TableCell align="right">Amount</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {lots.map(renderLine)}
          {pending.length > 0 && (
            <SectionRow title="Not on the Sequence Sheet yet" detail={plural(pending.length, 'lot')} />
          )}
          {pending.map(renderLine)}
          {places.length > 0 && <SectionRow title="Not on a lot" />}
          {places.map(renderLine)}
          <TableRow>
            <TableCell colSpan={7} align="right" sx={{ fontWeight: 700 }}>Total</TableCell>
            <TableCell align="right" sx={{ fontWeight: 800, whiteSpace: 'nowrap' }}>
              {formatCurrency(totals.total)}
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </TableContainer>
  )
}

/**
 * What is charged. It opens on "Every line", the full list, one row per lot with the PO of each; "By work"
 * reads the lines as the work they are (the same work on many lots is said once). A "Specific Plan Types" Extra /
 * CO opens on "By work", which then shows the Plans chosen and what each charges.
 */
function WorkCard({ order, totals, linePos, compact = false }) {
  const byPlan = isPlanChangeOrder(order)
  const [view, setView] = useState(byPlan ? 'work' : 'lines')
  const { works, places } = useMemo(() => groupDetailLines(order.lines), [order.lines])
  const pieces = works.length + places.length

  return (
    <Paper variant="outlined" component="section" aria-label="Work" sx={{ borderRadius: 2, overflow: 'hidden' }}>
      <Stack
        direction="row"
        useFlexGap
        spacing={2}
        sx={{ px: { xs: 2, md: 3 }, py: 2, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}
      >
        <Box>
          <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 700 }}>
            Work
          </Typography>
          <Typography variant="body2" color="textSecondary">
            {view !== 'work'
              ? countsText(totals)
              : byPlan
                ? `${plural(order.planRules.length, 'Plan')}, ${countsText(totals)}`
                : `${plural(pieces, 'piece')} of work, ${countsText(totals)}`}
          </Typography>
        </Box>
        {/* Two ways to read the same lines: drawn as a control (outlined, the chosen one filled), not as a tab strip. */}
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
          <Typography variant="body2" color="textSecondary" component="span" aria-hidden>
            View
          </Typography>
          <ToggleButtonGroup
            exclusive
            value={view}
            onChange={(_, next) => next && setView(next)}
            aria-label="How to read the lines"
            sx={{
              '& .MuiToggleButton-root': {
                textTransform: 'none',
                fontWeight: 600,
                px: 2,
                py: 0.75,
                gap: 0.75,
                color: 'primary.main',
                borderColor: 'primary.main',
                '&:hover': { bgcolor: 'primary.light' },
                '&.Mui-selected, &.Mui-selected:hover': {
                  bgcolor: 'primary.main',
                  color: 'primary.contrastText',
                },
                '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.main', outlineOffset: 2 },
              },
            }}
          >
            <ToggleButton value="work">
              <ViewAgendaOutlinedIcon fontSize="small" />
              By work
            </ToggleButton>
            <ToggleButton value="lines">
              <TableRowsOutlinedIcon fontSize="small" />
              Every line
            </ToggleButton>
          </ToggleButtonGroup>
        </Stack>
      </Stack>

      {view === 'work' && byPlan ? (
        <PlanWork order={order} />
      ) : view === 'work' ? (
        <Stack
          component="ul"
          divider={<Box component="li" aria-hidden sx={{ borderTop: 1, borderColor: 'divider', listStyle: 'none' }} />}
          sx={{ m: 0, p: 0, listStyle: 'none', borderTop: 1, borderColor: 'divider' }}
        >
          {works.map((work) => (
            <Box component="li" key={work.key} sx={{ px: { xs: 2, md: 3 }, py: 2.25 }}>
              <WorkGroup work={work} />
            </Box>
          ))}
          {places.map((place) => (
            <Box component="li" key={place.id} sx={{ px: { xs: 2, md: 3 }, py: 2.25 }}>
              <PlaceGroup place={place} />
            </Box>
          ))}
        </Stack>
      ) : (
        <LinesTable order={order} totals={totals} linePos={linePos} compact={compact} />
      )}
    </Paper>
  )
}

/**
 * The Scope and Amount of each Plan of a "Specific Plan Types" Extra / CO: what its Lots were priced with
 * and, once approved, what a Lot of those Plans added later is charged with.
 */
function PlanRulesCard({ order }) {
  const approved = order.status === 'APPROVED'

  return (
    <Paper variant="outlined" component="section" aria-label="Scope and Amount by Plan" sx={{ borderRadius: 2, overflow: 'hidden' }}>
      <Box sx={{ px: { xs: 2, md: 3 }, py: 2 }}>
        <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 700 }}>
          Scope and Amount by Plan
        </Typography>
        <Typography variant="body2" color="textSecondary">
          {order.status === 'CANCELLED'
            ? 'It was cancelled: Lots of these Plans added later are no longer charged.'
            : approved
              ? 'A Lot of these Plans added to the Job later is charged with these, from the first Package that bills it.'
              : 'Once approved, a Lot of these Plans added to the Job later is charged with these, from the first Package that bills it.'}
        </Typography>
      </Box>
      <TableContainer sx={{ borderTop: 1, borderColor: 'divider' }}>
        <Table size="small" aria-label="Scope and Amount of each Plan" sx={[{ minWidth: 520 }, catalogTableSx]}>
          <TableHead>
            <TableRow>
              <TableCell sx={{ width: 180 }}>Plan</TableCell>
              <TableCell>Scope of Work</TableCell>
              <TableCell align="right" sx={{ width: 140 }}>Amount per Lot</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {order.planRules.map((rule) => (
              <TableRow key={rule.planId}>
                <TableCell>
                  <Typography variant="body2" sx={{ fontWeight: 700 }}>Plan {rule.plan}</Typography>
                  {rule.planName && (
                    <Typography variant="caption" color="textSecondary" component="div">{rule.planName}</Typography>
                  )}
                </TableCell>
                <TableCell sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{rule.scope}</TableCell>
                <TableCell align="right" sx={money}>{formatCurrency(rule.amount)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </Paper>
  )
}

/** The Extras / COs made from Packages for the Lots of these Plans billed after it was approved. */
function PackageOrdersCard({ orders }) {
  return (
    <Paper variant="outlined" component="section" aria-label="Charged from Packages" sx={{ borderRadius: 2, overflow: 'hidden' }}>
      <Box sx={{ px: { xs: 2, md: 3 }, py: 2 }}>
        <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 700 }}>
          Charged from Packages
        </Typography>
        <Typography variant="body2" color="textSecondary">
          {orders.length === 0
            ? 'No Package has billed a Lot of these Plans added later yet.'
            : 'Each Package that billed Lots of these Plans added later made an Extra / CO of its own.'}
        </Typography>
      </Box>
      {orders.length > 0 && (
        <TableContainer sx={{ borderTop: 1, borderColor: 'divider' }}>
          <Table size="small" aria-label="Extras / COs made from Packages" sx={[{ minWidth: 520 }, catalogTableSx]}>
            <TableHead>
              <TableRow>
                <TableCell>Extra / CO</TableCell>
                <TableCell>Package</TableCell>
                <TableCell>Status</TableCell>
                <TableCell align="right">Lots</TableCell>
                <TableCell align="right">Total</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {orders.map((item) => (
                <TableRow key={item.id}>
                  <TableCell>
                    <Link component={RouterLink} to={`/change-orders/${item.id}`} sx={{ fontWeight: 700 }}>
                      {item.number}
                    </Link>
                  </TableCell>
                  <TableCell>{item.sourcePackageNumber}</TableCell>
                  <TableCell><ChangeOrderStatusChip status={item.status} /></TableCell>
                  <TableCell align="right" sx={money}>{item.lineCount}</TableCell>
                  <TableCell align="right" sx={money}>{formatCurrency(item.totalAmount)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </Paper>
  )
}

/**
 * Whether the Job Coordinator and Scheduling were told that it was approved, and the email to tell them
 * (again): its Lots and Scope of Work, without amounts.
 */
function ApprovalNoticeCard({ order }) {
  const { profile } = useAuth()
  const { emails, refresh } = useApprovalEmails(order.id)
  const [asking, setAsking] = useState(false)
  const [sentMessage, setSentMessage] = useState('')
  const history = describeApprovalEmailHistory(emails, formatDateTime)

  return (
    <Paper variant="outlined" component="section" aria-label="Approval email" sx={{ p: 2.5, borderRadius: 2 }}>
      <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 700 }}>
        Approval email
      </Typography>
      <Typography variant="body2" color="textSecondary" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
        {history || 'The Job Coordinator and Scheduling have not been emailed about this approval yet.'}
      </Typography>
      {canEditChangeOrders(profile?.roles) && (
        <Button
          size="small"
          variant="outlined"
          startIcon={<EmailOutlinedIcon />}
          onClick={() => {
            setSentMessage('')
            setAsking(true)
          }}
          sx={{ mt: 1.5 }}
        >
          {emails.length > 0 ? 'Email the team again' : 'Email the team'}
        </Button>
      )}
      {sentMessage && (
        <Alert severity="success" onClose={() => setSentMessage('')} sx={{ mt: 1.5 }}>
          {sentMessage}
        </Alert>
      )}
      {asking && (
        <ApprovedEmailDialog
          changeOrderId={order.id}
          onClose={() => setAsking(false)}
          onSent={(message) => {
            setAsking(false)
            setSentMessage(message)
            refresh()
          }}
        />
      )}
    </Paper>
  )
}

function TotalCard({ totals }) {
  return (
    <Paper variant="outlined" component="section" aria-label="Total" sx={{ p: 2.5, borderRadius: 2 }}>
      <Typography variant="body2" color="textSecondary">Total</Typography>
      <Typography
        component="p"
        sx={{ ...money, fontSize: 32, fontWeight: 800, lineHeight: 1.15, letterSpacing: '-0.02em', mt: 0.25 }}
      >
        {formatCurrency(totals.total)}
      </Typography>
      <Typography variant="body2" color="textSecondary" sx={{ mt: 0.75 }}>
        {countsText(totals)}
      </Typography>
    </Paper>
  )
}

/** Where the Extra / CO has been, newest first: what it is now comes first. */
function HistoryCard({ history, cancelReason }) {
  const steps = [...history].reverse()
  const label = (status) => allChangeOrderStatuses.find((item) => item.value === status)?.label ?? status

  return (
    <Paper variant="outlined" component="section" aria-label="Status history" sx={{ p: 2.5, borderRadius: 2 }}>
      <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 700, mb: 2 }}>
        History
      </Typography>
      <Box component="ol" sx={{ m: 0, p: 0, listStyle: 'none' }}>
        {steps.map((step, index) => {
          const current = index === 0
          const last = index === steps.length - 1
          const color = STATUS_COLORS[step.to] ?? 'text.disabled'

          return (
            <Box
              component="li"
              key={step.id}
              aria-current={current ? 'step' : undefined}
              sx={{ position: 'relative', pl: 3.5, pb: last ? 0 : 2.5 }}
            >
              {!last && (
                <Box
                  aria-hidden
                  sx={{ position: 'absolute', left: 5.5, top: 16, bottom: 0, width: '1px', bgcolor: 'divider' }}
                />
              )}
              <Box
                aria-hidden
                sx={{
                  position: 'absolute',
                  left: 0,
                  top: 5,
                  width: 12,
                  height: 12,
                  borderRadius: '50%',
                  border: 2,
                  borderColor: color,
                  bgcolor: current ? color : 'background.paper',
                }}
              />
              <Typography variant="body2" sx={{ fontWeight: current ? 700 : 500 }}>
                {step.from === null
                  ? `Created as ${label(step.to)}`
                  : step.from === 'APPROVED' && step.to === 'DRAFT' ? 'Moved back to Draft' : label(step.to)}
              </Typography>
              <Typography variant="caption" color="textSecondary" component="div">
                {formatDateTime(step.changedAt)}
              </Typography>
              {step.note && step.note !== cancelReason && (
                <Typography variant="body2" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
                  {step.note}
                </Typography>
              )}
            </Box>
          )
        })}
      </Box>
    </Paper>
  )
}

const VIEWER_CHOICES = ['auto', 'open', 'closed']

/** One Extra / Change Order: who asked, the work it charges, what it adds up to and how it got here. */
export default function ChangeOrderDetail() {
  const { changeOrderId } = useParams()
  const { order, loading, error, reload, refresh } = useChangeOrder(changeOrderId)
  // What went wrong with a move made from a button (someone else may have moved it first).
  const [actionError, setActionError] = useState('')
  // What the page that sent here wants said (the email to Scheduling went out), once.
  const location = useLocation()
  const navigate = useNavigate()
  const [notice, setNotice] = useState(location.state?.notice ?? '')
  // What follows an approval (the email to the team, the events of its own): asked right after approving
  // here, or when the form saved it already approved. Asked once: going back does not ask again.
  const arrivedApproved = Boolean(location.state?.approved)
  // From Draw & Invoice › Extra / Change Orders: "Generate package" opens its dialog here, once.
  const [arrivedToPackage] = useState(Boolean(location.state?.openPackage))
  useEffect(() => {
    if (location.state?.openPackage) navigate('.', { replace: true, state: null })
  }, [location.state, navigate])
  const [approvalSteps, setApprovalSteps] = useState(arrivedApproved)
  useEffect(() => {
    if (arrivedApproved) navigate('.', { replace: true, state: null })
  }, [arrivedApproved, navigate])
  // Bumped when the steps end: the cards that read emails and events read them again.
  const [stepsDone, setStepsDone] = useState(0)
  // Bumped when something was done on its invoice or its PDF: the invoice card reads them again.
  const [invoiceVersion, setInvoiceVersion] = useState(0)
  const invoiceChanged = async () => {
    await refresh()
    setInvoiceVersion((count) => count + 1)
  }
  // The PO / CO # is written from here, also once the Extra / CO is approved and the form no longer opens.
  const { profile } = useAuth()
  const [editingPoCo, setEditingPoCo] = useState(false)
  const totals = useMemo(() => summarizeDetailLines(order?.lines ?? []), [order])
  // The builder POs read in Documents, matched to each Lot; read again when the Extra / CO is saved.
  const linePos = useChangeOrderLinePos(order?.id, order?.lines, order?.updatedAt)
  const canSetPoCo = order ? canSetPoCoNumber(order.status, profile?.roles) : false

  // The builder's PO next to the Extra / CO. On a wide screen it is a pane that stays in sight (shown by
  // itself where there is plenty of room, then as the person last left it); on a narrow one it covers the
  // page while it is open.
  const { documents } = useChangeOrderPoDocuments(order, linePos.summary, linePos.loading || !order)
  const wide = useMediaQuery((theme) => theme.breakpoints.up('lg'))
  const roomy = useMediaQuery((theme) => theme.breakpoints.up('xl'))
  const [viewerChoice, setViewerChoice] = usePersistentState(
    'change-orders:po-viewer',
    'auto',
    (value) => VIEWER_CHOICES.includes(value),
  )
  const [activeDocument, setActiveDocument] = useState(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const paneOpen = wide && documents.length > 0
    && (viewerChoice === 'open' || (viewerChoice === 'auto' && roomy))
  const viewerOpen = wide ? paneOpen : sheetOpen && documents.length > 0
  const pageRef = useRef(null)
  const scrollBoxHeight = useScrollBoxHeight(pageRef, paneOpen)

  const showViewer = (key = null) => {
    if (key) setActiveDocument(key)
    if (wide) setViewerChoice('open')
    else setSheetOpen(true)
  }
  const hideViewer = () => {
    if (wide) setViewerChoice('closed')
    else setSheetOpen(false)
  }
  /** Shows a PDF next to the page, at its order when it is known; one that is not listed opens in a tab. */
  const viewPo = (file, po = null) => {
    const found = documents.find((item) => po?.poId != null && item.poId === po.poId)
      ?? documents.find((item) => String(item.file.id) === String(file.id))
    if (found) showViewer(found.key)
    else linePos.open(file)
  }
  const viewer = viewerOpen ? (
    <ChangeOrderPoViewer
      documents={documents}
      activeKey={activeDocument}
      onSelect={setActiveDocument}
      onOpenTab={linePos.open}
      openingId={linePos.openingId}
      onClose={hideViewer}
    />
  ) : null
  // Draw & Invoice comes from its Change Orders tab and goes back there; the list of Extras / COs is not theirs.
  // Whoever works Extras / COs (Project Management, Scheduling) goes back to the list.
  const list = canOpenPage(profile?.roles, 'changeOrders') ? LIST
    : canOpenPage(profile?.roles, 'drawInvoice') ? { label: 'Draw & Invoice', to: '/draw-invoice' }
      : { label: 'Calendar', to: '/calendar' }

  if (loading) {
    return (
      <Box sx={{ minHeight: '100%', bgcolor: 'background.default' }} aria-busy="true">
        <CatalogPageHeader breadcrumbs={[list, { label: 'Loading…' }]} title="Extra / Change Order" />
        <Box sx={{ p: { xs: 2.5, md: 4 } }}>
          <Skeleton variant="rounded" height={160} sx={{ mb: 3 }} />
          <Skeleton variant="rounded" height={260} />
        </Box>
      </Box>
    )
  }

  if (error || !order) {
    return (
      <Box sx={{ minHeight: '100%', bgcolor: 'background.default' }}>
        <CatalogPageHeader breadcrumbs={[list, { label: 'Not available' }]} title="Extra / Change Order" />
        <Box sx={{ p: { xs: 2.5, md: 4 } }}>
          {error ? (
            <Alert
              severity="error"
              action={<Button color="inherit" size="small" onClick={reload}>Retry</Button>}
            >
              {error}
            </Alert>
          ) : (
            <Paper variant="outlined" sx={{ borderRadius: 2 }}>
              <CatalogEmptyState
                title="This Extra / Change Order does not exist"
                description="It may have been opened from an old link."
                action={(
                  <Button component={RouterLink} to="/change-orders" variant="outlined" size="small">
                    Back to Extras / Change Orders
                  </Button>
                )}
              />
            </Paper>
          )}
        </Box>
      </Box>
    )
  }

  // The cards beside the work; stacked around it on a phone and next to the PO.
  const showApprovalNotice = canAnnounceApproval(order.status)
  const showInvoice = order.invoicePackageId != null
  const side = ['total', showInvoice && 'invoice', showApprovalNotice && 'notice', 'history'].filter(Boolean)
  const stacked = `"total" "work" ${side.slice(1).map((area) => `"${area}"`).join(' ')}`
  const beside = side.map((area) => `"work ${area}"`).join(' ')

  return (
    <Box
      ref={pageRef}
      sx={{
        minHeight: '100%',
        bgcolor: 'background.default',
        ...(paneOpen && {
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1fr) clamp(420px, 42%, 900px)',
          alignItems: 'start',
        }),
      }}
    >
     <Box sx={{ minWidth: 0 }}>
      <CatalogPageHeader
        breadcrumbs={[list, { label: order.number }]}
        title={order.number}
        titleAdornment={<ChangeOrderStatusChip status={order.status} />}
        meta={<Facts order={order} onEditPoCo={canSetPoCo ? () => setEditingPoCo(true) : undefined} />}
        // Next to the PO, and on a screen too narrow for both, the buttons go under the facts.
        stacked={paneOpen || !wide}
        metaBelow
        actions={(
          // The builder's PO, one click away; the QuickBooks button, as on a Package; then what can be done
          // with the Extra / CO.
          <Stack direction="row" spacing={1.5} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            {documents.length > 0 && (
              <Button
                variant={viewerOpen ? 'contained' : 'outlined'}
                color="primary"
                disableElevation
                startIcon={<PictureAsPdfOutlinedIcon />}
                onClick={() => (viewerOpen ? hideViewer() : showViewer())}
                aria-pressed={viewerOpen}
              >
                {viewerOpen ? 'Hide PO' : documents.length > 1 ? 'View POs' : 'View PO'}
              </Button>
            )}
            <ChangeOrderInvoiceButton order={order} onChanged={invoiceChanged} startOpen={Boolean(location.state?.openInvoice)} />
            <ChangeOrderPackageButton order={order} onChanged={invoiceChanged} startOpen={arrivedToPackage} />
            <ChangeOrderActions
              order={order}
              onChanged={async (target, move) => {
                await refresh()
                if (move?.to === 'APPROVED') setApprovalSteps(true)
              }}
              onError={setActionError}
            />
          </Stack>
        )}
      />

      {approvalSteps && order.status === 'APPROVED' && (
        <ChangeOrderApprovalSteps
          changeOrderId={order.id}
          onFinished={(said) => {
            setApprovalSteps(false)
            setStepsDone((count) => count + 1)
            if (said.length > 0) setNotice(said.join(' '))
            refresh()
          }}
        />
      )}

      {editingPoCo && canSetPoCo && (
        <PoCoNumberDialog
          order={order}
          onClose={() => setEditingPoCo(false)}
          onSaved={async (message) => {
            setEditingPoCo(false)
            setActionError('')
            setNotice(message)
            await refresh()
          }}
        />
      )}

      <Box sx={{ p: { xs: 2.5, md: 4 } }}>
        {(notice || actionError || order.status === 'CANCELLED') && (
          <Stack spacing={2} sx={{ mb: 3 }}>
            {notice && (
              <Alert severity="success" onClose={() => setNotice('')}>{notice}</Alert>
            )}
            {actionError && (
              <Alert severity="error" onClose={() => setActionError('')}>{actionError}</Alert>
            )}
            {order.status === 'CANCELLED' && (
              <Alert severity="warning">
                Cancelled on {formatDateTime(order.cancelledAt)}: {order.cancelReason}
              </Alert>
            )}
          </Stack>
        )}

        {/*
          On a phone, and next to the PO, the total comes first and the rest follows the work; from lg the
          work is on the left with the total, the approval email and the history beside it.
        */}
        <Box
          sx={{
            display: 'grid',
            gap: 3,
            alignItems: 'start',
            gridTemplateColumns: paneOpen
              ? 'minmax(0, 1fr)'
              : { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1fr) 300px' },
            gridTemplateRows: paneOpen ? undefined : { lg: `${'auto '.repeat(side.length - 1)}1fr` },
            gridTemplateAreas: paneOpen ? stacked : { xs: stacked, lg: beside },
          }}
        >
          <Stack spacing={3} sx={{ gridArea: 'work', minWidth: 0 }}>
            <WorkCard
              order={order}
              totals={totals}
              linePos={{ ...linePos, open: viewPo }}
              compact={paneOpen}
            />
            <ChangeOrderPosCard
              summary={linePos.summary}
              loading={linePos.loading}
              error={linePos.error}
              openingId={linePos.openingId}
              onOpen={linePos.open}
              onView={viewPo}
            />
            {order.planRules.length > 0 && <PlanRulesCard order={order} />}
            {(order.planRules.length > 0 && order.status !== 'DRAFT' && order.status !== 'PENDING')
              || order.packageOrders.length > 0
              ? <PackageOrdersCard orders={order.packageOrders} />
              : null}
            <EventCard key={stepsDone} order={order} />
          </Stack>
          <Box sx={{ gridArea: 'total' }}>
            <TotalCard totals={totals} />
          </Box>
          {showInvoice && (
            <Box sx={{ gridArea: 'invoice' }}>
              <ChangeOrderInvoiceCard key={`${order.invoicePackageId}:${invoiceVersion}`} order={order} />
            </Box>
          )}
          {showApprovalNotice && (
            <Box sx={{ gridArea: 'notice' }}>
              <ApprovalNoticeCard key={stepsDone} order={order} />
            </Box>
          )}
          <Box sx={{ gridArea: 'history' }}>
            <HistoryCard history={order.history} cancelReason={order.cancelReason} />
          </Box>
        </Box>
      </Box>
     </Box>

      {paneOpen && (
        <Box
          sx={{
            position: 'sticky',
            top: 0,
            // The height of the box that scrolls the page; until it is measured, the window less its frame.
            height: scrollBoxHeight ?? 'calc(100dvh - 18px)',
            borderLeft: 1,
            borderColor: 'divider',
            minWidth: 0,
          }}
        >
          {viewer}
        </Box>
      )}
      <Dialog fullScreen open={!wide && viewerOpen} onClose={hideViewer} aria-label="Builder's PO">
        {!wide && viewer}
      </Dialog>
    </Box>
  )
}
