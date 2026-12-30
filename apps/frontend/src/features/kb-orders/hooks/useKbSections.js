import { useMemo, useState } from 'react'

import { sectionLots } from '../services/kbSections.js'

// With more Lots than this, the Jobs start closed: first the whole picture, then the Job someone looks for.
const OPEN_UP_TO = 100

/** Which sections are open. `list` names what is shown: another one starts again as it should. */
export function useKbSections(lots, buildings, list) {
  const sections = useMemo(() => sectionLots(lots, buildings), [lots, buildings])
  const [touched, setTouched] = useState({ list, open: {} })
  const own = touched.list === list ? touched.open : {}
  const startOpen = sections.length === 1 || lots.length <= OPEN_UP_TO
  const isOpen = (jobKey, phaseKey) => own[phaseKey ? `${jobKey}/${phaseKey}` : jobKey] ?? (phaseKey ? true : startOpen)
  const toggle = (jobKey, phaseKey) => setTouched({
    list, open: { ...own, [phaseKey ? `${jobKey}/${phaseKey}` : jobKey]: !isOpen(jobKey, phaseKey) },
  })
  const allOpen = sections.every((job) => isOpen(job.key) && job.phases.every((phase) => isOpen(job.key, phase.key)))
  const toggleAll = () => setTouched({
    list, open: allOpen ? Object.fromEntries(sections.map(({ key }) => [key, false])) : Object.fromEntries(
      sections.flatMap((job) => [[job.key, true], ...job.phases.map((phase) => [`${job.key}/${phase.key}`, true])]),
    ),
  })
  return { sections, ordered: useMemo(() => sections.flatMap((job) => job.lots), [sections]), isOpen, toggle, allOpen, toggleAll }
}
