import { useCallback, useEffect, useMemo, useState } from 'react'
import { listCalendarOrders } from '../../hyphen-orders/services/hyphenOperationRepository.js'
import { proposeHyphenDates, toCalendarOrder } from '../utils/hyphenDates.js'

/** The Calendar events Hyphen has on another date (`proposeHyphenDates`), for who manages the Calendar. */
export function useHyphenDates({ enabled, activities, jobs, today }) {
  const [state, setState] = useState({ orders: [], kept: [] })
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const reload = useCallback(() => setVersion((value) => value + 1), [])

  useEffect(() => {
    if (!enabled) return undefined
    let active = true
    listCalendarOrders()
      .then(({ orders, kept }) => {
        if (active) { setState({ orders: orders.map(toCalendarOrder), kept }); setError('') }
      })
      .catch((loadError) => { if (active) setError(loadError.message) })
    return () => { active = false }
  }, [enabled, version])

  const groups = useMemo(
    () => proposeHyphenDates({ ...state, activities, jobs, today }),
    [state, activities, jobs, today],
  )
  return { groups, count: groups.reduce((total, group) => total + group.items.length, 0), error, reload }
}
