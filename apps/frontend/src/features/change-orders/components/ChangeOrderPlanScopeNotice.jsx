import { useEffect, useMemo, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import { Alert, Box, Button, Link, Typography } from '@mui/material'

import { listJobChargedLines, listJobPoOrders } from '../services/changeOrderPoFileRepository.js'
import { chargedText, doubleCharges, toChargedLine } from '../utils/chargedLots.js'
import { formatCurrency } from '../../draw-invoice/utils/drawInvoiceFormatters.js'
import { formatLotRanges } from '../services/changeOrderRecord.js'
import { otherPlanLots, planNames, plansOfLines, poPlanHint, toPlanCoverage } from '../utils/planScope.js'
import { summarizeChangeOrderLines } from '../utils/pricing.js'
import { samePoNumber } from '../utils/poPrefill.js'

const NOTHING = []

/** "Plan 3B: Lots 30, 31 · Plan 4F: Lot 40", from rows of `listCoverageLots`. */
function lotsByPlan(rows) {
  const byPlan = new Map()
  for (const row of rows) {
    if (!byPlan.has(row.plan)) byPlan.set(row.plan, [])
    byPlan.get(row.plan).push(row.lot)
  }
  return [...byPlan].map(([plan, lots]) => `Plan ${plan}: ${lots.length === 1 ? 'Lot' : 'Lots'} ${formatLotRanges(lots)}`).join(' · ')
}

/** What the orders of the builder's PO add up to, or null when one of them has no total read. */
function ordersTotal(orders) {
  if (orders.length === 0 || orders.some((order) => order.total === null || order.total === undefined)) return null
  return orders.reduce((sum, order) => sum + Math.round(Number(order.total) * 100), 0) / 100
}

/** The PO orders and what the live Extras / COs charge, for one Job; read again when the Job changes. */
function useJobContext(jobId) {
  const [state, setState] = useState({ jobId: '', orders: NOTHING, charged: NOTHING })
  useEffect(() => {
    if (!jobId) return undefined
    let current = true
    // Both are a help: when one cannot be read, it is simply empty.
    Promise.all([
      listJobPoOrders(jobId).catch(() => NOTHING),
      listJobChargedLines(jobId).then((rows) => rows.map(toChargedLine).filter(Boolean)).catch(() => NOTHING),
    ]).then(([orders, charged]) => {
      if (current) setState({ jobId: String(jobId), orders, charged })
    })
    return () => { current = false }
  }, [jobId])
  return String(jobId ?? '') === state.jobId ? state : { orders: NOTHING, charged: NOTHING }
}

/**
 * Under "Where the work is": two warnings that keep a Lot from being charged twice or not at all.
 *
 * - When the builder's PO of this Extra / CO (same PO / CO #) changes a Plan ("Plan 1 ... Phase 2 forward"),
 *   it says the Extra / CO charges only the Lots of the PO, and offers to charge the Plan now and later
 *   instead (Specific Plan Types), or to go back.
 * - When some of its Lots are already charged for the same amount by another live Extra / CO (a "Specific plan
 *   types" rule, an earlier PO), it says which, so they can be taken off.
 *
 * `lines` are the Lot lines as the form builds them; `changeOrderId` is the one being edited (it does not
 * count against itself).
 */
export default function ChangeOrderPlanScopeNotice({ values, job, lines, places = NOTHING, changeOrderId = null, onChange }) {
  const { orders, charged } = useJobContext(job?.id ?? '')
  const poOrders = useMemo(
    () => (values.poCoNumber ? orders.filter((order) => samePoNumber(order.number, values.poCoNumber)) : NOTHING),
    [orders, values.poCoNumber],
  )
  const hint = useMemo(() => poPlanHint(poOrders), [poOrders])
  // The Plans of the Lots of the PO: the ones on the Sequence Sheet and the ones that are not yet (lines without a Lot).
  const plans = useMemo(() => plansOfLines(lines, job, places), [lines, job, places])
  const poLots = lines.length + places.filter((place) => place.planId).length
  const twice = useMemo(() => doubleCharges(lines, charged, { excludeId: changeOrderId }), [lines, charged, changeOrderId])
  const byPlan = values.coverageMode === 'plans'
  // The Lots chosen one by one stay saved: going back brings them back.
  const canGoBack = byPlan && values.lotIds?.size > 0

  const showPlanChoice = Boolean(job) && hint && plans.length > 0 && (values.coverageMode === 'lots' || canGoBack)

  // With Specific Plan Types, the other Lots of those Plans on the Sequence Sheet: left out at first, so the Extra / CO
  // charges what the builder's PO charges; the person decides whether they are charged too.
  const others = useMemo(() => otherPlanLots(values, job), [values, job])
  const fromPo = poOrders.length > 0
  const compared = fromPo || (values.lotIds?.size ?? 0) > 0
  const notIn = fromPo ? "not on the builder's PO" : 'not among the Lots you chose'
  const excluded = values.planExcludedLotIds ?? new Set()
  const chargeOthers = () => {
    const next = new Set(excluded)
    for (const row of others.left) next.delete(row.lotId)
    onChange({ planExcludedLotIds: next })
  }
  const leaveOthers = () => onChange({ planExcludedLotIds: new Set([...excluded, ...others.charged.map((row) => row.lotId)]) })

  // What the builder's PO adds up to next to what this Extra / CO charges.
  const poTotal = ordersTotal(poOrders)
  const coTotal = summarizeChangeOrderLines(lines, places).total ?? 0
  const sameTotal = poTotal !== null && Math.abs(poTotal - coTotal) < 0.005

  const showOthersLeft = byPlan && compared && others.left.length > 0
  const showOthersCharged = byPlan && compared && others.charged.length > 0
  if (!showPlanChoice && twice.length === 0 && poTotal === null && !showOthersLeft && !showOthersCharged) return null

  return (
    <Box sx={{ display: 'grid', gap: 1.5, mt: 2 }}>
      {showPlanChoice && !byPlan && (
        <Alert
          severity="info"
          action={(
            <Button color="inherit" size="small" onClick={() => onChange(toPlanCoverage(values, lines, plans, places, job))} sx={{ whiteSpace: 'nowrap' }}>
              Charge {planNames(plans)} onward
            </Button>
          )}
        >
          <Typography variant="body2" sx={{ fontWeight: 700 }}>The builder&apos;s PO changes {planNames(plans)}</Typography>
          <Typography variant="body2">
            {hint.text ? `"${hint.text}". ` : ''}
            This Extra / CO charges only the {poLots === 1 ? 'Lot' : `${poLots} Lots`} of the PO. If the builder will not
            send a PO for the next Lots of {planNames(plans)}, charge the Plan instead: every Lot with it, now and when a Package
            bills it later.
          </Typography>
        </Alert>
      )}
      {showPlanChoice && byPlan && (
        <Alert
          severity="info"
          action={(
            <Button color="inherit" size="small" onClick={() => onChange({ coverageMode: 'lots' })} sx={{ whiteSpace: 'nowrap' }}>
              Only the Lots of the PO
            </Button>
          )}
        >
          Charging {planNames(plans)} now and later: the Lots of the PO stay charged here, the ones not on the Sequence
          Sheet yet as Other lines, and a Lot of these Plans added to the Sequence Sheet later is charged when a Package
          bills it, unless a builder&apos;s PO already charges it for the same amount.
        </Alert>
      )}
      {showOthersLeft && (
        <Alert
          severity="warning"
          action={(
            <Button color="inherit" size="small" onClick={chargeOthers} sx={{ whiteSpace: 'nowrap' }}>
              {others.left.length === 1 ? 'Charge it too' : 'Charge them too'}
            </Button>
          )}
        >
          <Typography variant="body2" sx={{ fontWeight: 700 }}>
            {others.left.length === 1 ? '1 more Lot' : `${others.left.length} more Lots`} of these Plans {others.left.length === 1 ? 'is' : 'are'} on
            the Sequence Sheet, {notIn}
          </Typography>
          <Typography variant="body2">
            {lotsByPlan(others.left)}. {others.left.length === 1 ? 'It is' : 'They are'} left out: this Extra / CO does not
            charge {others.left.length === 1 ? 'it' : 'them'}, now or later. Charge {others.left.length === 1 ? 'it' : 'them'} too
            only if the change also applies to {others.left.length === 1 ? 'it' : 'them'}.
          </Typography>
        </Alert>
      )}
      {showOthersCharged && (
        <Alert
          severity="info"
          action={(
            <Button color="inherit" size="small" onClick={leaveOthers} sx={{ whiteSpace: 'nowrap' }}>
              {others.charged.length === 1 ? 'Leave it out' : 'Leave them out'}
            </Button>
          )}
        >
          <Typography variant="body2" sx={{ fontWeight: 700 }}>
            Also charging {others.charged.length === 1 ? '1 Lot' : `${others.charged.length} Lots`} {notIn}
          </Typography>
          <Typography variant="body2">{lotsByPlan(others.charged)}.</Typography>
        </Alert>
      )}
      {poTotal !== null && (
        <Alert severity={sameTotal ? 'success' : 'warning'}>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>
            {sameTotal
              ? `Same total as the builder's PO: ${formatCurrency(poTotal)}`
              : `This Extra / CO charges ${formatCurrency(coTotal)}; the builder's PO totals ${formatCurrency(poTotal)}`}
          </Typography>
          {!sameTotal && (
            <Typography variant="body2">
              {coTotal > poTotal
                ? `${formatCurrency(coTotal - poTotal)} more than the PO: check the Lots that are not on it and the amounts.`
                : `${formatCurrency(poTotal - coTotal)} less than the PO: check that every Lot of the PO is here, and the amounts.`}
            </Typography>
          )}
        </Alert>
      )}
      {twice.length > 0 && (
        <Alert severity="warning">
          <Typography variant="body2" sx={{ fontWeight: 700 }}>Some Lots would be charged twice</Typography>
          <Typography variant="body2">
            {chargedText(twice)} Take them off this Extra / CO, or make sure it is other work.{' '}
            {[...new Map(twice.flatMap((item) => item.changeOrders).map((item) => [String(item.id), item])).values()].map((item, index) => (
              <span key={item.id}>
                {index > 0 && ' · '}
                <Link component={RouterLink} to={`/change-orders/${item.id}`} target="_blank" underline="always" color="inherit">
                  Open {item.number || 'the Extra / CO'}
                </Link>
              </span>
            ))}
          </Typography>
        </Alert>
      )}
    </Box>
  )
}
