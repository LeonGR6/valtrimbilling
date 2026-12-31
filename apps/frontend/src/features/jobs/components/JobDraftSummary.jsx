import { Alert, Box, Button, Chip, Stack, Tooltip, Typography } from '@mui/material'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import PriceListDownloadButton from '../../plan-pricing/components/PriceListDownloadButton.jsx'
import { billingTermEntries } from '../../plan-pricing/utils/priceListImport.js'
import { missingJobFields, setupDifferences, similarJobs, statedBillingTerms } from '../utils/jobFromDocuments.js'

const MAX_PLAN_CODES = 16

/**
 * What the documents gave a new Job and what it still needs, above its form. The missing list
 * follows the form: a field leaves it as soon as it is filled.
 */
export default function JobDraftSummary({ item, draft, values, builderId, setup, jobs, onUseJob, onEditSetup, busy }) {
  const missing = missingJobFields(values, draft.hints)
  const differences = setupDifferences(item, setup)
  const { stated, unstated } = statedBillingTerms(billingTermEntries(item.billingTerms))
  const existing = similarJobs(values.community, jobs, builderId)
  const { planCodes, text, flagged, questions } = draft.summary
  const review = [
    flagged > 0 && `${flagged} ${flagged === 1 ? 'row needs' : 'rows need'} a look`,
    questions > 0 && `${questions} ${questions === 1 ? 'question' : 'questions'} from the reader`,
  ].filter(Boolean)

  return (
    <Stack spacing={1.5}>
      {existing.map((job) => (
        <Alert
          key={job.id}
          severity="warning"
          action={(
            <Button color="inherit" size="small" disabled={busy} onClick={() => onUseJob(job)} sx={{ whiteSpace: 'nowrap' }}>
              Use this Job
            </Button>
          )}
        >
          Job {job.code} · {job.community} ({job.builder}) already exists. Use it to add these prices there instead of creating another Job.
        </Alert>
      ))}
      {draft.builderWarning && values.builder === draft.values.builder && (
        <Alert severity="warning">{draft.builderWarning}</Alert>
      )}

      {missing.length > 0 ? (
        <Alert severity="warning">
          <Typography variant="subtitle2">Missing to create the Job</Typography>
          <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
            {missing.map((field) => (
              <li key={field.field}>
                <Typography variant="body2"><strong>{field.label}</strong> · {field.why}</Typography>
              </li>
            ))}
          </Box>
        </Alert>
      ) : (
        <Alert severity="success">Nothing is missing. Confirm the billing setup below to create the Job.</Alert>
      )}

      <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 2, px: 2, py: 1.5 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 1 }}>
          <CheckCircleRoundedIcon fontSize="small" color="success" />
          <Typography variant="subtitle2" sx={{ flex: 1 }}>Found in {item.files.length === 1 ? 'the document' : `${item.files.length} documents`}</Typography>
          <PriceListDownloadButton item={item} disabled={busy} />
        </Stack>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>{text}</Typography>
        <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap', mt: 0.75 }}>
          {planCodes.slice(0, MAX_PLAN_CODES).map((code, index) => (
            <Chip key={`${code}-${index}`} size="small" variant="outlined" label={code} />
          ))}
          {planCodes.length > MAX_PLAN_CODES && <Chip size="small" label={`+${planCodes.length - MAX_PLAN_CODES}`} />}
        </Stack>
        {draft.details.length > 0 && (
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' },
              columnGap: 2,
              rowGap: 0.5,
              mt: 1.25,
            }}
          >
            {draft.details.map((detail) => (
              <Tooltip key={detail.key} title={detail.source} placement="top-start">
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                  <Box component="span" sx={{ color: 'text.secondary' }}>{detail.label}: </Box>
                  {detail.value}
                  {detail.printed === false && (
                    <Box component="span" sx={{ color: 'warning.main' }}> (not found in the files, check it)</Box>
                  )}
                </Typography>
              </Tooltip>
            ))}
          </Box>
        )}
        <Typography variant="subtitle2" sx={{ mt: 1.25 }}>Billing terms</Typography>
        {stated.map((term) => (
          <Typography key={term.key} variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            <Box component="span" sx={{ color: 'text.secondary' }}>{term.label}: </Box>{term.value}
          </Typography>
        ))}
        {unstated.length > 0 && (
          <Typography variant="body2" color="textSecondary">
            Not in the documents: {unstated.join(', ')}. The Builder’s billing setup decides {unstated.length === 1 ? 'it' : 'them'}.
          </Typography>
        )}
        {review.length > 0 && (
          <Typography variant="caption" color="textSecondary" sx={{ display: 'block', mt: 1 }}>
            {review.join(' · ')}. You see them in the price review.
          </Typography>
        )}
      </Box>

      {differences.length > 0 && (
        <Alert
          severity="warning"
          action={onEditSetup && (
            <Button color="inherit" size="small" disabled={busy} onClick={onEditSetup} sx={{ whiteSpace: 'nowrap' }}>
              Edit setup
            </Button>
          )}
        >
          <Typography variant="subtitle2">The documents and the billing setup do not agree</Typography>
          {differences.map((difference) => (
            <Typography key={difference} variant="body2">{difference}</Typography>
          ))}
        </Alert>
      )}
    </Stack>
  )
}
