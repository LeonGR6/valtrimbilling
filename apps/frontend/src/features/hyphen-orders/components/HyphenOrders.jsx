import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Alert, Badge, Box, Button, Tab, Tabs } from '@mui/material'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'

import { CatalogPageHeader } from '../../../components/common/CatalogPage'
import { ADMIN_ROLES, canWork } from '../../auth/authorization/roleAccess.js'
import { useAuth } from '../../auth/context/useAuth.js'
import { useHyphenToDo } from '../hooks/useHyphenToDo.js'
import HyphenMessages from './HyphenMessages.jsx'
import { HyphenMessageDrawer } from './HyphenMessageDrawer.jsx'
import HyphenOrderDrawer from './HyphenOrderDrawer.jsx'
import HyphenOrderList from './HyphenOrderList.jsx'
import HyphenSheets from './HyphenSheets.jsx'
import HyphenToDo from './HyphenToDo.jsx'

// The daily work first; the messages, just as they came, are only to look something up.
const VIEWS = ['todo', 'orders', 'sheets', 'messages']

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

/** Admins see every order and message; Scheduling sees only the Sequence Sheets part. */
export default function HyphenOrders() {
  const { profile } = useAuth()
  return canWork(profile?.roles, ADMIN_ROLES) ? <AdminHyphenOrders /> : <SchedulingHyphenOrders />
}

function CountedTab({ label, count, what, ...tab }) {
  return (
    <Tab
      {...tab} aria-label={count ? `${label}, ${count} ${what}` : label}
      label={count ? <Badge badgeContent={count} max={999} color="primary" sx={{ pr: 2.75, '& .MuiBadge-badge': { top: 10, right: 6 } }}>{label}</Badge> : label}
    />
  )
}

function AdminHyphenOrders() {
  const { orders, messages, toDo, jobs, linesByOrder, loading, errors, version, reload } = useHyphenToDo()
  const [searchParams, setSearchParams] = useSearchParams()
  // The orders of the list the open one came from.
  const [queue, setQueue] = useState([])
  const view = VIEWS.includes(searchParams.get('view')) ? searchParams.get('view') : 'todo'
  const openMessageId = Number(searchParams.get('message')) || null
  const openOrderId = Number(searchParams.get('order')) || null

  const setParams = (next, options) => {
    const params = {}
    if (next.view !== 'todo') params.view = next.view
    if (next.order) params.order = String(next.order)
    if (next.message) params.message = String(next.message)
    setSearchParams(params, options)
  }
  const openOrder = (id, list = []) => { setQueue(list); setParams({ view, order: id }) }

  const orderRow = orders?.find((row) => row.id === openOrderId) ?? null
  const messageRow = messages?.find((row) => row.id === openMessageId) ?? null
  const at = queue.indexOf(openOrderId)

  return (
    <Box>
      <CatalogPageHeader
        borderless
        title="Hyphen Orders"
        subtitle="What the builders order through Hyphen, and what it needs from you."
        actions={<Button variant="outlined" startIcon={<RefreshRoundedIcon />} onClick={reload}>Refresh</Button>}
      />
      <Tabs
        value={view} onChange={(event, value) => setParams({ view: value })} aria-label="Hyphen Orders" variant="scrollable" allowScrollButtonsMobile
        sx={{
          px: { xs: 1, md: 2.5 }, borderBottom: 1, borderColor: 'divider',
          '& .MuiTab-root': { textTransform: 'none', fontWeight: 600, fontSize: 15, minWidth: 0, px: 1.5 },
        }}
      >
        <CountedTab value="todo" label="To do" count={loading ? 0 : toDo?.total} what="things to do" />
        <Tab value="orders" label="Orders" />
        <Tab value="sheets" label="Sequence Sheets" />
        <Tab value="messages" label="Messages" sx={{ fontWeight: '500 !important', ml: { md: 'auto' } }} />
      </Tabs>

      <Box sx={{ px: { xs: 2, md: 4 }, py: 2.5 }}>
        {errors.length > 0 && (
          <Alert severity="error" sx={{ mb: 2 }} action={<Button color="inherit" size="small" onClick={reload}>Try again</Button>}>
            Some of this could not be loaded, so there may be more to do. {errors.join(' ')}
          </Alert>
        )}
        {view === 'todo' && (
          <HyphenToDo
            toDo={toDo} loading={loading} openCount={orders?.filter((row) => row.status === 'OPEN').length ?? 0}
            onOpen={openOrder} onSeeOrders={() => setParams({ view: 'orders' })}
          />
        )}
        {view === 'orders' && (
          <HyphenOrderList rows={loading ? null : orders} toDo={toDo} linesByOrder={linesByOrder} openOrderId={openOrderId} onOpen={openOrder} />
        )}
        {view === 'sheets' && <HyphenSheets version={version} onSaved={reload} />}
        {view === 'messages' && (
          <HyphenMessages rows={messages} openMessageId={openMessageId} onOpen={(id) => setParams({ view, message: id })} />
        )}
      </Box>

      {orderRow && !loading && (
        <HyphenOrderDrawer
          row={orderRow} orders={orders} toDo={toDo} jobs={jobs}
          position={at < 0 ? null : { at, of: queue.length }}
          onStep={(by) => setParams({ view, order: queue[at + by] }, { replace: true })}
          onClose={() => setParams({ view })}
          onOpenOrder={(id) => { setQueue([]); setParams({ view, order: id }) }}
          onOpenMessage={(id) => setParams({ view, order: openOrderId, message: id })}
          onChanged={reload}
        />
      )}
      {openMessageId && (
        <HyphenMessageDrawer
          key={openMessageId} messageId={openMessageId} row={messageRow}
          onClose={() => setParams({ view, order: openOrderId })} onChanged={reload}
        />
      )}
    </Box>
  )
}
