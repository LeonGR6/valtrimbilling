import { useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import { Box, Button, Checkbox, Chip, Link, Paper, Skeleton, Stack, Tooltip, Typography } from '@mui/material'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import CheckRoundedIcon from '@mui/icons-material/CheckRounded'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'

import { CatalogEmptyState, focusRingSx } from '../../../components/common/CatalogPage'
import { useToast } from '../../../components/common/Toasts'
import { formatMoney } from '../../../utils/format.js'
import DateNoticeDialog from '../../calendar/components/DateNoticeDialog.jsx'
import { SIGN } from '../services/hyphenActivity.js'
import { ORDER_STATE, lotsInSheet } from '../services/hyphenApprovals.js'
import { SignMark } from './HyphenLedger.jsx'
import { JobPicker, LotPicker } from './HyphenPlacePicker.jsx'
import { CommunityReview } from './HyphenSheets.jsx'
import { ledgerSx } from './hyphenListStyles.js'

const WIDE = '@container ledger (min-width: 640px)'
// The line of one item: its tick, its sign, what the builder sent, how much, and what approving saves.
const LINE = { display: 'grid', columnGap: 1, alignItems: 'start', gridTemplateColumns: '24px 22px minmax(0, 1fr) auto', [WIDE]: { gridTemplateColumns: '24px 22px minmax(0, 1fr) 92px 230px' } }

function StateChip({ state }) {
  const { label, color, help } = ORDER_STATE[state]
  return <Tooltip title={help}><Chip size="small" variant="outlined" color={color} label={label} sx={{ height: 20, mr: 0.75, fontWeight: 600 }} /></Tooltip>
}

/** If the Lot is in the Sequence Sheet: what a person has to know before approving. */
function SheetMark({ sheet }) {
  const Icon = sheet.in ? CheckRoundedIcon : ErrorOutlineRoundedIcon
  return (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'flex-start', color: sheet.in ? 'success.main' : 'warning.main' }}>
      <Icon sx={{ fontSize: 16, mt: '2px' }} aria-hidden />
      <Typography variant="body2" color="inherit">{sheet.label}</Typography>
    </Stack>
  )
}

const list = (keys) => `Lot${keys.length === 1 ? '' : 's'} ${keys.join(', ')}`

/** What tying a community to a Job does, once it is chosen. */
function JobAnswer({ item, job }) {
  const { inSheet, missing } = lotsInSheet(job, item.lots)
  return (
    <>
      {inSheet.length > 0 && <SheetMark sheet={{ in: true, label: `${list(inSheet)}: in the Sequence Sheet of Job ${job.code}. Their addresses are saved.` }} />}
      {missing.length > 0 && <SheetMark sheet={{ in: false, label: `${list(missing)}: not in the Sequence Sheet. You add ${missing.length === 1 ? 'it' : 'them'} next, here.` }} />}
    </>
  )
}

const choiceOf = (item, choices) => choices[item.id] ?? { jobId: item.suggested?.jobId ?? null, lot: null }
const isReady = (item, choices) => !item.needs || (item.needs === 'job' ? Boolean(choiceOf(item, choices).jobId) : Boolean(choiceOf(item, choices).lot))

function Item({ item, ticked, choice, jobs, busy, onTick, onChoose }) {
  const gone = item.sign === SIGN.CANCELLED && item.strike !== false
  const ready = isReady(item, { [item.id]: choice })
  const label = [item.code, item.name].filter(Boolean).join(' ')
  return (
    <Box component="li" sx={{ ...LINE, py: 0.5 }}>
      {item.tick === null ? <span /> : (
        <Checkbox size="small" checked={ticked} disabled={busy || !ready} onChange={onTick} slotProps={{ input: { 'aria-label': `Approve ${label}` } }} sx={{ p: 0, width: 24, height: 22 }} />
      )}
      {item.sign ? <SignMark sign={item.sign} /> : <span />}
      <Box sx={{ typography: 'body2', minWidth: 0, overflowWrap: 'anywhere', ...(!item.sign && { ml: '-30px' }) }}>
        <Typography variant="body2" component="span" color={gone ? 'textSecondary' : 'textPrimary'} sx={{ textDecoration: gone ? 'line-through' : 'none' }}>
          {item.state && <StateChip state={item.state} />}
          {item.code && <Box component="span" sx={{ fontWeight: 600 }}>{item.code} </Box>}{item.name}
        </Typography>
        {item.note && <Typography variant="body2" component="span" color="textSecondary"> {item.note}</Typography>}
        {item.after && <Typography variant="body2" color="textSecondary">{item.after}</Typography>}
        {item.needs && (
          <Box sx={{ mt: 1, mb: 0.5 }}>
            {item.needs === 'job'
              ? <JobPicker jobs={jobs} builderId={item.save.builderId} jobId={choice.jobId} disabled={busy} onChange={onChoose} />
              : <LotPicker jobs={jobs} address={item.save.address} builderId={item.save.builderId} choice={choice} disabled={busy} onChange={onChoose} />}
          </Box>
        )}
        {item.needs === 'job' && choice.jobId && <JobAnswer item={item} job={jobs.find((job) => job.id === choice.jobId)} />}
      </Box>
      <Typography variant="body2" color={(item.amount ?? 0) < 0 ? 'error' : 'textPrimary'} sx={{ textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
        {item.amount === null ? '' : formatMoney(item.amount)}
      </Typography>
      <Box sx={{ typography: 'body2', gridColumn: '3 / -1', [WIDE]: { gridColumn: 'auto' } }}>
        <Typography variant="body2" component="span" color={item.tone === 'default' ? 'textSecondary' : item.tone} sx={{ fontWeight: item.tone === 'default' ? 400 : 600 }}>{item.needs === 'job' && choice.jobId ? 'Approve ties the community to this Job' : item.effect}</Typography>
        {item.link && <Link component={RouterLink} to={item.link.to} variant="body2" sx={{ ...focusRingSx, display: 'block', width: 'fit-content' }}>{item.link.label}</Link>}
      </Box>
    </Box>
  )
}

function Group({ group, isTicked, choices, jobs, busy, onTick, onChoose, onSkip, onOpenHouse }) {
  const items = group.rows.flatMap((row) => row.items).filter((item) => item.tick !== null && isReady(item, choices))
  const ticked = items.filter(isTicked).length
  // The tick of the Job takes what is clear; what asks for a decision is ticked one by one.
  const clear = items.filter((item) => item.clear)
  const all = clear.length > 0 ? clear : items
  return (
    <Paper variant="outlined" component="section" aria-label={`${group.title} ${group.place ?? ''}`} sx={{ borderRadius: 1, overflow: 'hidden' }}>
      <Stack direction="row" spacing={1} sx={{ px: 2, py: 1, alignItems: 'center', bgcolor: 'action.hover' }}>
        {items.length > 0 && (
          <Checkbox
            size="small" checked={ticked === items.length} indeterminate={ticked > 0 && ticked < items.length} disabled={busy}
            onChange={() => (all.every(isTicked) ? onTick(items, false) : onTick(all, true))} slotProps={{ input: { 'aria-label': `Approve all of ${group.title}` } }} sx={{ p: 0, width: 24 }}
          />
        )}
        <Typography component="h2" variant="body1" sx={{ fontWeight: 700 }}>{group.title}</Typography>
        <Typography variant="body2" color="textSecondary">{group.place}</Typography>
      </Stack>
      {group.rows.map((row) => {
        const skips = row.items.filter((item) => item.skip)
        const options = row.items.filter((item) => item.kind === 'option')
        return (
          <Box
            key={row.key}
            sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '190px minmax(0, 1fr)' }, columnGap: 2, px: 2, py: 1, borderTop: 1, borderColor: 'divider' }}
          >
            <Box sx={{ py: 0.5 }}>
              {row.house ? (
                <Link component="button" type="button" underline="hover" variant="body2" onClick={() => onOpenHouse(row.house)} sx={{ ...focusRingSx, fontWeight: 700, textAlign: 'left' }}>{row.title}</Link>
              ) : <Typography variant="body2" sx={{ fontWeight: 700 }}>{row.title}</Typography>}
              {row.facts.length > 0 && <Typography variant="body2" color="textSecondary">{row.facts.join(', ')}</Typography>}
              {row.sheet && <SheetMark sheet={row.sheet} />}
              {row.address && <SheetMark sheet={row.address} />}
              {(skips.length > 0 || options.length > 0) && (
                <Link component="button" type="button" variant="body2" color="textSecondary" disabled={busy} onClick={() => onSkip(options.length > 0 ? options : skips)} sx={{ ...focusRingSx, display: 'block', mt: 0.25 }}>
                  {options.length > 0 ? 'Do not save' : skips[0].skip}
                </Link>
              )}
            </Box>
            <Box sx={ledgerSx}>
              <Stack component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                {row.items.map((item) => (
                  <Item
                    key={item.id} item={item} ticked={isTicked(item)} choice={choiceOf(item, choices)} jobs={jobs} busy={busy}
                    onTick={() => onTick([item], !isTicked(item))} onChoose={(choice) => onChoose(item, choice)}
                  />
                ))}
              </Stack>
            </Box>
          </Box>
        )
      })}
    </Paper>
  )
}

/** One section: what arrived, and one button that saves what the person ticks. */
export default function HyphenApprovals({ section, newLots, jobs, loading, approval, onOpenHouse, onNewLotsSaved }) {
  const [ticks, setTicks] = useState({})
  const [choices, setChoices] = useState({})
  const toast = useToast()
  const [notice, setNotice] = useState(null)
  const { approve, skip, busy } = approval

  if (!section && loading) {
    return (
      <Stack spacing={2} role="status" aria-label="Loading what arrived from Hyphen">
        <Skeleton variant="rounded" height={24} sx={{ maxWidth: 480 }} />
        {[1, 2, 3].map((key) => <Skeleton key={key} variant="rounded" height={150} />)}
      </Stack>
    )
  }

  const items = section.groups.flatMap((group) => group.rows.flatMap((row) => row.items))
  const isTicked = (item) => item.tick !== null && isReady(item, choices) && (ticks[item.id] ?? item.tick)
  const chosen = items.filter(isTicked)
  const lots = section.key === 'orders' ? newLots : []
  const savesNothing = chosen.length > 0 && chosen.every((item) => item.kind === 'seen')

  const run = async (work) => {
    setNotice(await work())
  }

  return (
    <Box>
      <Typography sx={{ mb: section.key === 'orders' ? 1 : 2, maxWidth: '75ch' }}>{section.help}</Typography>
      {section.key === 'orders' && (
        <Stack component="dl" spacing={0.5} sx={{ m: 0, mb: 2 }}>
          {['ORDERED', 'RECEIVED'].map((state) => (
            <Stack key={state} direction="row" sx={{ alignItems: 'baseline' }}>
              <Box component="dt" sx={{ minWidth: 84 }}><StateChip state={state} /></Box>
              <Typography component="dd" variant="body2" sx={{ m: 0 }}>{ORDER_STATE[state].help}</Typography>
            </Stack>
          ))}
        </Stack>
      )}
      {items.length === 0 && lots.length === 0 && (
        <Paper variant="outlined" sx={{ borderRadius: 1 }}>
          <CatalogEmptyState icon={<CheckCircleRoundedIcon color="success" sx={{ fontSize: 36 }} aria-hidden />} title="Nothing to approve" description="What the builders send next shows up here." />
        </Paper>
      )}

      <Stack spacing={2}>
        {lots.map((community) => (
          <Paper key={community.key} variant="outlined" sx={{ borderRadius: 1, p: 2 }}>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
              <Typography component="h2" variant="body1" sx={{ fontWeight: 700 }}>{community.job.community}</Typography>
              <Typography variant="body2" color="textSecondary">Job {community.job.code}</Typography>
            </Stack>
            <Box sx={{ mb: 1.5 }}><SheetMark sheet={{ in: false, label: 'These Lots are not in the Sequence Sheet. Approving adds them, with their Plan, Options and address.' }} /></Box>
            <CommunityReview community={community} newOnly onSkip={(orderIds) => { toast(`${community.job.community}: not added to the Sequence Sheet.`); onNewLotsSaved(orderIds) }}
              onSaved={(saved) => { saved.told.forEach((text) => toast(text)); onNewLotsSaved(saved.orderIds) }}
            />
          </Paper>
        ))}
        {section.groups.map((group) => (
          <Group
            key={group.key} group={group} isTicked={isTicked} choices={choices} jobs={jobs} busy={busy} onOpenHouse={onOpenHouse}
            onTick={(list, on) => setTicks((current) => ({ ...current, ...Object.fromEntries(list.map((item) => [item.id, on])) }))}
            onChoose={(item, choice) => {
              // The other houses of its street are of the same Job.
              const street = items.filter((other) => item.needs === 'lot' && other.needs === 'lot' && other.id !== item.id && other.save.street === item.save.street && !choiceOf(other, choices).jobId)
              setChoices((current) => ({ ...current, ...Object.fromEntries(street.map((other) => [other.id, { jobId: choice.jobId, lot: null }])), [item.id]: choice }))
              // Choosing it is already saying yes.
              setTicks((current) => ({ ...current, [item.id]: item.needs === 'job' ? Boolean(choice.jobId) : Boolean(choice.lot) }))
            }}
            onSkip={(list) => run(() => skip(list))}
          />
        ))}
      </Stack>

      {items.length > 0 && (
        <Stack
          direction="row" spacing={2}
          sx={{ position: 'sticky', bottom: 0, zIndex: 2, mt: 2, mx: { xs: -2, md: -4 }, px: { xs: 2, md: 4 }, py: 1.5, alignItems: 'center', bgcolor: 'background.paper', borderTop: 1, borderColor: 'divider' }}
        >
          <Button
            variant="contained" size="large" disableElevation disabled={busy || chosen.length === 0}
            onClick={() => run(() => approve(chosen, Object.fromEntries(chosen.map((item) => [item.id, choiceOf(item, choices)]))))}
          >
            {busy ? 'Saving…' : savesNothing ? `Approve (${chosen.length})` : `Approve and save (${chosen.length})`}
          </Button>
          <Typography variant="body2" color="textSecondary">
            {chosen.length === 0 ? 'Tick what you approve.' : 'What is not ticked stays here.'}
          </Typography>
        </Stack>
      )}
      {notice && <DateNoticeDialog notice={notice} onClose={() => setNotice(null)} onSent={(message) => { toast(message); setNotice(null) }} />}
    </Box>
  )
}
