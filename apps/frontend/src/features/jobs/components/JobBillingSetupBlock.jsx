import { Alert, Box, Button, Checkbox, CircularProgress, FormControlLabel, Stack, Typography } from '@mui/material'
import EditOutlinedIcon from '@mui/icons-material/EditOutlined'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'
import BillingSetupSummary from '../../builder-draw-schedules/components/BillingSetupSummary.jsx'

/**
 * The billing setup a Job uses, in the Job form. A new Job shows the Builder's current setup and
 * asks for a confirmation of that version before it can be created. `onEditSetup` (only for who may
 * change setups) opens the Builder's setup over the form, so what was typed here is kept, or creates
 * it when there is none. "Reload" reads it again. An existing Job shows the version it keeps.
 */
export default function JobBillingSetupBlock({
  resolved,
  builderName,
  creating,
  confirmedVersionId,
  onConfirm,
  loading,
  onEditSetup,
  onReload,
}) {
  const { setup, source, newerBuilderSetup } = resolved

  return (
    <Stack spacing={1.25}>
      {source === 'none' && (
        <Alert
          severity={creating ? 'error' : 'warning'}
          action={(
            <Stack direction="row" spacing={0.5}>
              {creating && onEditSetup && (
                <Button color="inherit" size="small" onClick={onEditSetup} disabled={loading} sx={{ whiteSpace: 'nowrap' }}>
                  Create setup
                </Button>
              )}
              {onReload && (
                <Button color="inherit" size="small" onClick={onReload} disabled={loading}>Reload</Button>
              )}
            </Stack>
          )}
        >
          {creating
            ? `${builderName || 'This Builder'} has no active billing setup, so a Job cannot be created yet.${onEditSetup ? '' : ' Ask Accounting to create it in Builder Setups, then reload.'}`
            : 'The billing setup of this Job could not be loaded.'}
        </Alert>
      )}

      {setup && (
        <BillingSetupSummary
          setup={setup}
          title={source === 'builder' ? `${builderName || 'Builder'} billing setup` : 'Billing setup of this Job'}
        >
          {loading && <CircularProgress size={16} />}
          {onReload && (
            <Button
              size="small"
              color="inherit"
              startIcon={<RefreshRoundedIcon />}
              onClick={onReload}
              disabled={loading}
              sx={{ textTransform: 'none' }}
            >
              Reload
            </Button>
          )}
          {onEditSetup && (
            <Button
              size="small"
              startIcon={<EditOutlinedIcon />}
              onClick={onEditSetup}
              disabled={loading}
              sx={{ textTransform: 'none' }}
            >
              Edit builder setup
            </Button>
          )}
        </BillingSetupSummary>
      )}

      {creating && setup && (
        <Box>
          <FormControlLabel
            control={(
              <Checkbox
                checked={String(confirmedVersionId) === String(setup.id)}
                onChange={(event) => onConfirm(event.target.checked ? setup.id : null)}
              />
            )}
            label={`I reviewed this setup (version ${setup.versionNumber}). The Job will bill with it.`}
          />
          <Typography variant="caption" color="text.secondary" component="div" sx={{ ml: 4 }}>
            {onEditSetup ? 'Something is wrong? Edit it here before creating the Job. ' : 'Something is wrong? Ask for a change in Builder Setups and press Reload. '}
            Jobs the Builder already has keep the version they were created with.
          </Typography>
        </Box>
      )}

      {!creating && source === 'builder' && (
        <Alert severity="warning">
          Changing the Builder gives this Job that Builder&apos;s current setup (version {setup?.versionNumber}),
          not the one it has now.
        </Alert>
      )}

      {!creating && newerBuilderSetup && (
        <Alert severity="info">
          The Builder&apos;s current setup is version {newerBuilderSetup.versionNumber}. This Job keeps
          version {setup.versionNumber}, the one it was created with.
        </Alert>
      )}
    </Stack>
  )
}
