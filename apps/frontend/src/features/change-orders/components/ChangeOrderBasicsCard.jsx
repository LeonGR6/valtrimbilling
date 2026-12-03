import { useMemo, useRef } from 'react'
import { Autocomplete, Box, Button, Chip, MenuItem, Stack, TextField, Tooltip, Typography } from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import InsertDriveFileOutlinedIcon from '@mui/icons-material/InsertDriveFileOutlined'

import DateField from '../../../components/common/DateField.jsx'
import { useJobs } from '../../jobs/context/useJobs.js'
import { changeOrderStatuses } from '../data/changeOrders.js'
import { jobFullLabel, jobsToChoose } from '../utils/jobChoices.js'
import Field from './ChangeOrderField.jsx'

// Columns of the card on a wide card; every field says how many it spans.
const WIDE = '@container (min-width: 640px)'
const span = (columns) => ({ [WIDE]: { gridColumn: `span ${columns}` } })

/**
 * Who the Extra / CO is for (one list of every Job, each with its Builder and Community), why it is asked
 * and when. Choosing the Job sets its Builder and Community.
 * `errors` has the message of each field that must be fixed ({ requestedBy: '...' }); only Admin and Extra / Change Orders
 * can save it already approved (`canApprove`). The Internal # box says `numberPlaceholder` (the number the Extra /
 * CO will get) when it is emptied. With `statusLocked` the status is only shown: an existing one is
 * moved from its own page.
 */
export default function ChangeOrderBasicsCard({
  values,
  onChange,
  errors = {},
  canApprove = true,
  numberPlaceholder = '',
  statusLocked = false,
}) {
  const { jobs } = useJobs()
  const fileInput = useRef(null)

  const jobOptions = useMemo(() => jobsToChoose(jobs, values.jobId), [jobs, values.jobId])
  const selectedJob = jobOptions.find((job) => String(job.id) === String(values.jobId)) ?? null

  // The Builder and the Community come with the Job; a different Job also starts the lots it reaches over.
  const handleJobChange = (_event, job) => {
    onChange({
      jobId: job ? job.id : '',
      builderId: job ? job.builderId : '',
      community: job ? job.community : '',
      lotIds: new Set(),
      recordIds: new Set(),
      planIds: new Set(),
      lineOverrides: {},
    })
  }

  const jobError = errors.jobId ?? errors.builderId

  // The Add button is disabled until attachments can be stored: nothing picked would be saved.
  const handleFilesPicked = (event) => {
    const picked = [...event.target.files].map((file) => file.name)
    onChange({ attachments: [...values.attachments, ...picked] })
    event.target.value = ''
  }

  const removeAttachment = (index) => onChange({
    attachments: values.attachments.filter((_, position) => position !== index),
  })

  // A new Extra / CO is saved as Draft or Pending; Approved is for Admin.
  const statuses = changeOrderStatuses.filter((status) => canApprove || status.value !== 'APPROVED')

  return (
    <Box sx={{ containerType: 'inline-size' }}>
      {/* Columns follow the width of the section, which shrinks when the recent list is beside it. */}
      <Box
        sx={{
          display: 'grid',
          gap: 2.5,
          gridTemplateColumns: '1fr',
          [WIDE]: { gridTemplateColumns: 'repeat(4, 1fr)' },
        }}
      >
        <Field label="Internal CO / Extra #">
          <TextField
            fullWidth
            size="small"
            placeholder={numberPlaceholder || 'E-2026-0047'}
            value={values.internalNumber}
            onChange={(event) => onChange({ internalNumber: event.target.value })}
            error={Boolean(errors.internalNumber)}
            helperText={errors.internalNumber}
          />
        </Field>

        {/* The number the Builder gave for the extra, as it is on their PO or CO; the internal number is the first box. */}
        <Field label="PO / CO #" sx={span(2)}>
          <TextField
            fullWidth
            size="small"
            placeholder="1277447-000"
            value={values.poCoNumber}
            onChange={(event) => onChange({ poCoNumber: event.target.value })}
            error={Boolean(errors.poCoNumber)}
            helperText={errors.poCoNumber}
          />
        </Field>

        <Field label="Status">
          <TextField
            select
            fullWidth
            size="small"
            value={values.status}
            onChange={(event) => onChange({ status: event.target.value })}
            disabled={statusLocked}
            helperText={statusLocked ? 'Changed from its page' : undefined}
          >
            {(statusLocked ? changeOrderStatuses : statuses).map((status) => (
              <MenuItem key={status.value} value={status.value}>{status.label}</MenuItem>
            ))}
          </TextField>
        </Field>

        <Field label="Job" required sx={span(4)}>
          <Autocomplete
            size="small"
            options={jobOptions}
            value={selectedJob}
            onChange={handleJobChange}
            getOptionLabel={jobFullLabel}
            isOptionEqualToValue={(option, value) => String(option.id) === String(value.id)}
            renderInput={(params) => (
              <TextField
                {...params}
                placeholder="Search by Job #, Builder or Community"
                error={Boolean(jobError)}
                helperText={jobError}
                slotProps={{
                  ...params.slotProps,
                  htmlInput: { ...params.slotProps.htmlInput, 'aria-label': 'Job' },
                }}
              />
            )}
          />
        </Field>

        <Field label="Requested By" required sx={span(2)}>
          <TextField
            fullWidth
            size="small"
            placeholder="Carlos Ramirez"
            value={values.requestedBy}
            onChange={(event) => onChange({ requestedBy: event.target.value })}
            error={Boolean(errors.requestedBy)}
            helperText={errors.requestedBy}
          />
        </Field>

        <Field label="Request Date">
          <DateField
            size="small"
            value={values.requestDate}
            onChange={(requestDate) => onChange({ requestDate })}
          />
        </Field>

        <Field label="Needed By Date">
          <DateField
            size="small"
            value={values.neededByDate}
            onChange={(neededByDate) => onChange({ neededByDate })}
            error={Boolean(errors.neededByDate)}
            helperText={errors.neededByDate}
          />
        </Field>

        <Field label="Attachments" sx={span(4)}>
          <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
            {values.attachments.map((name, index) => (
              <Chip
                key={`${name}-${index}`}
                icon={<InsertDriveFileOutlinedIcon />}
                label={name}
                onDelete={() => removeAttachment(index)}
              />
            ))}
            <Tooltip title="Attachments cannot be saved yet">
              <span>
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<AddRoundedIcon />}
                  disabled
                  onClick={() => fileInput.current?.click()}
                  sx={{ borderStyle: 'dashed', borderRadius: 4 }}
                >
                  Add
                </Button>
              </span>
            </Tooltip>
            {values.attachments.length === 0 && (
              <Typography variant="body2" color="text.secondary">
                Not available yet.
              </Typography>
            )}
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={handleFilesPicked}
            />
          </Stack>
        </Field>
      </Box>
    </Box>
  )
}
