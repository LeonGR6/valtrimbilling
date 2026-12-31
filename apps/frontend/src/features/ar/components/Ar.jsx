import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Alert, Box, Button, Tab, Tabs } from '@mui/material'
import { useToast } from '../../../components/common/Toasts'
import AddRoundedIcon from '@mui/icons-material/AddRounded'

import { CatalogPageHeader } from '../../../components/common/CatalogPage'
import { formatUsd } from '../../../utils/format.js'
import { useArData, useCanWorkAr } from '../hooks/useArData.js'
import { removeDifferences } from '../services/arRepository.js'
import { differenceItems } from '../utils/arLedger.js'
import { ReasonDialog } from './ArBits.jsx'
import ArChecks from './ArChecks.jsx'
import ArLedger from './ArLedger.jsx'
import ArLotDrawer from './ArLotDrawer.jsx'
import ReceiveCheckDialog from './ReceiveCheckDialog.jsx'

const VIEWS = [{ value: 'checks', label: 'Checks' }, { value: 'lots', label: 'By Phase & Lot' }]

/** The checks of the Builders, and what every Lot and Phase still owes. */
export default function Ar() {
  const toast = useToast()
  const { ledger, checks, error, reload } = useArData()
  const canWork = useCanWorkAr()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [receiving, setReceiving] = useState(false)
  const [removing, setRemoving] = useState(null)
  const [split, setSplit] = useState(null)
  const view = params.get('view') === 'lots' ? 'lots' : 'checks'
  const jobId = Number(params.get('job')) || null
  const lotId = Number(params.get('lot')) || null
  const go = (next) => setParams(Object.fromEntries(Object.entries({ view, job: jobId, lot: null, ...next }).filter(([, value]) => value)))

  return (
    <Box>
      <CatalogPageHeader
        borderless title="AR" subtitle="The checks received, what each one pays, and what is still missing of every Lot and Phase."
        actions={canWork && <Button variant="contained" startIcon={<AddRoundedIcon />} onClick={() => setReceiving(true)}>Receive check</Button>}
      />
      <Tabs
        value={view} onChange={(event, value) => go({ view: value })} aria-label="AR"
        sx={{ px: { xs: 1, md: 2.5 }, borderBottom: 1, borderColor: 'divider', '& .MuiTab-root': { textTransform: 'none', fontWeight: 600, fontSize: 15 } }}
      >
        {VIEWS.map(({ value, label }) => <Tab key={value} value={value} label={label} />)}
      </Tabs>
      <Box sx={{ px: { xs: 2, md: 4 }, py: 2.5 }}>
        {error && <Alert severity="error" sx={{ mb: 2 }} action={<Button color="inherit" size="small" onClick={reload}>Try again</Button>}>{error}</Alert>}
        {split && <Alert severity="info" sx={{ mb: 2 }} onClose={() => setSplit(null)}>{split} checks were read. Each one has to be reviewed.</Alert>}
        {view === 'checks' && <ArChecks ledger={ledger} checks={checks} />}
        {view === 'lots' && (
          <ArLedger
            ledger={ledger} jobId={jobId} canWork={canWork} onChanged={reload}
            onOpenJob={(job) => go({ job })} onOpenLot={(lot) => go({ lot })} onRemove={setRemoving}
          />
        )}
      </Box>
      {lotId && ledger?.lotById.has(lotId) && view === 'lots' && (
        <ArLotDrawer key={lotId} ledger={ledger} lotId={lotId} canWork={canWork} onRemove={setRemoving} onChanged={reload} onClose={() => go({})} />
      )}
      {receiving && (
        <ReceiveCheckDialog
          onChanged={reload} onClose={() => setReceiving(false)}
          onDone={(ids) => {
            if (ids.length === 1) { navigate(`/ar/checks/${ids[0]}`); return }
            setReceiving(false)
            setSplit(ids.length)
            go({ view: 'checks', job: null })
          }}
        />
      )}
      {removing && (
        <ReasonDialog
          title="Remove the difference" confirm="Remove difference" onClose={() => setRemoving(null)}
          onConfirm={async (reason) => { await removeDifferences(differenceItems(removing), reason); toast('Difference removed. You can put it back from the Lot.'); reload() }}
        >
          {removing.lots ? `Phase ${removing.code}` : `Lot ${removing.number}`} came {formatUsd(Math.abs(removing.difference) / 100)} {removing.difference > 0 ? 'short' : 'over'}.
          It will no longer count as {removing.difference > 0 ? 'missing' : 'paid over'}. Nothing changes in QuickBooks, and you can put it back from the Lot.
        </ReasonDialog>
      )}
    </Box>
  )
}
