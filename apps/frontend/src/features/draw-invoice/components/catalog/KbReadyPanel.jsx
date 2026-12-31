import { Alert, Box, Button, Divider, Typography } from '@mui/material'
import PaidRoundedIcon from '@mui/icons-material/PaidRounded'
import CatalogSection from './CatalogSection.jsx'
import SuggestionFilterBar, { NoSuggestionMatch } from './SuggestionFilterBar.jsx'
import { useSuggestionFilter } from '../../hooks/useSuggestionFilter.js'
import { formatPhaseBuilding } from '../../../sequence-sheets/utils/phaseBuildingCodes.js'
import { formatCurrency } from '../../utils/drawInvoiceFormatters.js'

const readTime = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

function ReadyRow({ suggestion, disabled, onReview }) {
  const { job, phases, draws, amount, readAt, readFailed } = suggestion
  const scope = phases.map((phase) => formatPhaseBuilding(phase.name, phase.building, { variant: 'short', separator: ' / ' })).join(' · ')
  return (
    <Box
      sx={{
        px: { xs: 1.5, md: 2 }, py: 1.1, display: 'grid', gap: { xs: 0.75, lg: 2 }, alignItems: 'center',
        gridTemplateColumns: { xs: '1fr', lg: 'minmax(0, 1.4fr) minmax(0, 1.4fr) 140px auto' },
        '&:hover': { bgcolor: 'action.hover' },
      }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Typography sx={{ fontWeight: 800 }}>Job #{job.code}</Typography>
        <Typography variant="body2" color="textSecondary" noWrap title={`${job.builder} · ${job.community} · ${scope}`}>
          {job.builder} · {job.community} · {scope}
        </Typography>
      </Box>
      <Box sx={{ minWidth: 0 }}>
        {draws.map(({ drawNumber, lots }) => (
          <Typography key={drawNumber} variant="body2"><strong>Draw #{drawNumber}</strong> · {lots}</Typography>
        ))}
        {readAt && (
          <Typography variant="caption" color={readFailed ? 'warning' : 'textSecondary'} component="div">
            KB Home as read {readTime.format(new Date(readAt))}{readFailed && '; it could not be read since'}
          </Typography>
        )}
      </Box>
      <Box sx={{ textAlign: { lg: 'right' } }}>
        <Typography variant="caption" color="textSecondary" sx={{ display: { lg: 'block' } }}>KB Home orders{' '}</Typography>
        <Typography component="span" sx={{ fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(amount)}</Typography>
      </Box>
      <Button
        variant="contained" size="small" disableElevation disabled={disabled}
        onClick={() => onReview(suggestion)}
        aria-label={`Review the KB Home Package for Job #${job.code}`}
        sx={{ justifySelf: { xs: 'stretch', lg: 'end' } }}
      >
        Review
      </Button>
    </Box>
  )
}

/**
 * The Draws of KB Home whose house already reached the stage they are paid at, and that no Package bills. Review opens
 * Create Package with them chosen. It is not shown when there is none.
 */
export default function KbReadyPanel({ suggestions, waiting, error, disabled, open, onToggle, focused, onFocus, onReview }) {
  const filter = useSuggestionFilter(suggestions)
  if (error) return <Alert severity="info">What is ready to bill at KB Home could not be checked ({error}).</Alert>
  if (suggestions.length === 0) return null

  return (
    <CatalogSection
      id="kb-ready"
      icon={<PaidRoundedIcon />}
      iconSx={{ bgcolor: 'success.main', color: 'success.contrastText' }}
      title="Ready to bill at KB Home"
      count={suggestions.length}
      countColor="success"
      hint="The house reached the stage KB Home pays the Draw at, and no Package bills it yet."
      open={open} onToggle={onToggle} focused={focused} onFocus={onFocus}
    >
      <SuggestionFilterBar filter={filter} label="Ready to bill at KB Home" />
      <NoSuggestionMatch filter={filter} />
      {filter.filtered.map((suggestion, index) => (
        <Box key={suggestion.job.id}>
          {index > 0 && <Divider />}
          <ReadyRow suggestion={suggestion} disabled={disabled} onReview={onReview} />
        </Box>
      ))}
      {waiting.draws > 0 && (
        <Box sx={{ px: 2, py: 1, borderTop: 1, borderColor: 'divider' }}>
          <Typography variant="caption" color="textSecondary">
            {waiting.draws} more {waiting.draws === 1 ? 'Draw' : 'Draws'} ({formatCurrency(waiting.amount)}) with an order{' '}
            {waiting.draws === 1 ? 'waits' : 'wait'} for the house to get there.
          </Typography>
        </Box>
      )}
    </CatalogSection>
  )
}
