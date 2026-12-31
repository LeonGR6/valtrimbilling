import { useCallback, useEffect, useRef, useState } from 'react'

import { nextReadStep } from '../services/kbOrderRecord.js'
import { getKbOverview, startKbRead } from '../services/kbOrdersRepository.js'

const POLL_MS = 2500

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

/**
 * Reads KB Home by hand. The function reads one part per call, so the parts that are left are asked for one
 * after the other while the page is open. `onOverview` gets the overview each time it is looked at, and
 * `onSaved` is called after each part, when there are orders to show.
 */
export function useKbRead(onOverview, onSaved) {
  const [reading, setReading] = useState(false)
  const [error, setError] = useState(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const readDivision = useCallback(async (division, community) => {
    let part = await startKbRead({ division, community })
    while (alive.current) {
      await wait(POLL_MS)
      if (!alive.current) return
      const overview = await getKbOverview()
      if (!alive.current) return
      onOverview(overview)
      const step = nextReadStep(overview.divisions.find(({ code }) => code === division)?.lastRun, part.runId)
      if (step !== 'WAIT') onSaved()
      if (step === 'DONE') return
      if (step === 'NEXT') part = await startKbRead({ division, since: part.since })
    }
  }, [onOverview, onSaved])

  /** `divisions`: the codes to read. `community`: only this one, of the only division. Resolves when done. */
  const read = useCallback(async (divisions, community = null) => {
    setReading(true)
    setError(null)
    const results = await Promise.allSettled(divisions.map((division) => readDivision(division, community)))
    if (!alive.current) return
    const messages = results.filter(({ status }) => status === 'rejected').map(({ reason }) => reason.message)
    setError([...new Set(messages)].join(' ') || null)
    setReading(false)
  }, [readDivision])

  return { read, reading, error }
}
