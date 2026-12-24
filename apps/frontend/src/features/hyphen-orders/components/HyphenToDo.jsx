import { useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import { Box, Button, ButtonBase, Link, Paper, Skeleton, Stack, Typography } from '@mui/material'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded'

import { CatalogEmptyState, focusRingSx } from '../../../components/common/CatalogPage'
import { formatDay, formatMoney } from '../../../utils/format.js'
import { AREAS } from '../services/hyphenToDo.js'
import { HyphenFilter } from './HyphenBits.jsx'

const SHOWN = 5
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`

function ToDoRow({ row, group, onOpen }) {
  // A date of the Calendar with no order on screen goes straight to where it is solved.
  const goes = row.orderIds.length > 0 ? { onClick: onOpen } : { component: RouterLink, to: row.to ?? group.to }
  return (
    <ButtonBase
      {...goes}
      sx={{
        ...focusRingSx, width: '100%', px: 2, py: 1.25, columnGap: 2, rowGap: 0.5, textAlign: 'left', color: 'text.primary', borderTop: 1, borderColor: 'divider',
        display: 'grid', alignItems: 'baseline', gridTemplateColumns: { xs: '1fr auto', md: 'minmax(140px, 200px) minmax(0, 1fr) 88px 92px 20px' },
        '&:hover': { bgcolor: 'action.hover' }, '&:focus-visible': { ...focusRingSx['&:focus-visible'], outlineOffset: -2 },
      }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: 700 }}>{row.title}</Typography>
        <Typography variant="body2" color="textSecondary">{row.place}</Typography>
      </Box>
      <Typography variant="body2" sx={{ gridRow: { xs: 2, md: 'auto' }, gridColumn: { xs: '1 / -1', md: 'auto' }, overflowWrap: 'anywhere' }}>{row.detail}</Typography>
      <Typography variant="body2" color={row.late > 0 ? 'error' : 'textSecondary'} sx={{ textAlign: { xs: 'right', md: 'left' }, fontWeight: row.late > 0 ? 700 : 400 }}>
        {row.late > 0 ? plural(row.late, 'day late', 'days late') : formatDay(row.date, { style: 'monthDay' })}
      </Typography>
      <Typography
        variant="body2" color={(row.amount ?? 0) < 0 ? 'error' : 'textPrimary'}
        sx={{ textAlign: 'right', fontWeight: 600, fontVariantNumeric: 'tabular-nums', display: { xs: row.amount ? 'block' : 'none', md: 'block' }, gridColumn: { xs: '1 / -1', md: 'auto' } }}
      >
        {row.amount ? formatMoney(row.amount) : ''}
      </Typography>
      <ChevronRightRoundedIcon fontSize="small" color="action" aria-hidden sx={{ alignSelf: 'center', display: { xs: 'none', md: 'block' } }} />
    </ButtonBase>
  )
}

/** One kind of work: what it is, where it is done, and each thing that waits for it. */
function Group({ group, onOpen }) {
  const [all, setAll] = useState(false)
  const rows = all ? group.rows : group.rows.slice(0, SHOWN)
  const left = group.rows.length - SHOWN
  // A click goes through this kind of work, one order after another.
  const queue = [...new Set(group.rows.flatMap((row) => row.orderIds.slice(0, 1)))]

  return (
    <Paper variant="outlined" component="section" aria-label={group.title} sx={{ borderRadius: 2, overflow: 'hidden' }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 1.25, sm: 2 }} sx={{ px: 2, py: 1.5, alignItems: { sm: 'center' }, justifyContent: 'space-between' }}>
        <Box>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'baseline' }}>
            <Typography component="h2" sx={{ fontWeight: 700 }}>{group.title}</Typography>
            <Typography component="span" color={group.tone} sx={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{group.rows.length}</Typography>
          </Stack>
          <Typography variant="body2" color="textSecondary">{group.help}</Typography>
        </Box>
        {group.action && (
          <Button component={RouterLink} to={group.to} variant="outlined" size="small" sx={{ flexShrink: 0, alignSelf: { xs: 'flex-start', sm: 'center' } }}>{group.action}</Button>
        )}
      </Stack>
      {rows.map((row) => <ToDoRow key={row.id} row={row} group={group} onOpen={() => onOpen(row.orderIds[0], queue)} />)}
      {left > 0 && (
        <Box sx={{ borderTop: 1, borderColor: 'divider', px: 1, py: 0.5 }}>
          <Button size="small" onClick={() => setAll((value) => !value)}>{all ? 'Show fewer' : `Show ${left} more`}</Button>
        </Box>
      )}
    </Paper>
  )
}

/** The first thing on the page: what the Hyphen orders need from a person, put together by where it is done. */
export default function HyphenToDo({ toDo, loading, openCount, onOpen, onSeeOrders }) {
  const [area, setArea] = useState('all')

  if (loading || !toDo) {
    return (
      <Stack spacing={2} role="status" aria-label="Loading what there is to do">
        <Skeleton variant="rounded" height={44} sx={{ maxWidth: 560 }} />
        {[1, 2, 3].map((key) => <Skeleton key={key} variant="rounded" height={132} />)}
      </Stack>
    )
  }

  const { groups, quiet, total } = toDo
  const counts = Object.fromEntries(AREAS.map(({ value }) => [
    value, groups.filter((group) => value === 'all' || group.area === value).reduce((sum, group) => sum + group.rows.length, 0),
  ]))
  // An area that was finished has nothing left to show: back to all of it.
  const current = counts[area] > 0 ? area : 'all'
  const shown = groups.filter((group) => current === 'all' || group.area === current)
  const areas = AREAS.filter(({ value }) => value === 'all' || counts[value] > 0)

  return (
    <Stack spacing={2}>
      {total > 0 && areas.length > 2 && (
        <HyphenFilter value={current} onChange={setArea} label="Kind of work" options={areas.map(({ value, label }) => ({ value, label, count: counts[value] }))} />
      )}
      {shown.map((group) => <Group key={group.key} group={group} onOpen={onOpen} />)}
      {total === 0 && (
        <Paper variant="outlined" sx={{ borderRadius: 2 }}>
          <CatalogEmptyState
            icon={<CheckCircleRoundedIcon color="success" sx={{ fontSize: 36 }} aria-hidden />}
            title="Nothing to do" description="New orders show up here only when they need somebody."
          />
        </Paper>
      )}
      {current === 'all' && quiet.length > 0 && (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', px: 2, pt: 0.5 }}>
          <CheckCircleRoundedIcon color="success" fontSize="small" aria-hidden sx={{ mt: '1px' }} />
          <Typography variant="body2">
            {quiet.length} of the {plural(openCount, 'open order', 'open orders')} {quiet.length === 1 ? 'needs' : 'need'} nothing from you.{' '}
            <Link component="button" type="button" variant="body2" onClick={onSeeOrders} sx={{ ...focusRingSx, verticalAlign: 'baseline' }}>See every order</Link>
          </Typography>
        </Stack>
      )}
    </Stack>
  )
}
