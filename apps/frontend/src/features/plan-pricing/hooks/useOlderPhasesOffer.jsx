import { useState } from 'react'

import { useToast } from '../../../components/common/Toasts'
import { useDrawInvoicePackages } from '../../draw-invoice/context/useDrawInvoicePackages.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import UpdatePhasePricesDialog from '../components/UpdatePhasePricesDialog.jsx'
import { previewPhasePriceChangesFor } from '../services/phasePriceRepository.js'
import { describePriceMoves, lotsAtAnotherPrice } from '../utils/phasePriceChanges.js'

/**
 * What Plan Pricing asks after a price changes, for the pages that change one while approving: which Phases, created with
 * the old price, move to the new one. `offer(jobId, prices)` takes [{ planId, optionId, code, price, lotIds }], `lotIds`
 * being the Lots that already moved. Only Admins and Project Management move them; the others are told who does.
 * `dialog` is what the page has to draw, and `onMoved` runs after some moved.
 */
export function useOlderPhasesOffer({ onMoved }) {
  const { jobs, canManageJobs, refreshJobs } = useJobs()
  const { refreshDrawInvoicePackages } = useDrawInvoicePackages()
  const toast = useToast()
  const [waiting, setWaiting] = useState([])
  const [current] = waiting

  const offer = async (jobId, prices) => {
    const job = jobs.find((candidate) => candidate.id === jobId)
    if (!canManageJobs) {
      for (const { planId, optionId, code, price, lotIds } of prices) {
        const left = lotsAtAnotherPrice(job, optionId, price, lotIds)
        const plan = job.sequenceSheet.plans.find((candidate) => candidate.id === planId)
        if (left.length > 0) toast(`${left.length === 1 ? `Lot ${left[0]} of Plan ${plan.code} keeps` : `Lots ${left.join(', ')} of Plan ${plan.code} keep`} the old price of ${code}. Project Management can move ${left.length === 1 ? 'it' : 'them'} in Plan Pricing.`)
      }
      return
    }
    const changes = prices.map(({ optionId }) => ({ type: 'option', option: { id: optionId } }))
    try {
      const rows = await previewPhasePriceChangesFor(jobId, changes)
      if (rows.length > 0) setWaiting((list) => [...list, { job, rows, loadRows: () => previewPhasePriceChangesFor(jobId, changes), key: `${jobId}-${Date.now()}` }])
    } catch {
      // The price is saved; Plan Pricing still offers it with "Update existing Phases".
    }
  }

  const dialog = current ? (
    <UpdatePhasePricesDialog
      key={current.key} job={current.job} filter={{ components: 'OPTIONS', fromSave: true }} initialRows={current.rows} loadRows={current.loadRows}
      onClose={() => setWaiting((list) => list.slice(1))}
      onApplied={async (result) => {
        await Promise.all([refreshJobs().catch(() => {}), refreshDrawInvoicePackages().catch(() => {})])
        toast([`${current.job.community}: ${result.options} Option ${result.options === 1 ? 'price' : 'prices'} updated in existing Phases.`, ...describePriceMoves(result)].join(' '))
        onMoved()
      }}
    />
  ) : null

  return { offer, dialog }
}
