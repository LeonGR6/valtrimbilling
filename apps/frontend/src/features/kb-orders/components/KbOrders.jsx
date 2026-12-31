import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Alert, Badge, Box, Button, CircularProgress, FormControlLabel, Stack, Switch, Tab, Tabs, Tooltip, Typography,
} from '@mui/material'
import { useToast } from '../../../components/common/Toasts'
import SyncRoundedIcon from '@mui/icons-material/SyncRounded'

import { CatalogPageHeader } from '../../../components/common/CatalogPage'
import { KB_AUTOMATIC_READS_ENABLED } from '../../../config/appConfig.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { useKbHouses } from '../hooks/useKbHouses.js'
import { useKbRead } from '../hooks/useKbRead.js'
import { useKbWatch } from '../hooks/useKbWatch.js'
import { countPending } from '../services/kbHouse.js'
import { countLots, describeRun, runProblem } from '../services/kbOrderRecord.js'
import { getKbOverview, listKbLots, setKbSchedule } from '../services/kbOrdersRepository.js'
import { buildingsOf, knownScope, sectionLots } from '../services/kbSections.js'
import KbChangedPage from './KbChangedPage.jsx'
import KbCommunities from './KbCommunities.jsx'
import KbEmails from './KbEmails.jsx'
import KbHouses from './KbHouses.jsx'
import KbLotDrawer from './KbLotDrawer.jsx'
import KbLots from './KbLots.jsx'
import KbOrderList from './KbOrderList.jsx'
import KbOrderPdfDialog from './KbOrderPdfDialog.jsx'
import KbRules from './KbRules.jsx'

// The daily work first; then how KB Orders works, set up once.
const WORK = [{ value: 'orders', label: 'Orders' }, { value: 'lots', label: 'KB vs Valtrim' }, { value: 'houses', label: 'Houses' }]
const SETUP = [{ value: 'communities', label: 'Communities' }, { value: 'rules', label: 'Rules' }, { value: 'emails', label: 'Emails' }]
const VIEWS = [...WORK, ...SETUP].map(({ value }) => value)

const BY_JOB = ['lots', 'houses']

const RUN_COLOR = { SUCCESS: 'success.main', FAILED: 'warning.main', RUNNING: 'primary.main' }
const lotId = ({ division, communityId, lotKey }) => [division, communityId, lotKey].join('_')

/** When each division was last read. The color says the same as the words. */
function LastReads({ divisions }) {
  return (
    <Stack component="ul" direction="row" useFlexGap sx={{ m: 0, mt: 1, p: 0, listStyle: 'none', flexWrap: 'wrap', columnGap: 3, rowGap: 0.25 }}>
      {divisions.map((item) => (
        <Stack key={item.code} component="li" direction="row" spacing={1} sx={{ alignItems: 'baseline' }}>
          <Box aria-hidden sx={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, bgcolor: RUN_COLOR[item.lastRun?.status] ?? 'text.disabled' }} />
          <Typography variant="body2" color="textSecondary">
            <Box component="span" sx={{ fontWeight: 600, color: 'text.primary' }}>{item.name}</Box> {describeRun(item.lastRun)}
          </Typography>
        </Stack>
      ))}
    </Stack>
  )
}

/** The orders of the KB Home portal, and where they differ from Valtrim. Admins only (the database decides). */
export default function KbOrders() {
  const toast = useToast()
  const [overview, setOverview] = useState(null)
  const [lots, setLots] = useState(null)
  const [error, setError] = useState(null)
  const [version, setVersion] = useState(0)
  const [pdf, setPdf] = useState(null)
  // The list a Lot was opened from, to go on with the next one without coming back.
  const [queue, setQueue] = useState([])
  const [searchParams, setSearchParams] = useSearchParams()
  const view = VIEWS.includes(searchParams.get('view')) ? searchParams.get('view') : 'orders'
  const [division, communityId, lotKey] = (searchParams.get('lot') ?? '').split('_')
  const orderNumber = searchParams.get('order')
  const target = lotKey ? { division, communityId, lotKey, orderNumber } : null

  // The Job and Phase chosen stay when going from KB vs Valtrim to Houses, and in the link.
  const { jobs } = useJobs()
  const buildings = useMemo(() => buildingsOf(jobs), [jobs])
  const choices = useMemo(() => sectionLots(lots ?? [], buildings), [lots, buildings])
  const asked = { job: searchParams.get('job') ?? '', phase: searchParams.get('phase') ?? '' }
  const scope = knownScope(choices, asked)

  const reload = useCallback(() => setVersion((value) => value + 1), [])
  const houses = useKbHouses(version)
  const { read, reading, error: readError } = useKbRead(setOverview, reload)
  useKbWatch({ overview, paused: reading, onOverview: setOverview, onSaved: reload })

  useEffect(() => {
    let active = true
    // Each one is shown even when the other cannot be loaded.
    Promise.allSettled([getKbOverview(), listKbLots()]).then(([nextOverview, nextLots]) => {
      if (!active) return
      if (nextOverview.status === 'fulfilled') setOverview(nextOverview.value)
      setLots((current) => (nextLots.status === 'fulfilled' ? nextLots.value : current ?? []))
      setError([nextOverview, nextLots].find(({ status }) => status === 'rejected')?.reason.message ?? null)
    })
    return () => { active = false }
  }, [version])

  const setParams = (next) => {
    const params = {}
    if (next.view !== 'orders') params.view = next.view
    const { job, phase } = next.scope ?? asked
    if (BY_JOB.includes(next.view) && job) Object.assign(params, { job, ...(phase && { phase }) })
    if (next.lot) params.lot = lotId(next.lot)
    if (next.lot?.orderNumber) params.order = next.lot.orderNumber
    // Going through a list is one visit: Back returns to the page before it.
    setSearchParams(params, { replace: Boolean(next.step || next.scope) })
  }
  const open = (item, list = []) => { setQueue(list); setParams({ view, lot: item }) }
  const at = target ? queue.findIndex((item) => lotId(item) === lotId(target) && (item.orderNumber ?? null) === orderNumber) : -1

  const byJob = { choices, buildings, scope, onScope: (next) => setParams({ view, scope: next }) }

  const changeSchedule = async (event) => {
    try {
      await setKbSchedule(event.target.checked)
      toast(`Automatic reading is ${event.target.checked ? 'on' : 'off'}.`)
      reload()
    } catch (saveError) {
      setError(saveError.message)
    }
  }

  const openLot = target && lots?.find((lot) => lotId(lot) === lotId(target))
  const busy = reading || overview?.divisions.some(({ lastRun }) => lastRun?.status === 'RUNNING')
  // The notice of the changed list already tells about these.
  const told = (errorCode) => Boolean(overview?.changedPage) && errorCode === 'PORTAL_CHANGED'
  const failed = overview?.communities.filter((community) => community.offered && community.error && !told(community.errorCode)) ?? []
  // The day it is published there is nothing yet: that is not the same as nothing to do.
  const neverRead = Boolean(overview) && overview.divisions.every(({ lastRun }) => !lastRun)
  const totalOrders = overview?.communities.reduce((sum, community) => sum + community.orders, 0) ?? 0
  const problems = lots ? countLots(lots).problems : 0
  const waiting = { orders: overview?.toReview ?? 0, lots: problems, houses: countPending(houses.data?.lots ?? []).houses }
  const waitingFor = { orders: 'to review', lots: 'different', houses: 'pending approval' }

  return (
    <Box>
      <CatalogPageHeader
        borderless
        title="KB Orders"
        subtitle="What the KB Home portal orders, compared with Valtrim. It only reads: nothing is changed or billed."
        meta={overview && <LastReads divisions={overview.divisions} />}
        actions={(
          <>
            {KB_AUTOMATIC_READS_ENABLED && (
              <Tooltip title="On business days, 7 AM to 6 PM: every hour the communities with a Job, once a day the others.">
                <FormControlLabel
                  control={<Switch checked={overview?.scheduledReads ?? false} disabled={!overview} onChange={changeSchedule} />}
                  label="Automatic reads" slotProps={{ typography: { variant: 'body2' } }}
                />
              </Tooltip>
            )}
            <Button
              variant="contained" disabled={busy || !overview}
              startIcon={busy ? <CircularProgress size={16} color="inherit" /> : <SyncRoundedIcon />}
              onClick={() => read(overview.divisions.map(({ code }) => code))}
            >
              {busy ? 'Reading…' : 'Read KB Home'}
            </Button>
          </>
        )}
      />
      <Tabs
        value={view} onChange={(event, value) => setParams({ view: value })} aria-label="KB Orders"
        variant="scrollable" allowScrollButtonsMobile
        sx={{
          px: { xs: 1, md: 2.5 }, borderBottom: 1, borderColor: 'divider',
          '& .MuiTab-root': { textTransform: 'none', fontWeight: 600, fontSize: 15, minWidth: 0, px: 1.5 },
        }}
      >
        {WORK.map(({ value, label }) => (
          <Tab
            key={value} value={value} aria-label={waiting[value] ? `${label}, ${waiting[value]} ${waitingFor[value]}` : label}
            label={waiting[value]
              ? <Badge badgeContent={waiting[value]} max={999} color="primary" sx={{ pr: waiting[value] > 99 ? 3.75 : 2.75, '& .MuiBadge-badge': { top: 10, right: 6 } }}>{label}</Badge>
              : label}
          />
        ))}
        {SETUP.map(({ value, label }, index) => (
          <Tab key={value} value={value} label={label} sx={{ fontWeight: '500 !important', ...(index === 0 && { ml: { md: 'auto' } }) }} />
        ))}
      </Tabs>

      <Box sx={{ px: { xs: 2, md: 4 }, py: 2.5 }}>
        {[error, readError].filter(Boolean).map((message) => <Alert key={message} severity="error" sx={{ mb: 2 }}>{message}</Alert>)}
        {overview?.divisions.map((item) => {
          const problem = told(item.lastRun?.errorCode) ? null : runProblem(item.lastRun, { automatic: KB_AUTOMATIC_READS_ENABLED })
          return problem && <Alert key={item.code} severity="warning" sx={{ mb: 2 }}>{item.name}: {problem}</Alert>
        })}

        {overview?.changedPage && <KbChangedPage key={overview.changedPage} onApproved={reload} />}

        {failed.length > 0 && (
          <Alert
            severity="warning" sx={{ mb: 2 }}
            action={view !== 'communities' && <Button color="inherit" size="small" onClick={() => setParams({ view: 'communities' })}>See why</Button>}
          >
            {failed.length === 1 ? `${failed[0].name} could not be read` : `${failed.length} communities could not be read`} the last time. The orders saved before stay as they were.
          </Alert>
        )}

        {neverRead && !busy && (
          <Alert severity="info" sx={{ mb: 2 }}>KB Home has not been read yet. Press Read KB Home to bring its orders; it takes a few minutes the first time.</Alert>
        )}
        {view === 'orders' && (
          <KbOrderList
            toReview={overview?.toReview ?? 0} total={totalOrders} problems={problems} version={version} neverRead={neverRead}
            onOpen={open} onOpenPdf={setPdf} onSeeProblems={() => setParams({ view: 'lots' })} onChanged={reload}
          />
        )}
        {view === 'lots' && <KbLots lots={lots} {...byJob} onOpen={open} />}
        {view === 'houses' && <KbHouses lots={lots} {...byJob} houses={houses} onOpenLot={open} onOpenPdf={setPdf} onChanged={reload} />}
        {view === 'communities' && (
          <KbCommunities overview={overview} reading={Boolean(busy)} onRead={read} onSaved={reload} />
        )}
        {view === 'rules' && <KbRules overview={overview} onChanged={reload} />}
        {view === 'emails' && <KbEmails scheduledReads={overview?.scheduledReads ?? true} />}
      </Box>

      {target && lots && (
        <KbLotDrawer
          target={target}
          position={at < 0 ? null : { at, of: queue.length }}
          onStep={(by) => setParams({ view, lot: queue[at + by], step: true })}
          version={version}
          onOpenPdf={setPdf}
          lot={openLot ?? null}
          builderId={overview?.divisions.find(({ code }) => code === division)?.builderId}
          onClose={() => setParams({ view })}
          onChanged={reload}
        />
      )}
      {pdf && <KbOrderPdfDialog key={pdf} orderNumber={pdf} onClose={() => setPdf(null)} onChanged={reload} />}
    </Box>
  )
}
