import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Alert, Box, Button, MenuItem, Stack, TextField } from '@mui/material'
import { useToast } from '../../../components/common/Toasts'
import { useBuilders } from '../../builders/context/useBuilders.js'
import { useBuilderContacts } from '../../builder-contacts/context/useBuilderContacts.js'
import { formatDate } from '../../draw-invoice/utils/drawInvoiceFormatters.js'
import {
  acknowledgeHyphen,
  linkHyphenCommunity,
  listCommunitiesWithoutJob,
} from '../../hyphen-orders/services/hyphenOperationRepository.js'
import { usePeople } from '../../people/context/usePeople.js'
import { useJobs } from '../context/useJobs.js'
import { useJobContactActions } from '../hooks/useJobContactActions.js'
import { jobDraftFromHyphen, toHyphenCommunity } from '../utils/hyphenCommunities.js'
import { jobPlansOptionsPath } from '../utils/jobRoutes.js'
import JobDialog from './JobDialog.jsx'

function CommunityNotice({ community, jobs, busy, onCreate, onLink, onDismiss }) {
  const [choosing, setChoosing] = useState(false)
  const [jobId, setJobId] = useState('')
  const choices = jobs.filter((job) => job.isActive && (community.builderId === null || job.builderId === community.builderId))

  return (
    <Alert
      severity="info"
      action={!choosing && (
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <Button variant="contained" size="small" disabled={busy} disableElevation onClick={onCreate}>Create Job</Button>
          <Button color="inherit" size="small" disabled={busy || choices.length === 0} onClick={() => setChoosing(true)}>It already exists</Button>
          <Button color="inherit" size="small" disabled={busy} onClick={onDismiss}>Not needed</Button>
        </Stack>
      )}
    >
      <strong>{community.subdivision}</strong> has no Job. Hyphen sent {community.orderCount} order{community.orderCount === 1 ? '' : 's'} for{' '}
      {community.lotCount} Lot{community.lotCount === 1 ? '' : 's'}
      {community.firstDate ? `, the first one for ${formatDate(community.firstDate)}` : ''}.
      {choosing && (
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mt: 1.5 }}>
          <TextField select size="small" label="Its Job" value={jobId} onChange={(event) => setJobId(event.target.value)} sx={{ minWidth: 260 }}>
            {choices.map((job) => <MenuItem key={job.id} value={job.id}>{job.code} · {job.community}</MenuItem>)}
          </TextField>
          <Button variant="contained" size="small" disableElevation disabled={busy || jobId === ''} onClick={() => onLink(jobId)}>Use this Job</Button>
          <Button color="inherit" size="small" disabled={busy} onClick={() => setChoosing(false)}>Cancel</Button>
        </Stack>
      )}
    </Alert>
  )
}

/**
 * The communities with Hyphen orders and no Job, each with its Job form already started. For who creates Jobs;
 * `builderId` leaves only the ones of that Builder.
 */
export default function NewJobsFromHyphen({ builderId = null }) {
  const toast = useToast()
  const navigate = useNavigate()
  const { jobs, createJob } = useJobs()
  const { builders } = useBuilders()
  const { people } = usePeople()
  const { contacts } = useBuilderContacts()
  const { addMissingTypes, contactActions } = useJobContactActions()
  const [communities, setCommunities] = useState([])
  const [open, setOpen] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const reload = useCallback(() => setVersion((value) => value + 1), [])

  useEffect(() => {
    let active = true
    listCommunitiesWithoutJob()
      .then((rows) => { if (active) setCommunities(rows.map(toHyphenCommunity)) })
      .catch((loadError) => { if (active) setError(loadError.message) })
    return () => { active = false }
  }, [version])

  const builderIdsByName = useMemo(() => new Map(builders.map((builder) => [builder.name, builder.id])), [builders])
  // Filled once, when the form opens: what the person types afterwards is never replaced.
  const draft = useMemo(() => (open ? jobDraftFromHyphen(open, builders) : null), [open, builders])
  const shown = communities.filter((community) => builderId === null || community.builderId === builderId)

  const run = async (work) => {
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (workError) {
      setError(workError.message)
    } finally {
      setBusy(false)
    }
  }
  const create = (form) => run(async () => {
    await addMissingTypes(form)
    const job = await createJob({ ...form, builderId: builderIdsByName.get(form.builder) })
    toast(`Job ${job.code} created.`)
    // The Job exists from here on: a failure to tie it leaves the notice, where it can be chosen.
    setOpen(null)
    await linkHyphenCommunity(open, job.id)
    navigate(jobPlansOptionsPath(job.builderId, job.id))
  })

  if (shown.length === 0 && !error) return null
  return (
    <Box sx={{ mb: 2.5 }}>
      <Stack spacing={1}>
        {error && !open && <Alert severity="error" onClose={() => setError('')}>{error}</Alert>}
        {shown.map((community) => (
          <CommunityNotice
            key={community.key}
            community={community}
            jobs={jobs}
            busy={busy}
            onCreate={() => { setError(''); setOpen(community) }}
            onLink={(jobId) => run(async () => { await linkHyphenCommunity(community, jobId); toast(`${community.subdivision} is tied to its Job.`); reload() })}
            onDismiss={() => run(async () => { await acknowledgeHyphen('COMMUNITY', [community.key]); toast(`${community.subdivision}: marked as not needed.`); reload() })}
          />
        ))}
      </Stack>
      {open && draft && (
        <JobDialog
          key={open.key}
          builderOptions={builders.filter((builder) => builder.isActive).map((builder) => builder.name)}
          builderIdsByName={builderIdsByName}
          supervisors={people.filter((person) => person.isActive && person.types.includes('SUPERVISOR'))}
          contacts={contacts}
          companyContacts={people}
          jobs={jobs}
          draft={draft}
          error={error || null}
          onClose={() => setOpen(null)}
          onSave={create}
          submitting={busy}
          {...contactActions}
        />
      )}
    </Box>
  )
}
