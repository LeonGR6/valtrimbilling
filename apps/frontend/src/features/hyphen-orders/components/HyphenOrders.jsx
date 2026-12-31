import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Alert, Badge, Box, Button, Tab, Tabs } from '@mui/material'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'

import { CatalogPageHeader } from '../../../components/common/CatalogPage'
import { useToast } from '../../../components/common/Toasts'
import { ADMIN_ROLES, canWork } from '../../auth/authorization/roleAccess.js'
import { useAuth } from '../../auth/context/useAuth.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { useOlderPhasesOffer } from '../../plan-pricing/hooks/useOlderPhasesOffer.jsx'
import { useHyphenToDo } from '../hooks/useHyphenToDo.js'
import { useHyphenApproval } from '../hooks/useHyphenApproval.js'
import { SECTIONS } from '../services/hyphenApprovals.js'
import HyphenActivity from './HyphenActivity.jsx'
import HyphenApprovals from './HyphenApprovals.jsx'
import HyphenHouseDrawer from './HyphenHouseDrawer.jsx'
import { HyphenMessageDrawer } from './HyphenMessageDrawer.jsx'
import HyphenOrderDrawer from './HyphenOrderDrawer.jsx'
import HyphenSheets from './HyphenSheets.jsx'

// One section per kind of thing a builder sends, to approve and save. History is everything that came, to look it up.
const HISTORY = 'history'
// The addresses of the page before it was only this.
const OLD_VIEWS = { sheets: 'options', activity: HISTORY, messages: HISTORY }

// Scheduling owns the Sequence Sheets, so it gets that part alone. The database gives it nothing else of Hyphen.
function SchedulingHyphenOrders() {
  const [version, setVersion] = useState(0)
  const reload = () => setVersion((value) => value + 1)

  return (
    <Box>
      <CatalogPageHeader
        title="Hyphen Orders"
        subtitle="Hyphen fills in the Sequence Sheets from the builders' orders. Check them and confirm."
        actions={<Button variant="outlined" startIcon={<RefreshRoundedIcon />} onClick={reload}>Refresh</Button>}
      />
      <Box sx={{ px: { xs: 2.5, md: 4 }, py: 2 }}>
        <HyphenSheets version={version} onSaved={reload} />
      </Box>
    </Box>
  )
}

/** Admins approve everything that comes; Scheduling sees only the Sequence Sheets part. */
export default function HyphenOrders() {
  const { profile } = useAuth()
  return canWork(profile?.roles, ADMIN_ROLES) ? <AdminHyphenOrders /> : <SchedulingHyphenOrders />
}

function CountedTab({ label, count, ...tab }) {
  return (
    <Tab
      {...tab} aria-label={count ? `${label}, ${count} to approve` : label}
      label={count ? <Badge badgeContent={count} max={999} color="primary" sx={{ pr: 2.75, '& .MuiBadge-badge': { top: 10, right: 6 } }}>{label}</Badge> : label}
    />
  )
}

function AdminHyphenOrders() {
  const { saveLotAddress } = useJobs()
  const { orders, messages, toDo, activity, approvals, today, jobs, loading, errors, reload } = useHyphenToDo()
  const toast = useToast()
  const changed = () => { toast('Saved.'); reload() }
  const olderPhases = useOlderPhasesOffer({ onMoved: reload })
  const approval = useHyphenApproval({ approvals, jobs, today, reload, onPriced: olderPhases.offer })
  const [searchParams, setSearchParams] = useSearchParams()
  const sections = approvals?.sections ?? []
  const asked = OLD_VIEWS[searchParams.get('view')] ?? searchParams.get('view')
  // It opens where there is something to approve, and stays there when it is done.
  const [first, setFirst] = useState(null)
  if (first === null && !loading && approvals) setFirst(sections.find((section) => section.count > 0)?.key ?? SECTIONS[0].key)
  const view = asked === HISTORY || SECTIONS.some((section) => section.key === asked) ? asked : first ?? SECTIONS[0].key
  const openMessageId = Number(searchParams.get('message')) || null
  const openOrderId = Number(searchParams.get('order')) || null
  const openHouse = searchParams.get('house')

  const setParams = (next, options) => {
    const params = { view: next.view }
    if (next.house) params.house = next.house
    if (next.order) params.order = String(next.order)
    if (next.message) params.message = String(next.message)
    setSearchParams(params, options)
  }

  const orderRow = orders?.find((row) => row.id === openOrderId) ?? null
  const messageRow = messages?.find((row) => row.id === openMessageId) ?? null
  const house = activity?.houses.get(openHouse) ?? null

  return (
    <Box>
      <CatalogPageHeader
        borderless
        title="Hyphen Orders"
        subtitle="Check what the builders sent, approve it, and it is saved in Valtrim."
        actions={<Button variant="outlined" startIcon={<RefreshRoundedIcon />} onClick={reload} disabled={approval.busy}>Refresh</Button>}
      />
      <Tabs
        value={view} onChange={(event, value) => setParams({ view: value })} aria-label="Hyphen Orders" variant="scrollable" allowScrollButtonsMobile
        sx={{
          px: { xs: 1, md: 2.5 }, borderBottom: 1, borderColor: 'divider',
          '& .MuiTab-root': { textTransform: 'none', fontWeight: 600, fontSize: 15, minWidth: 0, px: 1.5 },
        }}
      >
        {SECTIONS.map(({ key, label }) => (
          <CountedTab key={key} value={key} label={label} count={loading ? 0 : sections.find((section) => section.key === key)?.count} disabled={approval.busy} />
        ))}
        <Tab value={HISTORY} label="History" disabled={approval.busy} sx={{ fontWeight: '500 !important', ml: { md: 'auto' } }} />
      </Tabs>

      <Box sx={{ px: { xs: 2, md: 4 }, pt: 2.5, pb: view === HISTORY ? 2.5 : 0 }}>
        {errors.length > 0 && (
          <Alert severity="error" sx={{ mb: 2 }} action={<Button color="inherit" size="small" onClick={reload}>Try again</Button>}>
            Some of this could not be loaded, so there may be more to approve. {errors.join(' ')}
          </Alert>
        )}
        {view === HISTORY ? (
          <HyphenActivity
            activity={activity} orders={orders} loading={loading} today={today}
            onOpenHouse={(key) => setParams({ view, house: key })} onOpenOrder={(id) => setParams({ view, order: id })}
          />
        ) : (
          <HyphenApprovals
            key={view} section={loading ? null : sections.find((section) => section.key === view)} loading={loading || !approvals} newLots={approvals?.newLots ?? []} jobs={jobs}
            approval={approval} onOpenHouse={(key) => setParams({ view, house: key })} onNewLotsSaved={approval.approveOrders}
          />
        )}
      </Box>

      {olderPhases.dialog}
      {house && !loading && (
        <HyphenHouseDrawer
          key={house.key} house={house} jobs={jobs} today={today} onSaveLotAddress={saveLotAddress}
          onClose={() => setParams({ view })} onOpenOrder={(id) => setParams({ view, house: openHouse, order: id })}
          onSaved={(key) => { toast(`${house.title}: address saved on its Lot.`); reload(); setParams({ view, house: key }) }}
        />
      )}
      {orderRow && !loading && (
        <HyphenOrderDrawer
          row={orderRow} orders={orders} toDo={toDo} jobs={jobs} position={null}
          onClose={() => setParams({ view, house: openHouse })}
          onOpenOrder={(id) => setParams({ view, house: openHouse, order: id })}
          onOpenMessage={(id) => setParams({ view, house: openHouse, order: openOrderId, message: id })}
          onChanged={changed}
        />
      )}
      {openMessageId && (
        <HyphenMessageDrawer
          key={openMessageId} messageId={openMessageId} row={messageRow}
          onClose={() => setParams({ view, house: openHouse, order: openOrderId })} onChanged={changed}
        />
      )}
    </Box>
  )
}
