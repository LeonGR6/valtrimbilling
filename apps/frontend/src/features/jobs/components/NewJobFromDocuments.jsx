import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Alert,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
} from '@mui/material'
import { useToast } from '../../../components/common/Toasts'
import { formatMoment } from '../../../utils/format.js'
import { useBuilderContacts } from '../../builder-contacts/context/useBuilderContacts.js'
import { useBuilders } from '../../builders/context/useBuilders.js'
import { usePeople } from '../../people/context/usePeople.js'
import PriceListDownloadButton from '../../plan-pricing/components/PriceListDownloadButton.jsx'
import PriceListFilePicker from '../../plan-pricing/components/PriceListFilePicker.jsx'
import PriceListImportDialog from '../../plan-pricing/components/PriceListImportDialog.jsx'
import {
  attachPriceListImport,
  discardPriceListImport,
  listNewJobImports,
  readPriceListDocuments,
} from '../../plan-pricing/services/priceListImportRepository.js'
import { priceListFileProblem } from '../../plan-pricing/utils/priceListImport.js'
import { useJobs } from '../context/useJobs.js'
import { useJobContactActions } from '../hooks/useJobContactActions.js'
import { jobDraftFromDocuments, setupSuggestion } from '../utils/jobFromDocuments.js'
import { jobPlanPricingPath } from '../utils/jobRoutes.js'
import JobDialog from './JobDialog.jsx'
import JobDraftSummary from './JobDraftSummary.jsx'

/**
 * A Job created from its documents: upload them, get the Job form filled with what they say and a
 * list of what is missing, create the Job, and review its Plans, Options and prices. Nothing is
 * saved before "Create job", and no price before "Apply to the Job". Mounted when it opens.
 */
export default function NewJobFromDocuments({ pageBuilder = null, onClose }) {
  const toast = useToast()
  const navigate = useNavigate()
  const { jobs, createJob, refreshJob } = useJobs()
  const { builders } = useBuilders()
  const { people } = usePeople()
  const { contacts } = useBuilderContacts()
  const { addMissingTypes, contactActions } = useJobContactActions()
  const [files, setFiles] = useState([])
  const [earlier, setEarlier] = useState([])
  const [item, setItem] = useState(null)
  // The Job the read goes to once it exists, and whether the read is already tied to it.
  const [target, setTarget] = useState(null)
  const [attached, setAttached] = useState(false)
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    let active = true
    listNewJobImports()
      .then((list) => active && setEarlier(list))
      .catch((caught) => active && setError(caught.message))
    return () => {
      active = false
    }
  }, [])

  // Filled once, when the read opens: what the person types afterwards is never replaced.
  const [draft, setDraft] = useState(null)
  const openRead = (read) => {
    setDraft(jobDraftFromDocuments(read, { builders, contacts, jobs, pageBuilder }))
    setItem(read)
    setError(null)
  }

  const builderIdsByName = useMemo(
    () => new Map(builders.map((builder) => [builder.name, builder.id])),
    [builders],
  )
  const supervisors = useMemo(
    () => people.filter((person) => person.isActive && person.types.includes('SUPERVISOR')),
    [people],
  )

  const run = async (label, action) => {
    setBusy(label)
    setError(null)
    try {
      await action()
    } catch (caught) {
      setError(caught.message)
    } finally {
      setBusy(null)
    }
  }

  const attachTo = async (job) => {
    setTarget(job)
    await attachPriceListImport(item.id, job.id)
    setAttached(true)
  }

  const read = () => run('reading', async () => openRead(await readPriceListDocuments(null, files)))

  const setAside = (draftItem) => run('discarding', async () => {
    await discardPriceListImport(draftItem.id)
    toast('Price list set aside.')
    setEarlier((current) => current.filter((entry) => entry.id !== draftItem.id))
  })

  const create = (form) => run('creating', async () => {
    await addMissingTypes(form)
    const created = await createJob({ ...form, builderId: builderIdsByName.get(form.builder) })
    toast(`Job ${created.code} created.`)
    await attachTo(created)
  })

  if (target && attached) {
    return (
      <PriceListImportDialog
        job={target}
        initialImport={item}
        onApplied={() => refreshJob(target.id).catch(() => {})}
        onClose={() => {
          onClose()
          navigate(jobPlanPricingPath(target.builderId, target.id))
        }}
      />
    )
  }

  // The Job was saved but the read could not be tied to it: only that step is repeated.
  if (target) {
    return (
      <Dialog open fullWidth maxWidth="xs">
        <DialogTitle>Job {target.code}</DialogTitle>
        <DialogContent>
          {error
            ? <Alert severity="error">{error} The Job exists; its prices have not been added yet.</Alert>
            : <Stack sx={{ alignItems: 'center', py: 2 }}><CircularProgress size={24} /></Stack>}
        </DialogContent>
        <DialogActions>
          <Button color="inherit" disabled={Boolean(busy)} onClick={onClose}>Close</Button>
          <Button variant="contained" disableElevation disabled={Boolean(busy)} onClick={() => run('attaching', () => attachTo(target))}>
            Try again
          </Button>
        </DialogActions>
      </Dialog>
    )
  }

  if (item && draft) {
    return (
      <JobDialog
        key={item.id}
        builderOptions={builders.filter((builder) => builder.isActive).map((builder) => builder.name)}
        builderIdsByName={builderIdsByName}
        supervisors={supervisors}
        contacts={contacts}
        companyContacts={people}
        jobs={jobs}
        draft={draft}
        suggestSetup={(setup) => setupSuggestion(item, setup)}
        renderDraft={({ values, builderId, setup, onEditSetup }) => (
          <JobDraftSummary
            item={item}
            draft={draft}
            values={values}
            builderId={builderId}
            setup={setup}
            onEditSetup={onEditSetup}
            jobs={jobs}
            busy={Boolean(busy)}
            onUseJob={(job) => run('attaching', () => attachTo(job))}
          />
        )}
        error={error}
        onClose={onClose}
        onSave={create}
        submitting={Boolean(busy)}
        {...contactActions}
      />
    )
  }

  const canRead = !busy && files.length > 0 && !files.some((file) => priceListFileProblem(file))
  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="sm">
      <DialogTitle sx={{ pb: 1 }}>
        <Typography variant="h6" component="div" sx={{ fontWeight: 700 }}>New job from documents</Typography>
        <Typography variant="body2" color="textSecondary" sx={{ mt: 0.5 }}>
          Upload everything the builder sent for one Job. The form is filled with what the documents say and lists what is missing.
        </Typography>
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {error && <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>}
          {busy === 'reading' && (
            <Alert severity="info" icon={<CircularProgress size={18} />}>
              Reading the documents. With AI this can take a few minutes…
            </Alert>
          )}
          <PriceListFilePicker
            files={files}
            setFiles={setFiles}
            busy={Boolean(busy)}
            prompt="Drop the Job’s price sheets, proposals, contracts, exhibits and scans here."
          />
          {earlier.length > 0 && (
            <Stack spacing={1}>
              <Typography variant="subtitle2">Drafts without a Job</Typography>
              {earlier.map((entry) => (
                <Stack key={entry.id} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                  <Stack sx={{ flex: 1, minWidth: 0 }}>
                    <Typography variant="body2" noWrap>
                      {entry.jobFacts.find((fact) => fact.key === 'community')?.value ?? entry.files.map((file) => file.name).join(', ')}
                    </Typography>
                    <Typography variant="caption" color="textSecondary">{formatMoment(entry.createdAt)}</Typography>
                  </Stack>
                  <PriceListDownloadButton item={entry} label="Excel" disabled={Boolean(busy)} />
                  <Button size="small" color="inherit" disabled={Boolean(busy)} onClick={() => setAside(entry)}>Set aside</Button>
                  <Button size="small" disabled={Boolean(busy)} onClick={() => openRead(entry)}>Continue</Button>
                </Stack>
              ))}
            </Stack>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose} disabled={Boolean(busy)}>Cancel</Button>
        <Button variant="contained" disableElevation onClick={read} disabled={!canRead}>Read documents</Button>
      </DialogActions>
    </Dialog>
  )
}
