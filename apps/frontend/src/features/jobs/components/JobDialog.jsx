import { useMemo, useState } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { Controller, useForm, useWatch } from 'react-hook-form'
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import { useToast } from '../../../components/common/Toasts'
import GoogleGIcon from '../../../components/common/GoogleGIcon'
import { personTypeLabels } from '../../people/data/people.js'
import JobBillingSetupBlock from './JobBillingSetupBlock.jsx'
import BuilderSetupDialog from '../../builder-draw-schedules/components/setup-form/BuilderSetupDialog.jsx'
import { useBuilders } from '../../builders/context/useBuilders.js'
import { useBuilderDrawSchedules } from '../../builder-draw-schedules/context/useBuilderDrawSchedules.js'
import { canCreateWithSetup, resolveJobSetup } from '../utils/jobSetup.js'
import PersonPickerField from './PersonPickerField.jsx'
import { emptyJob } from '../data/jobs.js'
import { jobContactRoles } from '../data/jobContactRoles.js'
import { createJobSchema } from '../schemas/jobSchema.js'
import {
  formatJobCoordinates,
  jobCoordinatesGoogleMapsUrl,
  parseJobCoordinates,
} from '../utils/jobCoordinates.js'

export default function JobDialog({
  builderOptions,
  builderIdsByName,
  defaultBuilder,
  supervisors,
  contacts,
  companyContacts,
  job,
  jobs,
  onClose,
  onCreateContact,
  onCreateCompanyContact,
  onSave,
  onUpdateContact,
  onUpdateCompanyContact,
  submitting,
  // A new Job filled from its documents (see NewJobFromDocuments) or from Hyphen (NewJobsFromHyphen):
  // { values, notes, hints, title, subtitle, submitLabel } and
  // `renderDraft`, what to show above the form with the values typed so far and the setup.
  draft = null,
  renderDraft,
  // What the documents say that a setup does not have, offered in its editor: (setup) => suggestion.
  suggestSetup,
  error = null,
}) {
  const toast = useToast()

  const schema = useMemo(
    () => createJobSchema(jobs, job?.id),
    [job?.id, jobs],
  )
  const {
    control,
    register,
    setValue,
    handleSubmit,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(schema),
    defaultValues: job
      ? {
          code: job.code,
          builder: job.builder,
          community: job.community,
          coordinates: formatJobCoordinates(
            job.communityLatitude,
            job.communityLongitude,
          ),
          supervisorId: job.supervisorId ?? null,
          ...Object.fromEntries(jobContactRoles.map(
            ({ field }) => [field, job[field] ?? null],
          )),
        }
      : { ...emptyJob, builder: defaultBuilder ?? '', ...draft?.values },
    mode: 'onTouched',
    reValidateMode: 'onChange',
  })
  const values = useWatch({ control })
  const selectedBuilderName = values.builder
  const helperFor = (field, fallback) => {
    if (draft?.hints?.[field]) return draft.hints[field]
    const note = draft?.notes?.[field]
    if (!note || values[field] !== draft.values[field]) return fallback
    return note.source === 'documents' ? 'From the documents.' : note.text
  }
  const selectedBuilderId = builderIdsByName.get(selectedBuilderName)
  const coordinatesValue = useWatch({ control, name: 'coordinates' })
  const coordinates = parseJobCoordinates(coordinatesValue)
  const coordinatesUrl = coordinates
    ? jobCoordinatesGoogleMapsUrl(coordinates.latitude, coordinates.longitude)
    : ''
  // The billing setup the Job will use (a new Job takes the Builder's current one), and which
  // version of it the person confirmed.
  const {
    builderDrawSchedules,
    jobBillingSetupVersions,
    loading: setupsLoading,
    canManageBuilderBillingSetups,
    refreshBuilderBillingSetups,
    saveBuilderBillingSetup,
  } = useBuilderDrawSchedules()
  const { builders } = useBuilders()
  const [confirmedSetupVersionId, setConfirmedSetupVersionId] = useState(null)
  const resolvedSetup = resolveJobSetup({
    job,
    builderId: selectedBuilderId ?? job?.builderId,
    builderSetups: builderDrawSchedules,
    jobSetups: jobBillingSetupVersions,
  })
  // The Builder's setup is edited in a window over this form; saving it makes the version this form
  // shows, which then has to be confirmed.
  const [setupEditor, setSetupEditor] = useState(null)
  const setupBuilderId = selectedBuilderId ?? job?.builderId ?? null
  const openSetupEditor = canManageBuilderBillingSetups && setupBuilderId != null
    ? () => {
        const schedule = builderDrawSchedules.find((setup) => String(setup.builderId) === String(setupBuilderId)) ?? null
        setSetupEditor({
          schedule,
          builderId: setupBuilderId,
          suggestion: suggestSetup?.(schedule) ?? null,
          saving: false,
          error: null,
        })
      }
    : undefined
  const saveSetup = async (form) => {
    setSetupEditor((current) => ({ ...current, saving: true, error: null }))
    try {
      await saveBuilderBillingSetup(form)
      toast('Builder setup saved.')
      setSetupEditor(null)
    } catch (failure) {
      setSetupEditor((current) => ({ ...current, saving: false, error: { message: failure.message } }))
    }
  }
  const canSubmit = Boolean(job) || canCreateWithSetup(resolvedSetup.setup, confirmedSetupVersionId)
  // Per role: the active contacts that fit it, plus the one the Job already
  // has so an inactive assignment still shows while editing. The Superintendent
  // comes from the selected Builder; the rest are Company Contacts of that type.
  const availableContacts = useMemo(
    () => Object.fromEntries(jobContactRoles.map((role) => [
      role.field,
      role.source === 'builder'
        ? contacts.filter(
            (contact) =>
              contact.type === role.type
              && (
                contact.id === job?.[role.field]
                || (
                  contact.isActive
                  && (!selectedBuilderId || contact.builderId === selectedBuilderId)
                )
              ),
          )
        // Any active Company Contact can fill the role, so one person can hold
        // several; the ones who already have the type come first.
        : companyContacts
            .filter((contact) => contact.id === job?.[role.field] || contact.isActive)
            .sort((left, right) => (
              Number(right.types.includes(role.type)) - Number(left.types.includes(role.type))
              || left.name.localeCompare(right.name)
            )),
    ])),
    [companyContacts, contacts, job, selectedBuilderId],
  )

  return (
    <>
      <Dialog
        open
        onClose={submitting ? undefined : onClose}
        fullWidth
        maxWidth="md"
        component="form"
        onSubmit={handleSubmit(onSave)}
        noValidate
      >
        <DialogTitle sx={{ pb: 1 }}>
          <Typography variant="h6" component="div" sx={{ fontWeight: 700 }}>
            {job ? 'Edit job' : draft ? draft.title ?? 'New job from documents' : 'Create new job'}
          </Typography>
          <Typography variant="body2" color="textSecondary" sx={{ mt: 0.5 }}>
            {draft
              ? draft.subtitle ?? 'Filled with what the documents say. Complete what is missing and check the rest.'
              : 'Add the identifying and assigned team information for this job.'}
          </Typography>
        </DialogTitle>

        <DialogContent sx={{ pt: '16px !important' }}>
          <Stack spacing={3}>
            {error && <Alert severity="error">{error}</Alert>}
            {renderDraft?.({ values, builderId: selectedBuilderId ?? null, setup: resolvedSetup.setup, onEditSetup: openSetupEditor })}
            <Box>
              <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 1.5 }}>
                Job information
              </Typography>
              <Stack spacing={2}>
                <TextField
                  label="Job#"
                  {...register('code')}
                  error={Boolean(errors.code)}
                  helperText={errors.code?.message ?? 'Example: JOB-1005'}
                  fullWidth
                  slotProps={{ htmlInput: { maxLength: 30 } }}
                />
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                  {job || draft ? (
                    <FormControl fullWidth error={Boolean(errors.builder)}>
                      <InputLabel id="job-builder-label">Builder / Client</InputLabel>
                      <Controller
                        name="builder"
                        control={control}
                        render={({ field }) => (
                          <Select
                            {...field}
                            onChange={(event) => {
                              field.onChange(event)
                              // A superintendent works for one Builder only.
                              if (draft) setValue('superintendentId', null)
                            }}
                            labelId="job-builder-label"
                            label="Builder / Client"
                          >
                            {builderOptions.map((builder) => (
                              <MenuItem key={builder} value={builder}>
                                {builder}
                              </MenuItem>
                            ))}
                          </Select>
                        )}
                      />
                      <Typography
                        variant="caption"
                        color={errors.builder ? 'error' : 'textSecondary'}
                        sx={{ mt: 0.5, ml: 1.75, minHeight: 18 }}
                      >
                        {errors.builder?.message ?? helperFor('builder', 'Select a builder from the catalog.')}
                      </Typography>
                    </FormControl>
                  ) : (
                    <TextField
                      label="Builder / Client"
                      {...register('builder')}
                      error={Boolean(errors.builder)}
                      helperText={errors.builder?.message ?? 'Selected from the current builder.'}
                      fullWidth
                      slotProps={{ htmlInput: { readOnly: true } }}
                    />
                  )}

                  <TextField
                    label="Community"
                    {...register('community')}
                    error={Boolean(errors.community)}
                    helperText={errors.community?.message ?? helperFor('community', 'Example: Andara')}
                    fullWidth
                    slotProps={{ htmlInput: { maxLength: 100 } }}
                  />
                </Stack>
                <Stack
                  direction={{ xs: 'column', sm: 'row' }}
                  spacing={2}
                  sx={{ alignItems: { sm: 'flex-start' } }}
                >
                  <TextField
                    label="Community coordinates"
                    {...register('coordinates')}
                    error={Boolean(errors.coordinates)}
                    helperText={
                      errors.coordinates?.message
                      ?? 'Optional. Latitude and longitude, for example: 33.977882, -117.345208'
                    }
                    fullWidth
                  />
                  <Button
                    component="a"
                    href={coordinatesUrl || undefined}
                    target={coordinatesUrl ? '_blank' : undefined}
                    rel={coordinatesUrl ? 'noreferrer' : undefined}
                    variant="outlined"
                    startIcon={<GoogleGIcon />}
                    disabled={!coordinatesUrl}
                    aria-label="Open in Google Maps"
                    sx={{
                      minHeight: 56,
                      flexShrink: 0,
                      whiteSpace: 'nowrap',
                      '&.Mui-disabled .MuiButton-startIcon': { filter: 'grayscale(1)', opacity: 0.5 },
                    }}
                  >
                    Maps
                  </Button>
                </Stack>
              </Stack>
            </Box>

            <Box>
              <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 1.5 }}>
                Job team
              </Typography>
              <Box
                sx={{
                  display: 'grid',
                  gap: 2,
                  gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' },
                  alignItems: 'start',
                }}
              >
                <PersonPickerField
                  name="supervisorId"
                  label="Supervisor"
                  control={control}
                  error={errors.supervisorId}
                  people={supervisors}
                  onCreate={onCreateCompanyContact
                    ? (draft) => onCreateCompanyContact(draft, 'SUPERVISOR')
                    : undefined}
                  onUpdate={onUpdateCompanyContact}
                  createTitle="Add new supervisor"
                  editTitle="Edit supervisor"
                  extraFields={['phone', 'territory']}
                />
                {jobContactRoles.map((role) => (
                  <PersonPickerField
                    key={role.field}
                    name={role.field}
                    label={role.label}
                    helperText={helperFor(role.field, role.helperText)}
                    control={control}
                    error={errors[role.field]}
                    optional={role.optional}
                    people={availableContacts[role.field]}
                    optionCaption={role.source === 'company'
                      ? (person) => person.types.map((type) => personTypeLabels[type]).join(' · ')
                      : undefined}
                    selectedNote={role.source === 'company'
                      ? (person) => (person.types.includes(role.type)
                        ? null
                        : `${person.name} will also be set as ${role.label} in Company Contacts.`)
                      : undefined}
                    onCreate={role.source === 'builder'
                      ? (onCreateContact
                        ? (draft) => onCreateContact(draft, selectedBuilderName, role.type)
                        : undefined)
                      : (onCreateCompanyContact
                        ? (draft) => onCreateCompanyContact(draft, role.type)
                        : undefined)}
                    onUpdate={role.source === 'builder' ? onUpdateContact : onUpdateCompanyContact}
                    createTitle={role.addTitle}
                    editTitle={role.editTitle}
                    extraFields={['phone']}
                  />
                ))}
              </Box>
            </Box>

            <Box>
              <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 1.5 }}>
                Billing setup
              </Typography>
              {draft && !selectedBuilderName ? (
                <Alert severity="info">Select the Builder to see its billing setup.</Alert>
              ) : (
                <JobBillingSetupBlock
                  resolved={resolvedSetup}
                  builderName={selectedBuilderName}
                  creating={!job}
                  confirmedVersionId={confirmedSetupVersionId}
                  onConfirm={setConfirmedSetupVersionId}
                  loading={setupsLoading}
                  onEditSetup={openSetupEditor}
                  onReload={() => refreshBuilderBillingSetups().catch(() => {})}
                />
              )}
            </Box>

            <Alert severity="info">
              {draft
                ? 'Nothing is saved yet. After creating the Job you review its Plans, Options and prices before they are applied.'
                : 'After creating the Job, open it to configure its Plans and Options sequence sheet.'}
            </Alert>
          </Stack>
        </DialogContent>

        <DialogActions sx={{ px: 3, pb: 2.5, pt: 1.5 }}>
          <Button color="inherit" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={submitting || !canSubmit} disableElevation>
            {job ? 'Save changes' : draft ? draft.submitLabel ?? 'Create job and review prices' : 'Create job'}
          </Button>
        </DialogActions>
      </Dialog>
      {/* Beside the Job form, not inside it: its submit must not reach the Job's. */}
      {setupEditor && (
        <BuilderSetupDialog
          schedule={setupEditor.schedule}
          schedules={builderDrawSchedules}
          builders={builders}
          initialBuilderId={setupEditor.builderId}
          suggestion={setupEditor.suggestion}
          onClose={() => setSetupEditor(null)}
          onSave={saveSetup}
          submitting={setupEditor.saving}
          error={setupEditor.error}
        />
      )}
    </>
  )
}
