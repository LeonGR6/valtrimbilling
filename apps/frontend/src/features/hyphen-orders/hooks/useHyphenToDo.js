import { useCallback, useEffect, useMemo, useState } from 'react'

import { useHyphenDates } from '../../calendar/hooks/useHyphenDates.js'
import { useProductionActivities } from '../../calendar/context/useProductionActivities.js'
import { localTodayIso } from '../../calendar/utils/orderMaterialEvents.js'
import { listHyphenExtras } from '../../change-orders/services/hyphenExtrasRepository.js'
import { groupHyphenExtras } from '../../change-orders/utils/hyphenExtras.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { toHyphenCommunity } from '../../jobs/utils/hyphenCommunities.js'
import { toOrderChange } from '../services/hyphenChanges.js'
import { listCommunitiesWithoutJob, listOrderChanges } from '../services/hyphenOperationRepository.js'
import { listHyphenMessages, listHyphenOrders, listSheetOrders, relinkSheetOrders } from '../services/hyphenOrdersRepository.js'
import { buildToDo } from '../services/hyphenToDo.js'

const NOTHING = { orders: null, messages: null, sheetOrders: [], extras: null, changes: [], communities: [], errors: [] }

/** Orders that arrived before their Job or Lot was in Valtrim are tied to it now, so nobody has to ask for it. */
async function tieOrders() {
  await relinkSheetOrders()
  const jobIds = new Set((await listHyphenOrders()).filter((order) => order.linkStatus === 'NO_LOT').map((order) => order.jobId))
  await Promise.all([...jobIds].filter((jobId) => jobId !== null).map((jobId) => relinkSheetOrders(jobId)))
}

/** Everything Hyphen Orders shows an Admin: the orders, the messages and what each one asks for (`buildToDo`). */
export function useHyphenToDo() {
  const { jobs, loading: jobsLoading } = useJobs()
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
      await tieOrders().catch((error) => errors.push(error.message))
      const read = (work, fallback) => work.catch((error) => { errors.push(error.message); return fallback })
      const [orders, messages, sheetOrders, extras, changes, communities] = await Promise.all([
        read(listHyphenOrders(), []),
        read(listHyphenMessages(), []),
        read(listSheetOrders(), []),
        read(listHyphenExtras().then(groupHyphenExtras), null),
        read(listOrderChanges().then((rows) => rows.map(toOrderChange)), []),
        read(listCommunitiesWithoutJob().then((rows) => rows.map(toHyphenCommunity)), []),
      ])
      if (active) setState({ orders, messages, sheetOrders, extras, changes, communities, errors: [...new Set(errors)] })
    }
    load()
    return () => { active = false }
  }, [version])

  const { orders, messages, errors, ...rest } = state
  const { sheetOrders, extras, changes, communities } = rest
  const toDo = useMemo(
    () => (orders ? buildToDo({ orders, sheetOrders, extras, changes, communities, dates, jobs, today }) : null),
    [orders, sheetOrders, extras, changes, communities, dates, jobs, today],
  )
  const linesByOrder = useMemo(() => new Map(sheetOrders.map((order) => [order.orderId, order.lines])), [sheetOrders])
  const reload = useCallback(() => { setVersion((value) => value + 1); reloadDates() }, [reloadDates])

  return {
    orders, messages, toDo, jobs, today, linesByOrder, version, reload,
    errors: datesError ? [...new Set([...errors, datesError])] : errors,
    // Until the Jobs and the Calendar are here, what is left to do is not known.
    loading: orders === null || (jobsLoading && jobs.length === 0) || (activitiesLoading && activities.length === 0),
  }
}
