import { useEffect, useMemo, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import { Alert, Box, Button, Link, Typography } from '@mui/material'

import { listJobChargedLines, listJobPoOrders } from '../services/changeOrderPoFileRepository.js'
import { chargedText, doubleCharges, toChargedLine } from '../utils/chargedLots.js'
import { planNames, plansOfLines, poPlanHint, toPlanCoverage } from '../utils/planScope.js'
import { samePoNumber } from '../utils/poPrefill.js'

const NOTHING = []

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
export default function ChangeOrderPlanScopeNotice({ values, job, lines, changeOrderId = null, onChange }) {
  const { orders, charged } = useJobContext(job?.id ?? '')
  const poOrders = useMemo(
    () => (values.poCoNumber ? orders.filter((order) => samePoNumber(order.number, values.poCoNumber)) : NOTHING),
    [orders, values.poCoNumber],
  )
  const hint = useMemo(() => poPlanHint(poOrders), [poOrders])
  const plans = useMemo(() => plansOfLines(lines, job), [lines, job])
  const twice = useMemo(() => doubleCharges(lines, charged, { excludeId: changeOrderId }), [lines, charged, changeOrderId])
  const byPlan = values.coverageMode === 'plans'
  // The Lots chosen one by one stay saved: going back brings them back.
  const canGoBack = byPlan && values.lotIds?.size > 0

  const showPlanChoice = Boolean(job) && hint && plans.length > 0 && (values.coverageMode === 'lots' || canGoBack)
  if (!showPlanChoice && twice.length === 0) return null

  return (
    <Box sx={{ display: 'grid', gap: 1.5, mt: 2 }}>
      {showPlanChoice && !byPlan && (
        <Alert
          severity="info"
          action={(
            <Button color="inherit" size="small" onClick={() => onChange(toPlanCoverage(values, lines, plans))} sx={{ whiteSpace: 'nowrap' }}>
              Charge {planNames(plans)} onward
            </Button>
          )}
        >
          <Typography variant="body2" fontWeight={700}>The builder&apos;s PO changes {planNames(plans)}</Typography>
          <Typography variant="body2">
            {hint.text ? `"${hint.text}". ` : ''}
            This Extra / CO charges only the {lines.length === 1 ? 'Lot' : `${lines.length} Lots`} of the PO. If the builder will not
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
          Charging {planNames(plans)} now and later: the Lots that get it later are charged when a Package bills them,
          unless a builder&apos;s PO already charges them for the same amount.
        </Alert>
      )}
      {twice.length > 0 && (
        <Alert severity="warning">
          <Typography variant="body2" fontWeight={700}>Some Lots would be charged twice</Typography>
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
