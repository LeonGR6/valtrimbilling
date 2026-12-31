import { useMemo, useState } from 'react'
import { Box, Button, Link, Paper, Skeleton, Stack, Typography } from '@mui/material'

import { CatalogEmptyState, focusRingSx } from '../../../components/common/CatalogPage'
import { ACTIVITY_VIEWS, dayTitle, filterActivity, groupByDay } from '../services/hyphenActivity.js'
import { builderChoices } from '../services/hyphenOrderRecord.js'
import { Filters, HyphenFilter } from './HyphenBits.jsx'
import { EventBlock } from './HyphenLedger.jsx'
import { ledgerSx } from './hyphenListStyles.js'

const DAYS = 14

function House({ house, events, onOpenHouse, onOpenOrder }) {
  return (
    <Box
      component="article" aria-label={`${house.title}, ${house.place}`}
      sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '200px minmax(0, 1fr)' }, columnGap: 3, px: 2, py: 1, borderTop: 1, borderColor: 'divider', '&:first-of-type': { borderTop: 0 } }}
    >
      <Box sx={{ py: 0.75 }}>
        <Link
          component="button" type="button" underline="hover" variant="body1" onClick={() => onOpenHouse(house.key)}
          sx={{ ...focusRingSx, fontWeight: 700, textAlign: 'left', lineHeight: 1.35 }}
        >
          {house.title}
        </Link>
        <Typography variant="body2" color="textSecondary">{[house.place, ...house.facts].join(', ')}</Typography>
      </Box>
      <Box sx={ledgerSx}>
        {events.map((event) => <EventBlock key={event.id} event={event} onOpenOrder={onOpenOrder} />)}
      </Box>
    </Box>
  )
}

/** Everything the builders sent, the newest day first and house by house, next to what Valtrim has. */
export default function HyphenActivity({ activity, orders, loading, today, onOpenHouse, onOpenOrder }) {
  const [view, setView] = useState('all')
  const [search, setSearch] = useState('')
  const [builder, setBuilder] = useState('all')
  const [shown, setShown] = useState(DAYS)
  const choices = useMemo(() => builderChoices(orders ?? []), [orders])
  const found = useMemo(() => filterActivity(activity?.events ?? [], { search, builder }), [activity, search, builder])
  const byView = useMemo(() => Object.fromEntries(ACTIVITY_VIEWS.map(({ value }) => [value, groupByDay(found, value)])), [found])

  if (loading || !activity) {
    return (
      <Stack spacing={2} role="status" aria-label="Loading what the builders sent">
        <Skeleton variant="rounded" height={44} sx={{ maxWidth: 720 }} />
        {[1, 2, 3].map((key) => <Skeleton key={key} variant="rounded" height={160} />)}
      </Stack>
    )
  }

  const count = (value) => byView[value].reduce((sum, day) => sum + day.houses.length, 0)
  const options = ACTIVITY_VIEWS.filter(({ value }) => value === 'all' || value === view || activity.counts[value] > 0).map((option) => ({ ...option, count: count(option.value) }))
  const days = byView[view]

  return (
    <>
      <Stack spacing={1.5} sx={{ mb: 2.5 }}>
        <HyphenFilter value={view} onChange={(next) => { setView(next); setShown(DAYS) }} label="What the builders sent" options={options} />
        <Filters builder={builder} onBuilder={setBuilder} choices={choices} search={search} onSearch={setSearch} />
      </Stack>
      {view === 'nolot' && days.length > 0 && (
        <Typography variant="body2" sx={{ mb: 2, maxWidth: '75ch' }}>
          Valtrim does not know which Lot these are for. Open one and choose its Lot; everything the builder sends for that house will then be on it.
        </Typography>
      )}
      {days.length === 0 && (
        <Paper variant="outlined" sx={{ borderRadius: 2 }}>
          <CatalogEmptyState title={activity.events.length > 0 ? 'Nothing matches' : 'Nothing from Hyphen yet'} description={activity.events.length > 0 ? 'Try another search or filter.' : 'What the builders send shows up here as it comes.'} />
        </Paper>
      )}
      <Stack spacing={3}>
        {days.slice(0, shown).map(({ day, houses }) => (
          <Box key={day} component="section" aria-label={dayTitle(day, today)}>
            <Typography component="h2" variant="h6" sx={{ fontWeight: 700, mb: 1 }}>{dayTitle(day, today)}</Typography>
            <Paper variant="outlined" sx={{ borderRadius: 1, overflow: 'hidden' }}>
              {houses.map(({ house, events }) => <House key={house.key} house={house} events={events} onOpenHouse={onOpenHouse} onOpenOrder={onOpenOrder} />)}
            </Paper>
          </Box>
        ))}
      </Stack>
      {days.length > shown && (
        <Box sx={{ textAlign: 'center', mt: 2 }}>
          <Button onClick={() => setShown((value) => value + DAYS)}>Show earlier days ({days.length - shown} left)</Button>
        </Box>
      )}
    </>
  )
}
