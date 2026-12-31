import { requireSupabase } from '../../../services/api.js'
import { listAllRows } from '../../../services/pagedQuery.js'
import { toJob, toJobMutation } from './jobRecord.js'

const JOB_COLUMNS = [
  'id',
  'code',
  'builder_id',
  'community',
  'community_latitude',
  'community_longitude',
  'supervisor_id',
  'superintendent_id',
  'estimator_id',
  'job_coordinator_id',
  'purchasing_id',
  'scheduling_id',
  'options_coordinator_id',
  'project_manager_id',
  'billing_setup_version_id',
  'sequence_sheet_name',
  'status',
  'notes',
  'is_active',
  'created_at',
  'updated_at',
  // Other names of the community saved from Customer Service emails (26 Nov 2026).
  'job_community_aliases(id, alias)',
].join(', ')

function throwRepositoryError(error) {
  if (!error) return

  if (error.code === '23505') {
    throw new Error('A Job with that number already exists.', { cause: error })
  }

  if (error.code === '42501') {
    throw new Error('You do not have permission to change Jobs.', { cause: error })
  }

  if (error.code === '23503') {
    throw new Error('The selected Builder or team assignment is no longer available.', {
      cause: error,
    })
  }

  if (error.message?.includes('version ACTIVE de Billing Setup')) {
    throw new Error('The selected Builder needs an active Billing Setup before creating a Job.', {
      cause: error,
    })
  }

  if (error.message?.includes('supervisor debe estar activo')) {
    throw new Error('Select an active Supervisor.', { cause: error })
  }

  // A Company Contact of the Job that was deactivated or lost its type since it was chosen.
  const inactiveCompanyContact = error.message?.match(/El (.+) debe estar activo y tener ese tipo de contacto/)
  if (inactiveCompanyContact) {
    throw new Error(`The ${inactiveCompanyContact[1]} of this Job is no longer active or no longer has that type. Choose another one.`, {
      cause: error,
    })
  }

  const inactiveContact = error.message?.match(/El (.+) debe estar activo y pertenecer al builder/)
  if (inactiveContact) {
    throw new Error(`Select an active ${inactiveContact[1]} for this Builder.`, {
      cause: error,
    })
  }

  if (error.message?.includes('builder debe estar activo')) {
    throw new Error('Select an active Builder.', { cause: error })
  }

  throw new Error(error.message || 'The Jobs request failed.', { cause: error })
}

export async function listJobs() {
  const client = await requireSupabase()
  // Every page is read: the Data API returns at most 1000 rows per request, and a Job list that grew
  // past it would lose its last Jobs without an error. Ordered by code, then id, so pages do not overlap.
  const rows = await listAllRows(() => client
    .from('jobs')
    .select(JOB_COLUMNS)
    .order('code', { ascending: true })
    .order('id', { ascending: true }), throwRepositoryError)

  return rows.map(toJob)
}

// One Job, read again: the record of the Job, not its Plans or Phases.
export async function getJob(jobId) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('jobs')
    .select(JOB_COLUMNS)
    .eq('id', jobId)
    .maybeSingle()

  throwRepositoryError(error)
  return data ? toJob(data) : null
}

export async function createJob(job) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('jobs')
    .insert(toJobMutation(job))
    .select(JOB_COLUMNS)
    .single()

  throwRepositoryError(error)
  return toJob(data)
}

export async function updateJob(jobId, job) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('jobs')
    .update(toJobMutation(job))
    .eq('id', jobId)
    .select(JOB_COLUMNS)
    .single()

  throwRepositoryError(error)
  return toJob(data)
}

export async function deactivateJob(jobId) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('jobs')
    .update({ is_active: false })
    .eq('id', jobId)
    .select(JOB_COLUMNS)
    .single()

  throwRepositoryError(error)
  return toJob(data)
}
