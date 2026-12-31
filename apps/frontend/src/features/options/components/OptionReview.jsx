import { useMemo, useState } from 'react'
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router-dom'
import { Alert, Badge, Box, Button, Link, MenuItem, Paper, Skeleton, Stack, Tab, Tabs, TextField, Typography } from '@mui/material'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'

import { CatalogEmptyState, CatalogPageHeader, focusRingSx } from '../../../components/common/CatalogPage'
import { useToast } from '../../../components/common/Toasts'
import { HyphenSearch } from '../../hyphen-orders/components/HyphenBits.jsx'
import PriceChoiceDialog from '../../hyphen-orders/components/PriceChoiceDialog.jsx'
import HyphenHouseDrawer from '../../hyphen-orders/components/HyphenHouseDrawer.jsx'
import KbOrderPdfDialog from '../../kb-orders/components/KbOrderPdfDialog.jsx'
import { ADMIN_ROLES, canWork } from '../../auth/authorization/roleAccess.js'
import { useAuth } from '../../auth/context/useAuth.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { formatMoney, formatSignedMoney } from '../../../utils/format.js'
import { useOlderPhasesOffer } from '../../plan-pricing/hooks/useOlderPhasesOffer.jsx'
import { useOptionApproval } from '../hooks/useOptionApproval.js'
import { useOptionReview } from '../hooks/useOptionReview.js'
import { SOURCE, SOURCE_LABEL, VIEWS, filterHouses, filterRows, groupRows, priceQuestions, savedMoney } from '../services/optionReview.js'
import OptionJob from './OptionJob.jsx'

const many = (count, one, several) => `${count} ${count === 1 ? one : several}`

/** What approving these rows does, before it is done. */
function describeChosen(rows) {
  const saving = rows.filter((row) => row.saves).length
  const asked = rows.filter((row) => row.prices).length
  const still = rows.filter((row) => !row.saves && !row.prices).length
  if (still === rows.length) return 'Nothing changes in the Sequence Sheet: they leave this list.'
  return [
    saving > 0 && `${many(saving, 'Option changes', 'Options change')} in the Sequence Sheet, ${formatSignedMoney(savedMoney(rows))} in all${asked > 0 ? ' at the prices of Valtrim' : ''}.`,
    asked > 0 && `You choose the price of ${asked} next.`,
    still > 0 && `${still === 1 ? 'One stays as it is' : `${still} stay as they are`}.`,
  ].filter(Boolean).join(' ')
}

function Loading() {
  return (
    <Stack spacing={2} role="status" aria-label="Loading the Options">
      <Skeleton variant="rounded" height={24} sx={{ maxWidth: 480 }} />
      {[1, 2, 3].map((key) => <Skeleton key={key} variant="rounded" height={150} />)}
    </Stack>
  )
}

/** Houses with Options and no Lot. Their place is chosen in Hyphen Orders, which knows the rest of the order. */
function HousesWithoutLot({ houses, onOpenHouse }) {
  return (
    <Paper variant="outlined" sx={{ borderRadius: 1 }}>
      {houses.map((house) => (
        <Box key={house.key} sx={{ px: 2, py: 1.5, borderTop: 1, borderColor: 'divider', '&:first-of-type': { borderTop: 0 } }}>
          <Stack direction="row" spacing={1.5} useFlexGap sx={{ alignItems: 'baseline', flexWrap: 'wrap' }}>
            <Link component="button" type="button" variant="body1" underline="hover" onClick={() => onOpenHouse(house.key)} sx={{ ...focusRingSx, fontWeight: 700 }}>{house.title}</Link>
            <Typography variant="body2" color="textSecondary">{house.place}</Typography>
            <Typography variant="body2" sx={{ ml: 'auto', fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{formatMoney(house.amount)}</Typography>
          </Stack>
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {house.options.map(({ code, quantity }) => (quantity === 1 ? code : `${code} × ${quantity}`)).join(', ')}
          </Typography>
        </Box>
      ))}
    </Paper>
  )
}

/** Every Option that arrives from the builders, by Hyphen or from KB Home, against the Lots. For Admins and Scheduling (the database decides). */
export default function OptionReview() {
  const { profile } = useAuth()
  const isAdmin = canWork(profile?.roles, ADMIN_ROLES)
  const { saveLotAddress } = useJobs()
  const { review, approvals, activity, jobs, today, loading, errors, reload } = useOptionReview({ isAdmin })
  const olderPhases = useOlderPhasesOffer({ onMoved: reload })
  const { approve, leave, askAgain, busy } = useOptionApproval({ approvals, jobs, today, reload, isAdmin, onPriced: olderPhases.offer })
  const [searchParams, setSearchParams] = useSearchParams()
  const [search, setSearch] = useState('')
  const [ticks, setTicks] = useState(() => new Set())
  const [houseKey, setHouseKey] = useState(null)
  const [pdf, setPdf] = useState(null)
  // The rows waiting for somebody to say which price stays.
  const [asking, setAsking] = useState(null)
  const navigate = useNavigate()
  const toast = useToast()

  const asked = searchParams.get('view')
  const view = VIEWS.find(({ key }) => key === asked) ?? VIEWS[0]
  const source = SOURCE[searchParams.get('from')] ?? ''
  const jobId = searchParams.get('job') ?? ''
  const setParam = (name, value) => setSearchParams((current) => {
    const next = new URLSearchParams(current)
    if (value) next.set(name, value)
    else next.delete(name)
    return next
  }, { replace: true })

  // The numbers of the tabs follow the filters, so they always say what is behind them.
  const filter = { source, job: jobId, search }
  const housesHere = jobId ? [] : filterHouses(review.houses, filter)
  const countOf = (key) => (key === 'nolot' ? housesHere.length : filterRows(review.rows, { ...filter, view: key }).length)
  const rows = view.key === 'nolot' ? [] : filterRows(review.rows, { ...filter, view: view.key })
  const groups = groupRows(rows)
  const jobChoices = useMemo(() => groupRows(review.rows), [review.rows])

  // Only what is in sight is approved: a tick left behind another filter waits there.
  const chosen = rows.filter((row) => ticks.has(row.id) && !row.seen)
  const saving = chosen.filter((row) => row.saves).length
  const questions = priceQuestions(chosen)
  const run = async (work, done, picked) => {
    await work(done, picked)
    setTicks((current) => new Set([...current].filter((id) => !done.some((row) => row.id === id))))
  }
  const onTick = (list, on) => setTicks((current) => {
    const next = new Set(current)
    for (const row of list) if (on) next.add(row.id); else next.delete(row.id)
    return next
  })
  const house = activity?.houses.get(houseKey) ?? null
  const filtered = Boolean(source || jobId || search)

  return (
    <Box>
      <CatalogPageHeader
        borderless
        title="Options"
        subtitle="What the builders add, cancel or have different in the Options, from Hyphen and KB Home. Approve it and it is saved in its Lot."
        actions={<Button variant="outlined" startIcon={<RefreshRoundedIcon />} onClick={reload} disabled={busy}>Refresh</Button>}
      />
      <Tabs
        value={view.key} onChange={(event, value) => setParam('view', value === VIEWS[0].key ? '' : value)} aria-label="Options" variant="scrollable" allowScrollButtonsMobile
        sx={{ px: { xs: 1, md: 2.5 }, borderBottom: 1, borderColor: 'divider', '& .MuiTab-root': { textTransform: 'none', fontWeight: 600, fontSize: 15, minWidth: 0, px: 1.5 } }}
      >
        {VIEWS.map(({ key, label }) => {
          const count = loading || key === 'seen' ? 0 : countOf(key)
          return (
            <Tab
              key={key} value={key} disabled={busy} aria-label={count ? `${label}, ${count}` : label} sx={key === 'seen' ? { fontWeight: '500 !important', ml: { md: 'auto' } } : undefined}
              label={count ? <Badge badgeContent={count} max={999} color="primary" sx={{ pr: count > 99 ? 3.75 : 2.75, '& .MuiBadge-badge': { top: 10, right: 6 } }}>{label}</Badge> : label}
            />
          )
        })}
      </Tabs>

      <Box sx={{ px: { xs: 2, md: 4 }, pt: 2.5, pb: chosen.length > 0 ? 0 : 2.5 }}>
        {errors.length > 0 && (
          <Alert severity="error" sx={{ mb: 2 }} action={<Button color="inherit" size="small" onClick={reload}>Try again</Button>}>
            Some of this could not be loaded, so there may be more to approve. {errors.join(' ')}
          </Alert>
        )}
        {loading ? <Loading /> : (
          <>
            <Typography sx={{ mb: 2, maxWidth: '80ch' }}>{view.help}</Typography>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} useFlexGap sx={{ mb: 2, flexWrap: 'wrap' }}>
              <TextField select size="small" label="From" value={source} onChange={(event) => setParam('from', event.target.value)} sx={{ minWidth: 150 }} slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}>
                <MenuItem value="">Hyphen and KB Home</MenuItem>
                {Object.values(SOURCE).map((key) => <MenuItem key={key} value={key}>{SOURCE_LABEL[key]}</MenuItem>)}
              </TextField>
              {view.key !== 'nolot' && (
                <TextField select size="small" label="Job" value={jobChoices.some(({ key }) => key === jobId) ? jobId : ''} onChange={(event) => setParam('job', event.target.value)} sx={{ minWidth: 220 }} slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}>
                  <MenuItem value="">All Jobs</MenuItem>
                  {jobChoices.map((job) => <MenuItem key={job.key} value={job.key}>{job.jobCode} · {job.community}</MenuItem>)}
                </TextField>
              )}
              <HyphenSearch value={search} onChange={setSearch} placeholder="Lot, Option, Plan, order…" />
            </Stack>

            {review.notRead > 0 && source !== SOURCE.HYPHEN && (
              <Alert severity="info" sx={{ mb: 2 }} action={isAdmin && <Button color="inherit" size="small" component={RouterLink} to="/kb-orders?view=houses">Open KB Orders</Button>}>
                {many(review.notRead, 'Lot of KB Home is', 'Lots of KB Home are')} not compared yet: the PDF of {review.notRead === 1 ? 'its order' : 'their orders'} is missing.
              </Alert>
            )}

            {view.key === 'nolot' && housesHere.length > 0 && (
              <>
                <HousesWithoutLot houses={housesHere} onOpenHouse={setHouseKey} />
                <Button component={RouterLink} to="/hyphen-orders?view=orders" variant="outlined" sx={{ mt: 2 }}>Choose their Lots in Hyphen Orders</Button>
              </>
            )}
            {rows.length === 0 && (view.key !== 'nolot' || housesHere.length === 0) && (
              <Paper variant="outlined" sx={{ borderRadius: 1 }}>
                {filtered ? <CatalogEmptyState title="Nothing matches" description="Try another search or filter." /> : (
                  <CatalogEmptyState icon={<CheckCircleRoundedIcon color="success" sx={{ fontSize: 36 }} aria-hidden />} title="Nothing here" description={view.key === 'seen' ? 'What you leave as it is shows up here.' : 'What the builders send next shows up here.'} />
                )}
              </Paper>
            )}
            <Stack spacing={2}>
              {groups.map((job) => (
                <OptionJob
                  key={job.key} job={job} busy={busy} isTicked={(row) => ticks.has(row.id)} onTick={onTick}
                  onOpenHouse={setHouseKey} onOpenPdf={setPdf} onAskAgain={askAgain}
                  // The whole Lot, also what this tab does not show: an order is left as it is in one piece.
                  onLeave={(lot) => run(leave, review.rows.filter((row) => !row.seen && row.source === lot.source && lot.rows.some((mine) => mine.lotId === row.lotId)))}
                />
              ))}
            </Stack>
          </>
        )}

        {chosen.length > 0 && (
          <Stack
            direction="row" spacing={2} useFlexGap
            sx={{ position: 'sticky', bottom: 0, zIndex: 2, mt: 2, mx: { xs: -2, md: -4 }, px: { xs: 2, md: 4 }, py: 1.5, alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5, bgcolor: 'background.paper', borderTop: 1, borderColor: 'divider' }}
          >
            <Button variant="contained" size="large" disableElevation disabled={busy} onClick={() => (questions.length > 0 ? setAsking(chosen) : run(approve, chosen))}>
              {busy ? 'Saving…' : saving > 0 || questions.length > 0 ? `Approve and save (${chosen.length})` : `Approve (${chosen.length})`}
            </Button>
            <Typography variant="body2" color="textSecondary">
              {describeChosen(chosen)}
            </Typography>
            <Button size="small" disabled={busy} onClick={() => setTicks(new Set())} sx={{ ml: 'auto' }}>Clear</Button>
          </Stack>
        )}
      </Box>

      {house && (
        <HyphenHouseDrawer
          key={house.key} house={house} jobs={jobs} today={today} onSaveLotAddress={saveLotAddress} onClose={() => setHouseKey(null)}
          onOpenOrder={isAdmin ? (id) => navigate(`/hyphen-orders?view=history&house=${encodeURIComponent(house.key)}&order=${id}`) : null}
          onSaved={(key) => { toast(`${house.title}: address saved on its Lot.`); reload(); setHouseKey(key) }}
        />
      )}
      {asking && (
        <PriceChoiceDialog
          questions={priceQuestions(asking)} onCancel={() => setAsking(null)}
          onConfirm={(picked) => { setAsking(null); run(approve, asking, picked) }}
        />
      )}
      {olderPhases.dialog}
      {pdf && <KbOrderPdfDialog key={pdf} orderNumber={pdf} onClose={() => setPdf(null)} onChanged={reload} />}
    </Box>
  )
}
