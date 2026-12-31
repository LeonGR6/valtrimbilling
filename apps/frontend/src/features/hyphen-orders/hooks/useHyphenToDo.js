import { useCallback, useEffect, useMemo, useState } from 'react'

import { getBuilderDateConfiguration } from '../../builders/data/builders.js'
import { useBuilders } from '../../builders/context/useBuilders.js'
import { findJobBuilder } from '../../calendar/components/calendarSchedulerUtils.js'
import { applyHyphenDates, followingChanges } from '../../calendar/utils/hyphenDates.js'
import { useHyphenDates } from '../../calendar/hooks/useHyphenDates.js'
import { useProductionActivities } from '../../calendar/context/useProductionActivities.js'
import { localTodayIso } from '../../calendar/utils/orderMaterialEvents.js'
import { listHyphenExtras } from '../../change-orders/services/hyphenExtrasRepository.js'
import { groupHyphenExtras } from '../../change-orders/utils/hyphenExtras.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { toHyphenCommunity } from '../../jobs/utils/hyphenCommunities.js'
import { buildActivity } from '../services/hyphenActivity.js'
import { buildApprovals } from '../services/hyphenApprovals.js'
import { toOrderChange } from '../services/hyphenChanges.js'
import { listCommunitiesWithoutJob, listOrderChanges } from '../services/hyphenOperationRepository.js'
import { listHyphenMessages, listHyphenOrders, listSheetOrders, readHyphenActivity, readOptionOrders, relinkSheetOrders } from '../services/hyphenOrdersRepository.js'
import { buildToDo } from '../services/hyphenToDo.js'

const NOTHING = { orders: null, messages: null, sheetOrders: [], extras: null, changes: [], communities: [], sent: null, errors: [] }

/** Orders that arrived before their Job or Lot was in Valtrim are tied to it now, so nobody has to ask for it. */
async function tieOrders(listOrders) {
  await relinkSheetOrders()
  const jobIds = new Set((await listOrders()).filter((order) => order.linkStatus === 'NO_LOT').map((order) => order.jobId))
  await Promise.all([...jobIds].filter((jobId) => jobId !== null).map((jobId) => relinkSheetOrders(jobId)))
}

/**
 * Everything Hyphen Orders shows an Admin: the orders, the messages, what each one asks for (`buildToDo`) and what was
 * sent, house by house (`buildActivity`). `onlyLots`: for Scheduling, who reads the orders of a Lot and nothing else.
 */
export function useHyphenToDo({ onlyLots = false } = {}) {
  const { jobs, loading: jobsLoading } = useJobs()
  const { builders } = useBuilders()
  const { activities, loading: activitiesLoading } = useProductionActivities()
  const [state, setState] = useState(NOTHING)
  const [version, setVersion] = useState(0)
  const today = localTodayIso()
  const { groups: dates, error: datesError, reload: reloadDates } = useHyphenDates({ enabled: true, activities, jobs, today })

  useEffect(() => {
    let active = true
    const load = async () => {
      // A list with an order not tied yet is still a list: it is shown, and the reason is told.
      const errors = []
      await tieOrders(onlyLots ? async () => (await readOptionOrders()).orders : listHyphenOrders).catch((error) => errors.push(error.message))
      const read = (work, fallback) => work.catch((error) => { errors.push(error.message); return fallback })
      const ofLots = onlyLots ? read(readOptionOrders(), { orders: [], sent: null }) : null
      const [orders, messages, sheetOrders, extras, changes, communities, sent] = await Promise.all([
        ofLots ? ofLots.then((answer) => answer.orders) : read(listHyphenOrders(), []),
        ofLots ? [] : read(listHyphenMessages(), []),
        read(listSheetOrders(), []),
        read(listHyphenExtras().then(groupHyphenExtras), null),
        read(listOrderChanges().then((rows) => rows.map(toOrderChange)), []),
        ofLots ? [] : read(listCommunitiesWithoutJob().then((rows) => rows.map(toHyphenCommunity)), []),
        ofLots ? ofLots.then((answer) => answer.sent) : read(readHyphenActivity(), null),
      ])
      if (active) setState({ orders, messages, sheetOrders, extras, changes, communities, sent, errors: [...new Set(errors)] })
    }
    load()
    return () => { active = false }
  }, [version, onlyLots])

  const { orders, messages, errors, ...rest } = state
  const { sheetOrders, extras, changes, communities, sent } = rest
  const toDo = useMemo(
    () => (orders ? buildToDo({ orders, sheetOrders, extras, changes, communities, dates, jobs, today }) : null),
    [orders, sheetOrders, extras, changes, communities, dates, jobs, today],
  )
  const activity = useMemo(() => (orders && sent ? buildActivity({ orders, activity: sent, jobs, toDo }) : null), [orders, sent, jobs, toDo])
  const approvals = useMemo(() => {
    const follows = ({ draft, jobId }, item) => {
      const configuration = getBuilderDateConfiguration(findJobBuilder(jobs.find((job) => job.id === jobId), builders))
      return followingChanges(draft, applyHyphenDates(draft, [item], { configuration, today }), [item])
    }
    return activity ? buildApprovals({ orders, activity, sent, sheetOrders, extras, changes, dates, jobs, today, follows }) : null
  }, [orders, activity, sent, sheetOrders, extras, changes, dates, jobs, today, builders])
  const linesByOrder = useMemo(() => new Map(sheetOrders.map((order) => [order.orderId, order.lines])), [sheetOrders])
  const reload = useCallback(() => { setVersion((value) => value + 1); reloadDates() }, [reloadDates])

  return {
    orders, messages, toDo, activity, approvals, jobs, today, linesByOrder, version, reload,
    errors: datesError ? [...new Set([...errors, datesError])] : errors,
    // Until the Jobs and the Calendar are here, what is left to do is not known.
    loading: orders === null || (jobsLoading && jobs.length === 0) || (activitiesLoading && activities.length === 0),
  }
}
