import { Alert, Box, CircularProgress, LinearProgress, Stack, Typography } from '@mui/material'
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded'
import RadioButtonUncheckedRoundedIcon from '@mui/icons-material/RadioButtonUncheckedRounded'
import TaskAltRoundedIcon from '@mui/icons-material/TaskAltRounded'

/**
 * What generating the Package is doing and how it ended, right above the buttons of the dialog: it stays in view
 * whatever part of the documents is on screen. `steps` are the lines of the run in progress (`[{ key, label }]`), or
 * null when nothing is being generated. On a phone only the ones being worked on are listed.
 */
export default function GeneratePackageStatus({
  steps = null,
  completed = [],
  active = [],
  error = null,
  onCloseError,
  result = null,
  onCloseResult,
}) {
  if (!steps && !error && !result) return null

  return (
    <Box
      sx={{
        flexShrink: 0,
        px: { xs: 2, md: 3 },
        py: 1.5,
        borderTop: 1,
        borderColor: 'divider',
        maxHeight: '40vh',
        overflowY: 'auto',
      }}
    >
      {steps && (
        <Box role="status" aria-live="polite">
          <LinearProgress
            variant="determinate"
            aria-label="Generating the Package"
            value={(completed.length / steps.length) * 100}
            sx={{ borderRadius: 1, mb: 1.25 }}
          />
          <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', columnGap: 3, rowGap: 0.75 }}>
            {steps.map(({ key, label }) => {
              const finished = completed.includes(key)
              const working = active.includes(key)
              return (
                <Stack
                  key={key}
                  direction="row"
                  spacing={1}
                  sx={{ alignItems: 'center', display: { xs: working ? 'flex' : 'none', sm: 'flex' } }}
                >
                  {finished
                    ? <CheckCircleRoundedIcon fontSize="small" color="success" />
                    : working
                      ? <CircularProgress size={18} />
                      : <RadioButtonUncheckedRoundedIcon fontSize="small" color="disabled" />}
                  <Typography
                    variant="body2"
                    color={finished || working ? 'textPrimary' : 'textSecondary'}
                    sx={{ fontWeight: working ? 750 : 400 }}
                  >
                    {label}
                  </Typography>
                </Stack>
              )
            })}
          </Stack>
        </Box>
      )}
      {error && <Alert severity="error" onClose={onCloseError}>{error}</Alert>}
      {result && (
        <Alert severity="success" icon={<TaskAltRoundedIcon />} onClose={onCloseResult} sx={{ overflowWrap: 'anywhere' }}>
          {result}
        </Alert>
      )}
    </Box>
  )
}
