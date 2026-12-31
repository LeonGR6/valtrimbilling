import { useMemo } from 'react'
import { Autocomplete, Stack, TextField, Typography } from '@mui/material'

import { placesForAddress } from '../services/hyphenActivity.js'

/** The Job of a Hyphen community. The Jobs of its Builder come first. */
export function JobPicker({ jobs, builderId, jobId, disabled, onChange }) {
  const options = useMemo(() => jobs.filter((job) => job.isActive !== false).sort((left, right) => (
    Number(Number(right.builderId) === builderId) - Number(Number(left.builderId) === builderId)
      || String(left.builder).localeCompare(String(right.builder)) || String(left.code).localeCompare(String(right.code), 'en', { numeric: true })
  )), [jobs, builderId])
  return (
    <Autocomplete
      size="small" options={options} value={options.find((job) => job.id === jobId) ?? null} disabled={disabled} onChange={(event, job) => onChange({ jobId: job?.id ?? null })}
      groupBy={(job) => job.builder} getOptionLabel={(job) => `${job.code} ${job.community}`} isOptionEqualToValue={(option, value) => option.id === value.id}
      renderInput={(params) => <TextField {...params} label="Job" />} sx={{ maxWidth: 360 }}
    />
  )
}

/** The Lot of a house that came with only its address: { jobId, lot }. */
export function LotPicker({ jobs, address, builderId, choice, disabled, onChange }) {
  const places = useMemo(() => placesForAddress(address, builderId, jobs), [address, builderId, jobs])
  const place = places.jobs.find((entry) => entry.job.id === choice.jobId)
  return (
    <>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ maxWidth: 480 }}>
        <Autocomplete
          size="small" fullWidth options={places.jobs.map((entry) => entry.job)} value={place?.job ?? null} disabled={disabled}
          onChange={(event, job) => onChange({ jobId: job?.id ?? null, lot: null })}
          getOptionLabel={(job) => `${job.code} ${job.community}`} isOptionEqualToValue={(option, value) => option.id === value.id}
          renderInput={(params) => <TextField {...params} label="Job" />}
        />
        <Autocomplete
          size="small" fullWidth options={place?.lots ?? []} value={choice.lot ?? null} disabled={disabled || !place}
          onChange={(event, lot) => onChange({ jobId: choice.jobId, lot })}
          groupBy={(lot) => `Phase ${lot.phaseName}`} getOptionLabel={(lot) => `Lot ${lot.lotNumber}`} isOptionEqualToValue={(option, value) => option.id === value.id}
          renderInput={(params) => <TextField {...params} label="Lot" />}
        />
      </Stack>
      {choice.lot?.address?.text && (
        <Typography variant="body2" color="warning" sx={{ mt: 0.5 }}>Lot {choice.lot.lotNumber} has another address, {choice.lot.address.text}. Approving replaces it.</Typography>
      )}
    </>
  )
}
