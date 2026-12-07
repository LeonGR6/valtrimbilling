import { useMemo } from 'react'
import { Link as RouterLink, useNavigate } from 'react-router-dom'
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
import HistoryRoundedIcon from '@mui/icons-material/HistoryRounded'
import CatalogSection from './CatalogSection.jsx'
import SuggestionFilterBar, { NoSuggestionMatch } from './SuggestionFilterBar.jsx'
import { useSuggestionFilter } from '../../hooks/useSuggestionFilter.js'
import { formatCurrency } from '../../utils/drawInvoiceFormatters.js'

const money = { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }
// The Past Lots named on a row before "+N more".
const SHOWN_LOTS = 6

/** "Lot 12, Lot 13, Lot 20 +3 more". */
function lotsText(lines) {
  const names = lines.map((line) => line.location)
  const shown = names.slice(0, SHOWN_LOTS).join(', ')
  return names.length > SHOWN_LOTS ? `${shown} +${names.length - SHOWN_LOTS} more` : shown
}

// What a Draft or Pending one waits for before it can be invoiced.
const WAITING = {
  DRAFT: { label: 'Draft', hint: 'Submit and approve it first' },
  PENDING: { label: 'Pending approval', hint: 'Approve it first' },
}

/**
 * Extra / Change Orders (Past Lots): the Extras / COs not invoiced yet with Other lines marked as Past Lots when they
 * were created, Lots built in the past that no Package will bill. An approved one is ready: "Create invoice" opens it
 * with its invoice preview, where it is invoiced like from the Change Orders tab (the invoice takes every line of the
 * Extra / CO). A Draft or Pending one is listed too, waiting for its approval. The section is always there, empty or not.
 */
export default function ChangeOrderPastLotsPanel({
  suggestions: orders,
  error,
  onRetry,
  canInvoice,
  open,
  onToggle,
  focused,
  onFocus,
}) {
  const navigate = useNavigate()
  // The shape the Builder / Job filter of the suggestion cards reads.
  const suggestions = useMemo(
    () => orders.map((order) => ({
      ...order,
      job: { id: order.jobId, code: order.jobCode, builder: order.builderName, community: order.community },
    })),
    [orders],
  )
  const filter = useSuggestionFilter(suggestions)
  const ready = suggestions.filter((order) => order.ready).length

  return (
    <CatalogSection
      id="change-order-past-lots"
      icon={<HistoryRoundedIcon />}
      iconSx={{ bgcolor: 'secondary.light', color: 'secondary.dark' }}
      title="Extra / Change Orders (Past Lots)"
      count={suggestions.length}
      countColor="secondary"
      hint={suggestions.length === 0
        ? 'Extras / COs created with Past Lots no Package will bill.'
        : `${ready} ready to invoice · ${suggestions.length - ready} waiting for approval`}
      open={open}
      onToggle={onToggle}
      focused={focused}
      onFocus={onFocus}
    >
      {error && (
        <Alert
          severity="error"
          sx={{ m: 1.5 }}
          action={<Button color="inherit" size="small" onClick={onRetry}>Retry</Button>}
        >
          {error}
        </Alert>
      )}
      {suggestions.length === 0 && !error && (
        <Typography variant="body2" color="text.secondary" sx={{ px: { xs: 1.5, md: 2 }, py: 1.5 }}>
          No Extra / CO has Past Lots to invoice. Tick Past Lot on its Other lines when you create one.
        </Typography>
      )}
      <SuggestionFilterBar filter={filter} label="Extra / Change Orders (Past Lots)" />
      <NoSuggestionMatch filter={filter} />
      {filter.filtered.map((order, index) => {
        const otherCount = order.lineCount - order.pastLotCount
        const otherAmount = Math.round((order.totalAmount - order.pastLotAmount) * 100) / 100
        const credit = order.totalAmount <= 0
        return (
          <Box key={order.id}>
            {index > 0 && <Divider />}
            <Box
              sx={{
                px: { xs: 1.5, md: 2 },
                py: 1.1,
                display: 'grid',
                gap: { xs: 0.75, lg: 2 },
                alignItems: 'center',
                gridTemplateColumns: {
                  xs: '1fr',
                  lg: 'minmax(0, 1.1fr) minmax(0, 1.6fr) 150px auto',
                },
                '&:hover': { bgcolor: 'action.hover' },
              }}
            >
              <Box sx={{ minWidth: 0 }}>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.25 }}>
                  <Typography fontWeight={800}>Job #{order.jobCode}</Typography>
                  <Link component={RouterLink} to={`/change-orders/${order.id}`} fontWeight={700} underline="hover">
                    {order.number}
                  </Link>
                  {!order.ready && (
                    <Chip
                      size="small"
                      color="warning"
                      variant="outlined"
                      label={WAITING[order.status]?.label ?? order.status}
                      sx={{ height: 22 }}
                    />
                  )}
                  {order.poCoNumber && (
                    <Chip size="small" variant="outlined" label={order.poCoNumber} sx={{ height: 22, maxWidth: 160 }} />
                  )}
                </Stack>
                <Typography
                  variant="body2"
                  color="text.secondary"
                  noWrap
                  title={`${order.builderName} · ${order.community}`}
                >
                  {order.builderName} · {order.community}
                </Typography>
              </Box>

              <Box sx={{ minWidth: 0 }}>
                <Typography variant="caption" color="text.secondary" component="div">
                  {order.pastLotCount} Past {order.pastLotCount === 1 ? 'Lot' : 'Lots'} · {formatCurrency(order.pastLotAmount)}
                </Typography>
                <Typography
                  variant="body2"
                  fontWeight={700}
                  noWrap
                  title={order.lines.map((line) => `${line.location}: ${line.scope} ${formatCurrency(line.amount)}`).join('\n')}
                >
                  {lotsText(order.lines)}
                </Typography>
                {order.lines.length === 1 && (
                  <Typography variant="caption" color="text.secondary" component="div" noWrap title={order.lines[0].scope}>
                    {order.lines[0].scope}
                  </Typography>
                )}
              </Box>

              <Box>
                <Typography variant="caption" color="text.secondary" component="div">
                  Invoice
                </Typography>
                <Typography fontWeight={800} sx={money}>{formatCurrency(order.totalAmount)}</Typography>
                {otherCount > 0 && (
                  <Typography variant="caption" color="warning.main" component="div">
                    {`+${otherCount} other ${otherCount === 1 ? 'line' : 'lines'} (${formatCurrency(otherAmount)})`}
                  </Typography>
                )}
              </Box>

              {order.ready ? (
                <Button
                  variant="contained"
                  color="secondary"
                  size="small"
                  disabled={!canInvoice || credit}
                  title={credit ? 'Its total is a credit or zero: it is not invoiced.' : undefined}
                  onClick={() => navigate(`/change-orders/${order.id}`, { state: { openInvoice: true } })}
                  aria-label={`Create invoice for ${order.number}, Job #${order.jobCode}`}
                  disableElevation
                  sx={{ flexShrink: 0, justifySelf: { xs: 'stretch', lg: 'end' } }}
                >
                  Create invoice
                </Button>
              ) : (
                <Button
                  variant="outlined"
                  color="inherit"
                  size="small"
                  title={WAITING[order.status]?.hint}
                  onClick={() => navigate(`/change-orders/${order.id}`)}
                  aria-label={`Open ${order.number}, Job #${order.jobCode}: ${WAITING[order.status]?.hint ?? ''}`}
                  sx={{ flexShrink: 0, justifySelf: { xs: 'stretch', lg: 'end' } }}
                >
                  {WAITING[order.status]?.hint ?? 'Open'}
                </Button>
              )}
            </Box>
          </Box>
        )
      })}
    </CatalogSection>
  )
}
