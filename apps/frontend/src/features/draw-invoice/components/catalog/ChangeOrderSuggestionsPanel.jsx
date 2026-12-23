import { useMemo } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import {
  Alert,
  Box,
  Button,
  Chip,
  Divider,
  Link,
  Stack,
  Typography,
} from '@mui/material'
import EventRoundedIcon from '@mui/icons-material/EventRounded'
import HistoryRoundedIcon from '@mui/icons-material/HistoryRounded'
import CatalogSection from './CatalogSection.jsx'
import SuggestionFilterBar, { NoSuggestionMatch } from './SuggestionFilterBar.jsx'
import { useSuggestionFilter } from '../../hooks/useSuggestionFilter.js'
import { formatCurrency, formatDate, formatLongDate } from '../../utils/drawInvoiceFormatters.js'
import { describeChangeOrderEvents } from '../../../change-orders/utils/changeOrderSuggestions.js'
import ChangeOrderPackageButton from '../../../change-orders/components/ChangeOrderPackageButton.jsx'
import ChangeOrderPackageWarnings from '../../../change-orders/components/ChangeOrderPackageWarnings.jsx'

const money = { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }

function groupLabel(item) {
  if (item.mode === 'ANY_DATE') return { title: 'Ready anytime', detail: 'The Builder bills on any date' }
  if (item.isMissedCutoff) return { title: `Missed cutoff ${formatLongDate(item.cutoffDate)}`, detail: 'Ready by a cutoff that already passed' }
  const count = item.businessDaysRemaining
  return {
    title: `Cutoff ${formatLongDate(item.cutoffDate)}`,
    detail: item.isCutoffToday ? 'Cutoff today' : `${count} business ${count === 1 ? 'day' : 'days'} remaining`,
  }
}

function groupSuggestions(items) {
  const groups = new Map()
  for (const item of items) {
    const key = item.mode === 'ANY_DATE' ? 'ANY_DATE' : `${item.isMissedCutoff ? 'MISSED' : 'CUTOFF'}:${item.cutoffDate}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  return [...groups.entries()].map(([key, rows]) => ({ key, rows }))
}

/**
 * Extra / Change Orders: the approved Extras / COs whose Calendar events (their own CO event, or the EXT, DM or HW
 * they go with) fall by the Builder's cutoff, grouped by cutoff like Package Suggestions. "Generate package" opens
 * its Generate Package dialog right here; once it has its Package it leaves the list (`onChanged` reads it again).
 * What the PDF would miss (no Release template, no PO) is warned on the row (`readiness`, by Extra / CO id).
 * Those still waiting for an event date are only counted.
 */
export default function ChangeOrderSuggestionsPanel({
  suggestions: items,
  waiting = [],
  loading,
  error,
  onRetry,
  onChanged,
  readiness = {},
  onOpenDocuments,
  canGenerate,
  open,
  onToggle,
  focused,
  onFocus,
}) {
  // The shape the Builder / Job filter of the suggestion cards reads.
  const suggestions = useMemo(
    () => items.map((item) => ({
      ...item,
      job: { ...item.job, code: item.job.code, builder: item.order.builderName, community: item.order.community },
    })),
    [items],
  )
  const filter = useSuggestionFilter(suggestions)
  const groups = groupSuggestions(filter.filtered)
  const empty = !loading && !error && suggestions.length === 0

  return (
    <CatalogSection
      id="change-order-suggestions"
      icon={<HistoryRoundedIcon />}
      iconSx={{ bgcolor: 'secondary.light', color: 'secondary.dark' }}
      title="Extra / Change Orders"
      count={loading || error ? null : suggestions.length}
      countColor="secondary"
      hint={empty
        ? 'No approved Extra / CO is ready by its Builder cutoff.'
        : 'Calendar-based: approved Extras / COs whose events fall by the Builder cutoff.'}
      loading={loading}
      open={open}
      onToggle={onToggle}
      focused={focused}
      onFocus={onFocus}
    >
      {error && (
        <Box sx={{ p: 1.5 }}>
          <Alert severity="warning" action={<Button color="inherit" size="small" onClick={onRetry}>Retry</Button>}>
            The Extra / CO suggestions are unavailable: {error}
          </Alert>
        </Box>
      )}

      {empty && (
        <Box sx={{ px: 2, py: 1.5 }}>
          <Typography variant="body2" sx={{ fontWeight: 750 }}>No Extra / CO to package right now</Typography>
          <Typography variant="body2" color="textSecondary">
            None of the approved Extras / COs not invoiced yet has its events done by its Builder cutoff.
          </Typography>
        </Box>
      )}

      {!loading && !error && (
        <>
          <SuggestionFilterBar filter={filter} label="Extra / Change Orders" />
          <NoSuggestionMatch filter={filter} />
        </>
      )}

      {!loading && !error && groups.map(({ key, rows }, groupIndex) => {
        const label = groupLabel(rows[0])
        return (
          <Box key={key}>
            {groupIndex > 0 && <Divider />}
            <Stack
              direction="row"
              spacing={1}
              sx={{
                px: { xs: 1.5, md: 2 },
                py: 0.6,
                alignItems: 'center',
                bgcolor: 'action.hover',
                borderBottom: 1,
                borderColor: 'divider',
              }}
            >
              <EventRoundedIcon color={rows[0].isMissedCutoff ? 'warning' : 'action'} sx={{ fontSize: 16 }} />
              <Typography variant="body2" sx={{ fontWeight: 800 }}>{label.title}</Typography>
              <Typography variant="caption" color="textSecondary" sx={{ flex: 1 }}>{label.detail}</Typography>
              <Typography variant="caption" color="textSecondary">
                {rows.length} {rows.length === 1 ? 'Extra / CO' : 'Extras / COs'}
              </Typography>
            </Stack>
            {rows.map((item, index) => (
              <Box key={item.order.id}>
                {index > 0 && <Divider />}
                <Box
                  sx={{
                    px: { xs: 1.5, md: 2 },
                    py: 1.1,
                    display: 'grid',
                    gap: { xs: 0.75, lg: 2 },
                    alignItems: 'center',
                    gridTemplateColumns: { xs: '1fr', lg: 'minmax(0, 1.2fr) minmax(0, 1.4fr) 140px auto' },
                    '&:hover': { bgcolor: 'action.hover' },
                  }}
                >
                  <Box sx={{ minWidth: 0 }}>
                    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.25 }}>
                      <Typography sx={{ fontWeight: 800 }}>Job #{item.job.code}</Typography>
                      <Link component={RouterLink} to={`/change-orders/${item.order.id}`} sx={{ fontWeight: 700 }} underline="hover">
                        {item.order.number}
                      </Link>
                      {item.order.poCoNumber && (
                        <Chip size="small" variant="outlined" label={`PO / CO # ${item.order.poCoNumber}`} sx={{ height: 22, maxWidth: 200 }} />
                      )}
                    </Stack>
                    <Typography variant="body2" color="textSecondary" noWrap title={`${item.order.builderName} · ${item.order.community}`}>
                      {item.order.builderName} · {item.order.community}
                    </Typography>
                  </Box>

                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="caption" color="textSecondary" component="div">
                      {item.order.lineCount} {item.order.lineCount === 1 ? 'line' : 'lines'} · done by {formatDate(item.readyDate)}
                    </Typography>
                    <Typography variant="body2" sx={{ fontWeight: 650 }} noWrap title={describeChangeOrderEvents(item.dates, formatDate)}>
                      {describeChangeOrderEvents(item.dates, formatDate)}
                    </Typography>
                  </Box>

                  <Box>
                    <Typography variant="caption" color="textSecondary" component="div">Invoice</Typography>
                    <Typography sx={{ fontWeight: 800, ...money }}>{formatCurrency(item.order.totalAmount)}</Typography>
                  </Box>

                  <Stack spacing={0.5} sx={{ alignItems: { xs: 'stretch', lg: 'flex-end' }, justifySelf: { xs: 'stretch', lg: 'end' } }}>
                    {canGenerate && <ChangeOrderPackageButton order={item.order} onChanged={onChanged} size="small" />}
                    <ChangeOrderPackageWarnings
                      readiness={readiness[String(item.order.id)]}
                      onOpenDocuments={onOpenDocuments}
                      sx={{ justifyContent: { xs: 'flex-start', lg: 'flex-end' } }}
                    />
                  </Stack>
                </Box>
              </Box>
            ))}
          </Box>
        )
      })}

      {!loading && !error && waiting.length > 0 && (
        <Box sx={{ px: 2, py: 1, borderTop: 1, borderColor: 'divider' }}>
          <Typography variant="caption" color="textSecondary">
            {waiting.length} approved {waiting.length === 1 ? 'Extra / CO waits' : 'Extras / COs wait'} for an event date on
            some of {waiting.length === 1 ? 'its' : 'their'} lines: {waiting.slice(0, 6).map(({ order }) => order.number).join(', ')}
            {waiting.length > 6 ? ` and ${waiting.length - 6} more` : ''}.
          </Typography>
        </Box>
      )}
    </CatalogSection>
  )
}
