import { useMemo, useState } from 'react'

import { filterPlansByQuery, limitPlanOptions } from '../utils/planSearch.js'

// A search opens every Plan it finds: more Options than these at once, and each letter froze the page for seconds.
const AT_ONCE = 100

/**
 * The search of a list of Plans. `matches`: every Plan that fits · `plans`: the ones to draw, with 100 Options at most while
 * searching · `shown` and `total`: how many Options that is · `showMore`: 100 more, until the search changes.
 */
export function usePlanSearch(plans) {
  const [query, setQuery] = useState('')
  const [more, setMore] = useState({ query: '', limit: AT_ONCE })
  const searching = Boolean(query.trim())
  const limit = more.query === query ? more.limit : AT_ONCE
  const matches = useMemo(() => filterPlansByQuery(plans, query), [plans, query])
  const found = useMemo(() => (searching ? limitPlanOptions(matches, limit) : { plans: matches, shown: 0, total: 0 }), [matches, searching, limit])

  return { query, setQuery, searching, matches, ...found, showMore: () => setMore({ query, limit: limit + AT_ONCE }) }
}
