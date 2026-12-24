import { useEffect, useMemo, useState } from 'react'
import { Alert, Box, Button, Chip, Collapse, Divider, Paper, Stack, Typography } from '@mui/material'
import ExpandLessRoundedIcon from '@mui/icons-material/ExpandLessRounded'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'
import {
  getProposalNearbyVisits, isWithinNearbyRange, nearbyGroupSummary, nearbyIdsToMeasure, nearbySections,
  nearbyVisitDistance,
} from '../utils/proposalNearbyVisits.js'
import { requestWorkflowStages } from '../utils/requestInbox.js'
import { formatTime, formatWeekdayDate as formatVisitDate } from '../utils/dates.js'
import { proposalSuggestionSearchBusinessDays } from '../utils/proposalDraft.js'
import { useCustomerServicePrototype } from '../context/customerServicePrototypeContext.js'
import ProposalNearbySlots from './ProposalNearbySlots.jsx'

const bandColors = { GREEN: 'proximity.near', YELLOW: 'proximity.medium', ORANGE: 'proximity.far', RED: 'proximity.veryFar' }
// One shared empty map keeps memoized suggestions stable while driving miles load.
const noDriving = {}

function candidateDetail(candidate) {
  if (candidate.kind === 'VISIT') {
    return [
      candidate.pickedByCustomer ? 'Awaiting · Picked by its customer'
        : candidate.awaitingCustomer ? `Awaiting customer · Option ${candidate.optionNumber} held` : '',
      formatVisitDate(candidate.date),
      `${formatTime(candidate.start)}–${formatTime(candidate.end)}`,
      candidate.technicianNames.join(', '),
    ].filter(Boolean).join(' · ')
  }
  return [
    requestWorkflowStages[candidate.stage]?.label ?? candidate.stage,
    'No appointment',
    candidate.dueOn ? `Due ${formatVisitDate(candidate.dueOn)}` : '',
  ].filter(Boolean).join(' · ')
}

// One line that answers "is anything close?" without opening the list.
function nearbySummary({ candidates, near, limit }) {
  if (candidates.length === 0) return 'No scheduled visits or open requests to compare in this period.'
  if (near.length) {
    return `${near.length} ${limit === null ? 'to compare' : `within ${limit} mi`} · nearest ${near[0].requestNumber}`
  }
  const nearest = candidates.find((candidate) => candidate.miles !== null)
  if (!nearest) return 'None of the visits or open requests have coordinates.'
  return `None within ${limit} mi. The nearest, ${nearest.requestNumber}, is ≈ ${nearest.miles.toFixed(1)} mi away in a straight line.`
}

const candidateKey = (candidate) => `${candidate.kind}-${candidate.requestId}-${candidate.optionNumber ?? ''}`

function DistanceChip({ candidate, drivingById, distanceBands }) {
  const distance = nearbyVisitDistance(candidate, drivingById[candidate.requestId], distanceBands)
  const color = bandColors[distance.band]
  return (
    <Chip size="small" variant="outlined" label={distance.text}
      sx={color ? { color, borderColor: color, fontWeight: 700 } : undefined} />
  )
}

function NearbyRow({ candidate, drivingById, distanceBands, showCommunity = true }) {
  return (
    <Paper variant="outlined"
      sx={{ p: 1.25, display: 'flex', gap: 1, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
      <Box sx={{ minWidth: 0, flex: '1 1 200px' }}>
        <Typography variant="body2" sx={{ fontWeight: 700 }}>
          {[candidate.requestNumber, showCommunity ? candidate.community : ''].filter(Boolean).join(' · ')}
        </Typography>
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>{candidateDetail(candidate)}</Typography>
      </Box>
      <DistanceChip candidate={candidate} drivingById={drivingById} distanceBands={distanceBands} />
    </Paper>
  )
}

// A community with several visits or requests is one row that opens to them; its chip is
// the nearest one's distance.
function NearbyGroup({ group, drivingById, distanceBands }) {
  const [open, setOpen] = useState(false)
  const [nearest] = group.candidates
  if (group.candidates.length === 1) {
    return <NearbyRow candidate={nearest} drivingById={drivingById} distanceBands={distanceBands} />
  }
  return (
    <Paper variant="outlined" sx={{ p: 1.25 }}>
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <Box sx={{ minWidth: 0, flex: '1 1 200px' }}>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>{group.title}</Typography>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>{nearbyGroupSummary(group.candidates)}</Typography>
        </Box>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <DistanceChip candidate={nearest} drivingById={drivingById} distanceBands={distanceBands} />
          <Button size="small" variant="text" onClick={() => setOpen((current) => !current)} aria-expanded={open}
            endIcon={open ? <ExpandLessRoundedIcon /> : <ExpandMoreRoundedIcon />}>
            {open ? 'Hide' : `Show ${group.candidates.length}`}
          </Button>
        </Stack>
      </Box>
      <Collapse in={open} unmountOnExit>
        <Stack spacing={1} sx={{ mt: 1.25 }}>
          {group.candidates.map((candidate) => (
            <NearbyRow key={candidateKey(candidate)} candidate={candidate} drivingById={drivingById}
              distanceBands={distanceBands} showCommunity={false} />
          ))}
        </Stack>
      </Collapse>
    </Paper>
  )
}

// One distance band, folded or open with one click. A long section scrolls inside its own
// box so it never stretches the page.
function NearbySection({ section, drivingById, distanceBands }) {
  const [open, setOpen] = useState(section.defaultOpen)
  return (
    <Box>
      <Button size="small" variant="text" onClick={() => setOpen((current) => !current)} aria-expanded={open}
        startIcon={open ? <ExpandLessRoundedIcon /> : <ExpandMoreRoundedIcon />}
        sx={{ textTransform: 'none', color: 'text.primary', px: 0.5 }}>
        <Typography component="span" variant="body2" sx={{ fontWeight: 800, color: bandColors[section.band] }}>
          {section.label}
        </Typography>
        <Typography component="span" variant="body2" sx={{ color: 'text.secondary', ml: 0.75 }}>
          {`· ${[section.range, section.count].filter(Boolean).join(' · ')}`}
        </Typography>
      </Button>
      <Collapse in={open} unmountOnExit>
        <Stack spacing={1} sx={{ mt: 0.5, maxHeight: 420, overflowY: 'auto' }}>
          {section.groups.map((group) => (
            <NearbyGroup key={group.key} group={group} drivingById={drivingById} distanceBands={distanceBands} />
          ))}
        </Stack>
      </Collapse>
    </Box>
  )
}

// Driving miles for the nearby candidates, asked once per request and candidate list
// when the planner opens (decision 8). The server reuses saved distances, so opening
// the same planner again does not call Google again. retry asks once more after a failure.
function useNearbyDriving(requestId, ids) {
  const { estimateNearby } = useCustomerServicePrototype()
  const [attempt, setAttempt] = useState(0)
  const key = `${requestId}:${ids.join(',')}:${attempt}`
  const [result, setResult] = useState({ key: null, byId: {}, error: '' })
  useEffect(() => {
    const [planned, list] = key.split(':')
    if (!list || !estimateNearby) return undefined
    let active = true
    estimateNearby({ requestId: Number(planned), candidateIds: list.split(',').map(Number) })
      .then((candidates) => {
        if (active) setResult({ key, byId: Object.fromEntries(candidates.map((entry) => [String(entry.requestId), entry])), error: '' })
      })
      .catch((error) => {
        if (active) setResult({ key, byId: {}, error: error.message })
      })
    return () => { active = false }
  }, [key, estimateNearby])
  const current = result.key === key
  return {
    loading: ids.length > 0 && !current,
    byId: current ? result.byId : noDriving,
    error: current ? result.error : '',
    retry: () => setAttempt((count) => count + 1),
  }
}

// The suggestions come first; the nearby list they are based on stays folded below
// (review of 13 Nov 2026). Colors come from driving miles (Google Route Matrix, no
// traffic); "≈" marks straight-line miles while they are being checked or when Google fails.
export default function ProposalNearbyVisits({
  request, requests, technicians, distanceBands, formDate, formFits, onUseSlot, onRecommendedChange, onSecondChange,
  showSecondDay = true,
}) {
  const [open, setOpen] = useState(false)
  const { hasCoordinates, through, candidates } = useMemo(
    () => getProposalNearbyVisits({ request, requests, technicians }), [request, requests, technicians],
  )
  const driving = useNearbyDriving(request.id, hasCoordinates && distanceBands ? nearbyIdsToMeasure(candidates, distanceBands) : [])
  const limit = distanceBands?.distanceOrangeMaxMiles ?? null
  const near = candidates.filter((candidate) => isWithinNearbyRange(candidate, distanceBands))
  const sections = nearbySections(candidates, driving.byId, distanceBands)
  const unmeasured = near.some((candidate) => ['FAILED', 'NO_ROUTE'].includes(driving.byId[candidate.requestId]?.status))
  // Asking again helps when Google failed, not when it answered that there is no route.
  const canRetry = Boolean(driving.error) || near.some((candidate) => driving.byId[candidate.requestId]?.status === 'FAILED')

  return (
    <Stack spacing={1.5}>
      <ProposalNearbySlots request={request} requests={requests} technicians={technicians} candidates={candidates}
        hasCoordinates={hasCoordinates} distanceBands={distanceBands} drivingById={driving.byId}
        drivingLoading={driving.loading} formDate={formDate} formFits={formFits}
        onUseSlot={onUseSlot} onRecommendedChange={onRecommendedChange} onSecondChange={onSecondChange}
        showSecondDay={showSecondDay} />
      <Divider />
      <Stack spacing={1}>
        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <Box sx={{ minWidth: 0, flex: '1 1 240px' }}>
            <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>Nearby visits</Typography>
            {hasCoordinates && (
              <Typography variant="caption" sx={{ color: 'text.secondary' }}>{nearbySummary({ candidates, near, limit })}</Typography>
            )}
          </Box>
          {hasCoordinates && candidates.length > 0 && (
            <Button size="small" variant="text" onClick={() => setOpen((current) => !current)} aria-expanded={open}
              endIcon={open ? <ExpandLessRoundedIcon /> : <ExpandMoreRoundedIcon />}>
              {open ? 'Hide list' : 'Show list'}
            </Button>
          )}
        </Stack>
        {!hasCoordinates && (
          <Alert severity="info" variant="outlined">
            No coordinates: this request cannot be compared with other visits. Add the property coordinates in Requests.
          </Alert>
        )}
        {(driving.error || unmeasured) && (
          <Alert severity="warning" variant="outlined"
            action={canRetry ? <Button color="inherit" size="small" onClick={driving.retry}>Retry</Button> : null}>
            {driving.error
              ? `Driving miles could not be checked: ${driving.error} Nearby visits cannot be used for suggestions; straight-line miles are shown.`
              : 'Google Maps could not measure some driving miles; those show straight-line miles.'}
          </Alert>
        )}
        <Collapse in={open} unmountOnExit>
          <Stack spacing={1}>
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              {through.byDueDate
                ? `Scheduled visits and days held for proposals through the due date (${formatVisitDate(through.date)})`
                : `Overdue: scheduled visits and held days through ${formatVisitDate(through.date)} (${proposalSuggestionSearchBusinessDays} business days)`}
              {' '}and open requests by driving distance, nearest first, one row per community. Colors use Google Maps
              {' '}driving miles, with minutes without traffic; ≈ marks straight-line miles.
            </Typography>
            {driving.loading && <Typography variant="caption" sx={{ color: 'text.secondary' }}>Checking driving miles with Google Maps…</Typography>}
            {sections.map((section) => (
              <NearbySection key={section.band} section={section} drivingById={driving.byId} distanceBands={distanceBands} />
            ))}
          </Stack>
        </Collapse>
      </Stack>
    </Stack>
  )
}
