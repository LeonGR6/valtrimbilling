import {
  Alert,
  Box,
  Button,
  Checkbox,
  FormControlLabel,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import { FormPhoneInput } from '../../../components/common/InternationalPhoneInput.jsx'
import GoogleGIcon from '../../../components/common/GoogleGIcon'
import { priorityOptions } from '../data/customerService.js'
import { customerServiceJobCoordinatesValue } from '../data/customerServiceJobCatalog.js'
import { coordinatesHelperText, reportedAtHelperText } from '../utils/requestFormProperty.js'
import PossibleDuplicateAlert from './PossibleDuplicateAlert.jsx'
import {
  ControlledTextField,
  ControlledUsDateField,
  SearchSelectField,
  SectionHeading,
  SelectField,
} from './RequestFormFields.jsx'

// The Request, Property and Customer sections of the request window (M9 block 4, 8 Dec 2026).
// Moved as they were; the window keeps the form and passes what each section shows.

export function RequestDetailsSection({
  control, formMode, request, recoveryRequest, isEditMode, coordinator, visibleErrors,
  canSavePartialImport, reportedAtValue, reportedAtSource, dueOnPreview, isFormDataReadOnly,
  onReportedAtChange,
}) {
  return (
    <Box>
      <SectionHeading
        title="Request"
        description={formMode.requestSectionDescription}
      />
      <Box
        sx={{
          mt: 2,
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' },
          gap: 2,
        }}
      >
        <TextField
          label="Request number"
          value={isEditMode ? request.requestNumber : recoveryRequest?.requestNumber ?? 'Assigned when created'}
          helperText={isEditMode
            ? 'The request number cannot be changed.'
            : 'The server assigns the folio when this request is saved.'}
          fullWidth
          slotProps={{ htmlInput: { readOnly: true } }}
        />
        <ControlledUsDateField
          control={control}
          name="reportedAt"
          label="Reported on"
          error={visibleErrors.reportedAt}
          helperText={visibleErrors.reportedAt?.message ?? reportedAtHelperText({
            partialImport: canSavePartialImport, reportedAt: reportedAtValue, source: reportedAtSource, dueOn: dueOnPreview,
          })}
          fullWidth
          required={!canSavePartialImport}
          readOnly={isFormDataReadOnly}
          onValueChange={onReportedAtChange}
        />
        <TextField
          label="Coordinator"
          value={coordinator.value}
          helperText={coordinator.helperText}
          fullWidth
          slotProps={{ htmlInput: { readOnly: true } }}
        />
        <SelectField
          control={control}
          name="priority"
          label="Priority"
          options={priorityOptions}
          error={visibleErrors.priority}
          readOnly={formMode.locks.priority}
        />
      </Box>
    </Box>
  )
}

export function PropertySection({
  control, setValue, clearErrors, visibleErrors, isFormDataReadOnly, canSaveIncomplete,
  canSavePartialImport, catalogLoading, catalogError, onRetryCatalog, builderOptions,
  selectedBuilderOption, jobOptions, selectedJob, offers, onRememberBuilder, onRememberCommunity,
  coordinates, duplicateDraft, unknownBuilder,
}) {
  const { builderOffer, builderOfferId, rememberBuilder, communityOffer, communityOfferId, rememberCommunity } = offers
  return (
    <Box>
      <SectionHeading
        title="Property"
        description={!isFormDataReadOnly && canSaveIncomplete
          ? 'Builder and Project / Job come from the catalog. The selected Job supplies its Community coordinates.'
          : 'Project / Job and coordinates identify the service location.'}
      />
      {catalogLoading && (
        <Alert severity="info" variant="outlined" sx={{ mt: 2 }}>
          Loading registered Builders and Jobs…
        </Alert>
      )}
      {catalogError && (
        <Alert
          severity="error"
          variant="outlined"
          sx={{ mt: 2 }}
          action={(
            <Button
              color="inherit"
              size="small"
              onClick={onRetryCatalog}
            >
              Retry
            </Button>
          )}
        >
          The registered Builder and Job catalog could not be loaded.
        </Alert>
      )}
      {!catalogLoading && !catalogError && builderOptions.length === 0 && (
        <Alert severity="warning" variant="outlined" sx={{ mt: 2 }}>
          There are no active Builders in the catalog.
        </Alert>
      )}
      {!catalogLoading
        && !catalogError
        && selectedBuilderOption
        && selectedBuilderOption.jobs.length === 0 && (
        <Alert severity="warning" variant="outlined" sx={{ mt: 2 }}>
          This Builder has no active Jobs in the catalog.
        </Alert>
      )}
      {unknownBuilder && (
        <Alert severity="warning" variant="outlined" sx={{ mt: 2 }}>
          The source names the Builder “{unknownBuilder}”, which is not in the catalog, so no Project / Job was
          suggested. Choose the Builder and the Project / Job.
        </Alert>
      )}
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ mt: 2 }}>
        <SearchSelectField
          control={control}
          name="builderName"
          label="Builder"
          options={builderOptions}
          error={visibleErrors.builderName}
          noOptionsText="No active Builder matches that search."
          helperText={catalogLoading
            ? 'Loading registered Builders…'
            : 'Type a code or name to search the active Builders.'}
          required={!canSavePartialImport}
          onValueChange={() => {
            clearErrors(['builderName', 'jobId', 'community', 'coordinates'])
            setValue('jobId', '', { shouldDirty: true })
            setValue('community', '', { shouldDirty: true, shouldValidate: true })
            setValue('coordinates', '', { shouldDirty: true, shouldValidate: true })
          }}
          disabled={catalogLoading || Boolean(catalogError) || builderOptions.length === 0}
          readOnly={isFormDataReadOnly}
        />
        <SearchSelectField
          control={control}
          name="jobId"
          label="Project / Job"
          options={jobOptions}
          error={visibleErrors.jobId ?? visibleErrors.community}
          noOptionsText="No active Job of this Builder matches that search."
          helperText={selectedBuilderOption
            ? 'Type a code, community or a name saved from emails to search the Builder’s active Jobs.'
            : 'Select a registered Builder first.'}
          required={!canSavePartialImport}
          onValueChange={(value) => {
            const job = selectedBuilderOption?.jobs.find(
              (option) => String(option.id) === String(value),
            )
            clearErrors(['jobId', 'community', 'coordinates'])
            setValue('community', job?.name ?? '', {
              shouldDirty: true,
              shouldValidate: true,
            })
            setValue('coordinates', customerServiceJobCoordinatesValue(job), {
              shouldDirty: true,
              shouldValidate: true,
            })
          }}
          disabled={catalogLoading
            || Boolean(catalogError)
            || !selectedBuilderOption
            || selectedBuilderOption.jobs.length === 0}
          readOnly={isFormDataReadOnly}
        />
      </Stack>
      {builderOffer?.status === 'OFFER' && (
        <FormControlLabel
          sx={{ mt: 1, alignItems: 'flex-start' }}
          control={(
            <Checkbox
              checked={rememberBuilder}
              onChange={(event) => onRememberBuilder(event.target.checked ? builderOfferId : '')}
            />
          )}
          label={(
            <Box sx={{ pt: 0.75 }}>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>
                Remember “{builderOffer.name}” as a name for {selectedBuilderOption.label}
              </Typography>
              <Typography variant="caption" sx={{ color: 'text.secondary' }} component="div">
                The source named the Builder this way. Future emails that use this name will find this
                Builder by themselves.
              </Typography>
            </Box>
          )}
        />
      )}
      {builderOffer?.status === 'TAKEN' && (
        <Typography variant="caption" component="div" sx={{ color: 'text.secondary', mt: 1 }}>
          The source names “{builderOffer.name}”, which is a name of{' '}
          {builderOffer.otherBuilders.map((option) => option.label).join(', ')}, so it cannot be remembered
          for this Builder.
        </Typography>
      )}
      {communityOffer?.status === 'OFFER' && (
        <FormControlLabel
          sx={{ mt: 1, alignItems: 'flex-start' }}
          control={(
            <Checkbox
              checked={rememberCommunity}
              onChange={(event) => onRememberCommunity(event.target.checked ? communityOfferId : '')}
            />
          )}
          label={(
            <Box sx={{ pt: 0.75 }}>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>
                Remember “{communityOffer.name}” as a name for {selectedJob.label}
              </Typography>
              <Typography variant="caption" sx={{ color: 'text.secondary' }} component="div">
                The source named the community this way. Future emails that use this name will link to this
                Job by themselves. You can remove the name from the Job details.
              </Typography>
            </Box>
          )}
        />
      )}
      {communityOffer?.status === 'TAKEN' && (
        <Typography variant="caption" component="div" sx={{ color: 'text.secondary', mt: 1 }}>
          “{communityOffer.name}” is already a name of {communityOffer.otherJobs.map((job) => job.label).join(', ')},
          so it cannot be remembered for this Job.
        </Typography>
      )}
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ mt: 1 }}>
        <ControlledTextField
          control={control}
          name="lotNumber"
          label="Lot #"
          error={visibleErrors.lotNumber}
          helperText={visibleErrors.lotNumber?.message ?? (canSaveIncomplete
          ? 'Optional property reference within the selected Job.'
            : 'Optional')}
          sx={{ width: { xs: '100%', md: 200 }, flexShrink: 0 }}
          readOnly={isFormDataReadOnly}
        />
        <ControlledTextField
          control={control}
          name="address"
          label="Address"
          error={visibleErrors.address}
          helperText={visibleErrors.address?.message ?? (canSaveIncomplete
            ? 'Optional when the Job or source already identifies the property.'
            : 'Optional when coordinates are provided.')}
          fullWidth
          readOnly={isFormDataReadOnly}
        />
      </Stack>
      <ControlledTextField
        control={control}
        name="coordinates"
        label="Coordinates"
        error={visibleErrors.coordinates}
        helperText={visibleErrors.coordinates?.message ?? coordinatesHelperText(selectedJob)}
        placeholder="33.97788205770745, -117.34520765941319"
        fullWidth
        required={!canSavePartialImport}
        sx={{ mt: 1 }}
        slotProps={{ htmlInput: { inputMode: 'decimal' } }}
        readOnly={isFormDataReadOnly || Boolean(selectedJob)}
      />
      {coordinates && (
        <Alert
          severity="success"
          variant="outlined"
          action={(
            <Button
              size="small"
              component="a"
              href={`https://www.google.com/maps/search/?api=1&query=${coordinates.latitude},${coordinates.longitude}`}
              target="_blank"
              rel="noreferrer"
              startIcon={<GoogleGIcon />}
              aria-label="Open in Google Maps"
            >
              Maps
            </Button>
          )}
          sx={{ mt: 1 }}
        >
          Coordinates recognized: {coordinates.latitude}, {coordinates.longitude}
        </Alert>
      )}
      {/* A new request is checked against the open ones while it is filled in (2 Dec 2026). */}
      {duplicateDraft && <PossibleDuplicateAlert sx={{ mt: 1 }} draft={duplicateDraft} />}
    </Box>
  )
}

export function CustomerSection({
  control, visibleErrors, isFormDataReadOnly, canSavePartialImport, additionalCustomerFields,
  appendAdditionalCustomer, removeAdditionalCustomer,
}) {
  return (
    <Box>
      <SectionHeading title="Customer" />
      {!isFormDataReadOnly && (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
          <Box component="span" sx={{ color: 'error.main' }}>*</Box>{' '}
          {canSavePartialImport
            ? 'Homeowner name is required. Phone or Email can be completed before approval.'
            : 'Customer name and either Phone or Email are required.'}
        </Typography>
      )}
      <Stack spacing={1} sx={{ mt: 2 }}>
        <ControlledTextField
          control={control}
          name="contactName"
          label="Customer name"
          error={visibleErrors.contactName}
          helperText={visibleErrors.contactName?.message ?? ' '}
          fullWidth
          required
          readOnly={isFormDataReadOnly}
        />
        <FormPhoneInput
          control={control}
          name="contactPhone"
          label="Phone"
          error={visibleErrors.contactPhone}
          helperText={visibleErrors.contactPhone?.message ?? 'U.S. or Mexico phone number'}
          disabled={isFormDataReadOnly}
        />
        <ControlledTextField
          control={control}
          name="contactEmail"
          label="Email"
          type="email"
          error={visibleErrors.contactEmail}
          helperText={visibleErrors.contactEmail?.message ?? ' '}
          fullWidth
          readOnly={isFormDataReadOnly}
        />
        {additionalCustomerFields.map((customer, customerIndex) => (
          <Box
            key={customer.fieldKey}
            sx={{
              border: 1,
              borderColor: 'divider',
              borderRadius: 2,
              p: 2,
            }}
          >
            <Stack
              direction="row"
              spacing={1}
              sx={{ alignItems: 'center', justifyContent: 'space-between', mb: 1.5 }}
            >
              <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
                Customer {customerIndex + 2}
              </Typography>
              {!isFormDataReadOnly && <Button
                type="button"
                size="small"
                color="error"
                onClick={() => removeAdditionalCustomer(customerIndex)}
              >
                Remove
              </Button>}
            </Stack>
            <Stack spacing={1}>
              <ControlledTextField
                control={control}
                name={`additionalContacts.${customerIndex}.name`}
                label="Customer name"
                error={visibleErrors.additionalContacts?.[customerIndex]?.name}
                helperText={visibleErrors.additionalContacts?.[customerIndex]?.name?.message ?? ' '}
                fullWidth
                readOnly={isFormDataReadOnly}
              />
              <FormPhoneInput
                control={control}
                name={`additionalContacts.${customerIndex}.phone`}
                label="Phone"
                error={visibleErrors.additionalContacts?.[customerIndex]?.phone}
                helperText={visibleErrors.additionalContacts?.[customerIndex]?.phone?.message ?? 'U.S. or Mexico phone number'}
                disabled={isFormDataReadOnly}
              />
              <ControlledTextField
                control={control}
                name={`additionalContacts.${customerIndex}.email`}
                label="Email"
                type="email"
                error={visibleErrors.additionalContacts?.[customerIndex]?.email}
                helperText={visibleErrors.additionalContacts?.[customerIndex]?.email?.message ?? ' '}
                fullWidth
                readOnly={isFormDataReadOnly}
              />
            </Stack>
          </Box>
        ))}
        {!isFormDataReadOnly && additionalCustomerFields.length < 2 && (
          <Button
            type="button"
            variant="outlined"
            startIcon={<AddRoundedIcon />}
            onClick={() => appendAdditionalCustomer({ name: '', phoneCountry: 'US', phone: '', email: '' })}
            sx={{
              alignSelf: 'flex-start',
              width: { xs: '100%', sm: 'auto' },
              minWidth: { sm: 230 },
            }}
          >
            Add another customer
          </Button>
        )}
      </Stack>
    </Box>
  )
}
