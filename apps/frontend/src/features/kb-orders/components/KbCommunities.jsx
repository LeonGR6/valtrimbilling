import { useMemo, useState } from 'react'
import {
  Alert, Button, MenuItem, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography,
} from '@mui/material'
import { useToast } from '../../../components/common/Toasts'

import { CatalogEmptyState, CatalogSkeletonRows } from '../../../components/common/CatalogPage'
import { catalogTableSx } from '../../../components/common/CatalogPage/catalogStyles.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { formatMoment } from '../../../utils/format.js'
import { setKbCommunityJob } from '../services/kbOrdersRepository.js'

const NO_JOB = 'none'

function JobCell({ community, jobs, onSaved, onError }) {
  const toast = useToast()
  const [saving, setSaving] = useState(false)
  const value = community.jobId === null ? NO_JOB : String(community.jobId)

  const save = async (event) => {
    setSaving(true)
    try {
      await setKbCommunityJob(community, event.target.value === NO_JOB ? null : Number(event.target.value))
      toast('The Job of the community is saved.')
      onSaved()
    } catch (saveError) {
      onError(saveError.message)
    } finally {
      setSaving(false)
    }
  }

  // The Job may be inactive, so it is not in the choices: it is still shown.
  const known = community.jobId === null || jobs.some((job) => job.id === community.jobId)
  return (
    <TextField
      select size="small" value={value} onChange={save} disabled={saving} sx={{ minWidth: 240 }}
      helperText={community.jobId !== null && !community.jobChosen ? 'Found by its name' : undefined}
      slotProps={{ htmlInput: { 'aria-label': `Valtrim Job of ${community.name}` } }}
    >
      <MenuItem value={NO_JOB}><em>Not in Valtrim</em></MenuItem>
      {!known && <MenuItem value={value}>{community.jobCode} · {community.jobCommunity}</MenuItem>}
      {jobs.map((job) => <MenuItem key={job.id} value={String(job.id)}>{job.code} · {job.community}</MenuItem>)}
    </TextField>
  )
}

/** Each KB Home community, its Valtrim Job, and when it was last read. */
export default function KbCommunities({ overview, reading, onRead, onSaved }) {
  const { jobs } = useJobs()
  const [error, setError] = useState(null)
  const jobsByDivision = useMemo(() => new Map((overview?.divisions ?? []).map((division) => [
    division.code,
    jobs.filter((job) => job.builderId === division.builderId && job.isActive !== false)
      .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true })),
  ])), [overview, jobs])
  const names = new Map((overview?.divisions ?? []).map((division) => [division.code, division.name]))
  const communities = overview?.communities.filter((community) => community.offered || community.orders > 0)

  return (
    <>
      <Typography variant="body2" color="textSecondary" sx={{ mb: 2, maxWidth: '80ch' }}>
        Each KB Home community is compared with one Valtrim Job. The ones without a Job are read once a day and not compared.
      </Typography>
      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}
      <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
        <Table size="small" sx={catalogTableSx}>
          <TableHead>
            <TableRow>
              <TableCell>KB Home community</TableCell>
              <TableCell>Valtrim Job</TableCell>
              <TableCell align="right">Lots</TableCell>
              <TableCell align="right">Orders</TableCell>
              <TableCell>Last read</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {!communities && <CatalogSkeletonRows columns={6} />}
            {communities?.length === 0 && (
              <TableRow>
                <TableCell colSpan={6}>
                  <CatalogEmptyState title="No communities yet" description="They appear after the first read of KB Home." />
                </TableCell>
              </TableRow>
            )}
            {communities?.map((community) => (
              <TableRow key={`${community.division}-${community.id}`} hover>
                <TableCell>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>{community.name}</Typography>
                  <Typography variant="caption" color="textSecondary">
                    {names.get(community.division)}{community.offered ? '' : ' · no longer in the KB Home list'}
                  </Typography>
                </TableCell>
                <TableCell>
                  <JobCell community={community} jobs={jobsByDivision.get(community.division) ?? []} onSaved={onSaved} onError={setError} />
                </TableCell>
                <TableCell align="right">{community.lots}</TableCell>
                <TableCell align="right">{community.orders}</TableCell>
                <TableCell>
                  <Typography variant="body2" sx={{ whiteSpace: 'nowrap' }}>{formatMoment(community.lastReadAt, { empty: 'Never' })}</Typography>
                  {community.error && (
                    <Typography variant="caption" color="error" component="div" sx={{ maxWidth: 320 }}>{community.error}</Typography>
                  )}
                </TableCell>
                <TableCell align="right">
                  <Button size="small" disabled={reading || !community.offered} onClick={() => onRead([community.division], community.id)}>
                    Read now
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </>
  )
}
