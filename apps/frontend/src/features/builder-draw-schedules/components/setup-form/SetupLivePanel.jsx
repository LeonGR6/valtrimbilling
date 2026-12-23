import { Box, Stack, Typography } from '@mui/material'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import { useFormContext, useWatch } from 'react-hook-form'
import { setupFromFormValues } from '../../utils/setupForm.js'
import { diffSetups } from '../../utils/setupSummary.js'
import BillingSetupSummary from '../BillingSetupSummary.jsx'
import IssueList from './IssueList.jsx'

function Status({ issues, blockedByNoChange, attempted, onSelectIssue }) {
  const ready = issues.length === 0 && !blockedByNoChange
  const Icon = ready ? CheckCircleRoundedIcon : ErrorOutlineRoundedIcon
  const color = ready ? 'success.main' : issues.length > 0 ? 'error.main' : 'text.secondary'
  // After the person tried to save, what is wrong is the thing to look at.
  const alarmed = attempted && issues.length > 0

  return (
    <Box
      sx={{
        border: alarmed ? 2 : 1,
        borderColor: ready ? 'success.main' : alarmed ? 'error.main' : 'divider',
        borderRadius: 2,
        px: alarmed ? 'calc(14px - 1px)' : '14px',
        py: alarmed ? 'calc(10px - 1px)' : '10px',
      }}
    >
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <Icon fontSize="small" sx={{ color }} />
        <Typography sx={{ fontWeight: 800 }} aria-live="polite">
          {ready
            ? 'Ready to save'
            : issues.length > 0
              ? `${issues.length} ${issues.length === 1 ? 'thing' : 'things'} to fix`
              : 'Nothing has changed yet'}
        </Typography>
      </Stack>
      {issues.length > 0 && (
        <Box sx={{ mt: 0.75 }}>
          <IssueList items={issues} onSelect={onSelectIssue} />
          <Typography variant="caption" color="textSecondary" sx={{ display: 'block', mt: 0.75 }}>
            Select one to go to it.
          </Typography>
        </Box>
      )}
    </Box>
  )
}

function Changes({ rows, fromVersion }) {
  const changed = rows.filter(({ changed: isChanged }) => isChanged)

  return (
    <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 2, overflow: 'hidden' }}>
      <Box sx={{ px: 1.75, py: 1, bgcolor: 'action.hover' }}>
        <Typography sx={{ fontWeight: 800 }}>
          {changed.length === 0
            ? 'Compared with version ' + fromVersion
            : `${changed.length} ${changed.length === 1 ? 'change' : 'changes'} from version ${fromVersion}`}
        </Typography>
      </Box>
      {changed.length === 0 ? (
        <Typography variant="body2" color="textSecondary" sx={{ px: 1.75, py: 1.25 }}>
          Edit the form and what differs shows here, before you save.
        </Typography>
      ) : (
        changed.map((row) => (
          <Box
            key={`${row.group}-${row.label}`}
            sx={{ px: 1.75, py: 0.9, borderTop: 1, borderColor: 'divider', borderLeft: 4, borderLeftColor: 'warning.main' }}
          >
            <Typography variant="caption" color="textSecondary" component="div">{row.label}</Typography>
            <Typography variant="body2" color="textSecondary" sx={{ textDecoration: 'line-through', overflowWrap: 'anywhere' }}>
              {row.from}
            </Typography>
            <Typography variant="body2" sx={{ fontWeight: 800, overflowWrap: 'anywhere' }}>{row.to}</Typography>
          </Box>
        ))
      )}
    </Box>
  )
}

/**
 * Beside the form (under it on a phone): whether the setup can be saved and what is missing (each
 * line leads to its field),
 * for an edit what differs from the version being edited, and the setup as it stands.
 */
export default function SetupLivePanel({ current, issues, isDirty, attempted = false, onSelectIssue = () => {} }) {
  const { control } = useFormContext()
  const values = useWatch({ control })
  const setup = setupFromFormValues(values)
  const diff = current ? diffSetups(current, setup) : null

  return (
    <Stack spacing={2}>
      <Status
        issues={issues}
        blockedByNoChange={Boolean(current) && !isDirty}
        attempted={attempted}
        onSelectIssue={onSelectIssue}
      />
      {diff && <Changes rows={diff.rows} fromVersion={current.versionNumber} />}
      <BillingSetupSummary setup={setup} title="Summary" compact hideVersion />
    </Stack>
  )
}
