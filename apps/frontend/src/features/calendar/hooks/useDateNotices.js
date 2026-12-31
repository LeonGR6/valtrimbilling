import { useCallback, useEffect, useState } from 'react'
import { listDateNotices } from '../services/dateNoticeRepository.js'

/** The emails about changed dates of the last 30 days and their answers. */
export function useDateNotices({ enabled }) {
  const [notices, setNotices] = useState([])
  const [version, setVersion] = useState(0)
  const reload = useCallback(() => setVersion((value) => value + 1), [])

  useEffect(() => {
    if (!enabled) return undefined
    let active = true
    // Only information next to the Calendar: a failure leaves the last ones on screen.
    listDateNotices().then((rows) => { if (active) setNotices(rows) }).catch(() => {})
    return () => { active = false }
  }, [enabled, version])

  return { notices, reload }
}
