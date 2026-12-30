import { useCallback, useEffect, useState } from 'react'

import { getKbHouses } from '../services/kbOrdersRepository.js'

const NOTHING = { lots: [], waiting: {}, problems: [] }

/** The houses of the PDFs. The page asks for them, not only their tab: what is pending there is told from every tab. */
export function useKbHouses(version) {
  const [state, setState] = useState({ data: null, error: null })
  const [own, setOwn] = useState(0)
  const reload = useCallback(() => setOwn((value) => value + 1), [])

  useEffect(() => {
    let active = true
    getKbHouses()
      .then((data) => { if (active) setState({ data, error: null }) })
      .catch((error) => { if (active) setState((current) => ({ data: current.data ?? NOTHING, error: error.message })) })
    return () => { active = false }
  }, [version, own])

  return { ...state, reload }
}
