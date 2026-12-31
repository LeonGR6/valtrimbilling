import { useState } from 'react'

import { useToast } from '../../../components/common/Toasts'
import { useHyphenApproval } from '../../hyphen-orders/hooks/useHyphenApproval.js'
import { withPrices } from '../../hyphen-orders/services/hyphenApprovals.js'
import { useSaveLotOptions } from '../../hyphen-orders/hooks/useSaveLotOptions.js'
import { setKbOptionsSeen } from '../../kb-orders/services/kbOrdersRepository.js'
import { SOURCE, kbApproval } from '../services/optionReview.js'

const nothing = () => {}
const placeOf = (row) => `${row.community}, Lot ${row.lotNumber}`

/**
 * Saves the rows a person approved. What came from Hyphen goes through the approval of Hyphen Orders, so its order leaves
 * both pages; what came from KB Home is saved in the Lot, or kept as seen. What fails stays on the list with its reason.
 */
export function useOptionApproval({ approvals, jobs, today, reload, isAdmin, onPriced }) {
  // Loaded again once, here, when both sides are saved.
  const hyphen = useHyphenApproval({ approvals, jobs, today, reload: nothing, onlyLots: !isAdmin, onPriced })
  const saveOptions = useSaveLotOptions(jobs, onPriced)
  const toast = useToast()
  const [busy, setBusy] = useState(false)

  const keepSeen = async (targets) => {
    if (targets.length === 0) return true
    try {
      await setKbOptionsSeen(targets)
      return true
    } catch (error) {
      toast(error.message, 'error')
      return false
    }
  }
  const tellLeft = (rows) => { for (const place of new Set(rows.map(placeOf))) toast(`${place}: left as it is. Nothing was saved.`) }

  const saveKb = async (rows, picked) => {
    for (const jobId of new Set(rows.map((row) => row.jobId))) {
      const mine = rows.filter((row) => row.jobId === jobId)
      const { save, seen } = kbApproval(mine, picked)
      try {
        if (save.length > 0) await saveOptions(jobId, save)
        const saved = new Set(save.map((item) => item.id))
        if (await keepSeen(seen)) tellLeft(mine.filter((row) => !saved.has(row.id)))
      } catch (error) {
        toast(`${mine[0].community}: not everything was saved. ${error.message}`, 'error')
      }
    }
  }

  const run = async (work) => {
    setBusy(true)
    try {
      await work()
    } finally {
      reload()
      setBusy(false)
    }
  }
  const from = (rows, source) => rows.filter((row) => row.source === source)
  const items = (rows) => from(rows, SOURCE.HYPHEN).map((row) => row.item)

  /** Saves what changes a Lot, and keeps the rest as seen. `picked`: which price stays, { row id: PRICE.… }. */
  const approve = (rows, picked = {}) => run(async () => {
    if (items(rows).length > 0) await hyphen.approve(withPrices(items(rows), picked))
    await saveKb(from(rows, SOURCE.KB), picked)
  })

  /** Changes nothing in Valtrim, and takes these off the list. */
  const leave = (rows) => run(async () => {
    if (items(rows).length > 0) await hyphen.skip(items(rows))
    const kb = from(rows, SOURCE.KB)
    if (kb.length > 0 && await keepSeen(kb.map((row) => row.target))) tellLeft(kb)
  })

  /** KB Home only: an order of Hyphen that was approved is not opened again. */
  const askAgain = (row) => run(async () => {
    try {
      await setKbOptionsSeen([row.target], false)
      toast(`${placeOf(row)}: ${row.code} is back on the list.`)
    } catch (error) {
      toast(error.message, 'error')
    }
  })

  return { approve, leave, askAgain, busy }
}
