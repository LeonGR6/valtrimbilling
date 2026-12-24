import { useEffect, useRef } from 'react'

import { finishedReads } from '../services/kbOrderRecord.js'
import { getKbOverview } from '../services/kbOrdersRepository.js'

const RUNNING_MS = 10_000
const IDLE_MS = 60_000

/**
 * Follows the automatic reads while the page is in sight: `onOverview` gets each new overview, and `onSaved` is called
 * when a read that finished brought something. `paused`: a read by hand is being followed already (useKbRead).
 */
export function useKbWatch({ overview, paused, onOverview, onSaved }) {
  const last = useRef(overview)
  useEffect(() => { last.current = overview }, [overview])

  const running = Boolean(overview?.divisions.some(({ lastRun }) => lastRun?.status === 'RUNNING'))
  const on = !paused && Boolean(overview) && (running || overview.scheduledReads)

  useEffect(() => {
    if (!on) return undefined
    let active = true
    let timer = null
    // Out of sight nothing is asked, so several reads may have finished meanwhile: then everything is loaded again.
    let away = false

    const look = async () => {
      clearTimeout(timer)
      try {
        const next = await getKbOverview()
        if (!active) return
        const done = finishedReads(last.current, next)
        last.current = next
        onOverview(next)
        if (done.length > 0 && (away || done.some((run) => run.new + run.changed + run.gone > 0))) onSaved()
        away = false
      } catch {
        // It is asked again in a while: nobody pressed anything, so there is nothing to tell.
      }
      if (active && !document.hidden) timer = setTimeout(look, running ? RUNNING_MS : IDLE_MS)
    }
    const seen = () => {
      clearTimeout(timer)
      if (document.hidden) away = true
      else look()
    }

    timer = setTimeout(look, running ? RUNNING_MS : IDLE_MS)
    document.addEventListener('visibilitychange', seen)
    return () => {
      active = false
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', seen)
    }
  }, [on, running, onOverview, onSaved])
}
