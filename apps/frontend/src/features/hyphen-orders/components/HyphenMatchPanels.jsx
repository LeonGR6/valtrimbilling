import { useMemo, useState } from 'react'
import { Alert, Box, Button, MenuItem, Stack, TextField, Typography } from '@mui/material'

import { useBuilders } from '../../builders/context/useBuilders.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { assignHyphenAccount, assignHyphenSubdivisionJob } from '../services/hyphenOrdersRepository.js'

/** The Valtrim Builder of a Hyphen account. The choice is saved for the account, so everything from it follows. */
export function BuilderPanel({ row, onSaved }) {
  const { builders } = useBuilders()
  const [builderId, setBuilderId] = useState(row.builderId === null ? '' : String(row.builderId))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const choices = useMemo(
    () => builders
      .filter((builder) => builder.isActive !== false || builder.id === row.builderId)
      .sort((a, b) => a.name.localeCompare(b.name)),
    [builders, row.builderId],
  )
  const changed = builderId !== (row.builderId === null ? '' : String(row.builderId))

  if (!row.accountNumber) return null

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await assignHyphenAccount(row.accountNumber, builderId === '' ? null : Number(builderId))
      onSaved()
    } catch (saveError) {
      setError(saveError.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Box>
      <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5 }}>Valtrim Builder</Typography>
      <Typography variant="body2" color="textSecondary" sx={{ mb: 1 }}>
        Hyphen account {row.accountNumber}{row.builderName ? ` (${row.builderName})` : ''}. The Builder chosen here applies to every message from this account.
      </Typography>
      {row.builderId === null && (
        <Alert severity="warning" sx={{ mb: 1 }}>This Hyphen account is not tied to a Valtrim Builder yet.</Alert>
      )}
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <TextField
          select
          size="small"
          label="Builder"
          value={builderId}
          onChange={(event) => setBuilderId(event.target.value)}
          sx={{ minWidth: 280 }}
        >
          <MenuItem value=""><em>Not assigned</em></MenuItem>
          {choices.map((builder) => (
            <MenuItem key={builder.id} value={String(builder.id)}>{builder.name}</MenuItem>
          ))}
        </TextField>
        <Button variant="contained" size="small" disabled={!changed || saving} onClick={save}>Save</Button>
      </Stack>
      {error && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}
    </Box>
  )
}

/** The Valtrim Job of the order's Hyphen community. The Job chosen here applies to every order of the community. */
export function JobLinkPanel({ row, onSaved }) {
  const { jobs } = useJobs()
  const [jobId, setJobId] = useState(row.jobId === null ? '' : String(row.jobId))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const choices = useMemo(
    () => jobs
      .filter((job) => (row.builderId === null || job.builderId === row.builderId) && (job.isActive || job.id === row.jobId))
      .sort((a, b) => String(a.community ?? '').localeCompare(String(b.community ?? '')) || String(a.code).localeCompare(String(b.code))),
    [jobs, row.builderId, row.jobId],
  )
  const changed = jobId !== (row.jobId === null ? '' : String(row.jobId))

  if (!row.accountNumber || !row.subdivision) return null

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await assignHyphenSubdivisionJob(row.accountNumber, row.subdivision, jobId === '' ? null : Number(jobId))
      onSaved()
    } catch (saveError) {
      setError(saveError.message)
      setSaving(false)
    }
  }

  return (
    <Box>
      <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5 }}>Valtrim Job</Typography>
      <Typography variant="body2" color="textSecondary" sx={{ mb: 1 }}>
        Hyphen community &quot;{row.subdivision}&quot;. The Job chosen here applies to every order of this community.
      </Typography>
      {row.linkStatus === 'NO_JOB' && (
        <Alert severity="warning" sx={{ mb: 1 }}>This community is not tied to a Valtrim Job yet.</Alert>
      )}
      {row.linkStatus === 'NO_LOT' && (
        <Alert severity="warning" sx={{ mb: 1 }}>
          Job {row.jobCode} has no active Lot {row.lot}. Once the Lot is in the Sequence Sheet, the order is tied to it by itself.
        </Alert>
      )}
      {row.linkStatus === 'SEVERAL_LOTS' && (
        <Alert severity="warning" sx={{ mb: 1 }}>Job {row.jobCode} has more than one active Lot {row.lot}.</Alert>
      )}
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <TextField
          select
          size="small"
          label="Valtrim Job"
          value={jobId}
          onChange={(event) => setJobId(event.target.value)}
          sx={{ minWidth: 280 }}
        >
          <MenuItem value=""><em>Not assigned</em></MenuItem>
          {choices.map((job) => (
            <MenuItem key={job.id} value={String(job.id)}>Job {job.code} · {job.community}</MenuItem>
          ))}
        </TextField>
        <Button variant="contained" size="small" disabled={!changed || saving} onClick={save}>Save</Button>
      </Stack>
      {error && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}
    </Box>
  )
}
