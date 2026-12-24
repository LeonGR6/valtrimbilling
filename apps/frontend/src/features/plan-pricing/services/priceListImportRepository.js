import { requireSupabase } from '../../../services/api.js'
import { functionErrorMessage } from '../../../services/functionErrors.js'
import {
  priceListContentType,
  priceListFileProblem,
  priceListStorageName,
  PRICE_LIST_MAX_FILES,
  toPriceListImport,
} from '../utils/priceListImport.js'

// Reading a Job's pricing documents (price-list-read), and the settings, drafts and apply of the
// price list import (valtrim.price_list_settings / price_list_imports / apply_price_list_import).

const READ_FUNCTION = 'price-list-read'
const BUCKET = 'price-list-documents'

// Documents can be read before their Job exists (jobId null): their files go under new/.
const jobIdOrNull = (jobId) => (jobId == null ? null : Number(jobId))

function fail(error, fallback) {
  const known = error && (error.code === '23514' || error.code === '23503' || error.code === '42501') && error.message
  throw new Error(known ? error.message : fallback, { cause: error })
}

export async function getPriceListSettings(jobId) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('price_list_settings')
    .select('plan_renames, keep_zero_options, notes, updated_at')
    .eq('job_id', Number(jobId))
    .maybeSingle()
  if (error) fail(error, 'The price list settings could not be loaded.')
  return {
    planRenames: Array.isArray(data?.plan_renames) ? data.plan_renames : [],
    keepZeroOptions: Boolean(data?.keep_zero_options),
    notes: data?.notes ?? '',
    updatedAt: data?.updated_at ?? null,
  }
}

export async function savePriceListSettings(jobId, { planRenames, keepZeroOptions, notes }) {
  const client = await requireSupabase()
  const { error } = await client.rpc('save_price_list_settings', {
    p_job_id: Number(jobId),
    p_plan_renames: planRenames,
    p_keep_zero_options: Boolean(keepZeroOptions),
    p_notes: notes?.trim() ? notes.trim() : null,
  })
  if (error) fail(error, 'The price list settings could not be saved.')
}

export async function listPriceListImports(jobId) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('price_list_imports')
    .select('*')
    .eq('job_id', Number(jobId))
    .order('created_at', { ascending: false })
    .limit(10)
  if (error) fail(error, 'The earlier reads could not be loaded.')
  return (data ?? []).map(toPriceListImport)
}

/** Reads to review whose Job has not been created yet. */
export async function listNewJobImports() {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('price_list_imports')
    .select('*')
    .is('job_id', null)
    .eq('status', 'needs_review')
    .order('created_at', { ascending: false })
    .limit(10)
  if (error) fail(error, 'The earlier drafts could not be loaded.')
  return (data ?? []).map(toPriceListImport)
}

/** Ties a read made before its Job to the Job. Safe to repeat. */
export async function attachPriceListImport(importId, jobId) {
  const client = await requireSupabase()
  const { error } = await client.rpc('attach_price_list_import', { p_import_id: importId, p_job_id: Number(jobId) })
  if (error) fail(error, 'The documents could not be tied to the Job.')
}

/** Uploads the documents of a new read to private Storage. Returns what the function is sent. */
async function uploadFiles(client, jobId, importId, files) {
  if (files.length > PRICE_LIST_MAX_FILES) throw new Error(`Upload at most ${PRICE_LIST_MAX_FILES} files at a time.`)
  for (const file of files) {
    const problem = priceListFileProblem(file)
    if (problem) throw new Error(`${file.name}: ${problem}`)
  }
  const uploaded = []
  try {
    for (const [index, file] of files.entries()) {
      const path = `${jobIdOrNull(jobId) ?? 'new'}/${importId}/${priceListStorageName(file.name, index)}`
      const { error } = await client.storage
        .from(BUCKET)
        .upload(path, file, { cacheControl: '3600', contentType: priceListContentType(file.name), upsert: false })
      if (error) throw new Error(`${file.name} could not be uploaded.`, { cause: error })
      uploaded.push({ path, name: file.name })
    }
  } catch (error) {
    if (uploaded.length > 0) await client.storage.from(BUCKET).remove(uploaded.map((file) => file.path)).catch(() => {})
    throw error
  }
  return uploaded
}

// The function answers when the read starts and works in the background: the AI can take longer
// than a request may last. It stops on its own before this limit.
const READ_POLL_MS = 2_000
const READ_LIMIT_MS = 7 * 60_000

async function waitForRead(client, importId, fallback) {
  const deadline = Date.now() + READ_LIMIT_MS
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, READ_POLL_MS))
    const { data, error } = await client.from('price_list_imports').select('*').eq('id', importId).maybeSingle()
    // A lost request is not a failed read: it is asked again until the limit.
    if (error || !data || data.status === 'reading') continue
    if (data.status === 'needs_review') return toPriceListImport(data)
    throw new Error(data.error || fallback)
  }
  throw new Error('The read is taking too long. Try again, with fewer documents at a time.')
}

async function invokeRead(client, body, fallback) {
  const { data, error } = await client.functions.invoke(READ_FUNCTION, { body })
  if (error || data?.error) {
    throw new Error(await functionErrorMessage(error, data, fallback), { cause: error })
  }
  return waitForRead(client, body.import_id, fallback)
}

/** Uploads the documents and reads them: code first, AI for what code does not know. jobId null: a new Job. */
export async function readPriceListDocuments(jobId, files) {
  const client = await requireSupabase()
  const importId = crypto.randomUUID()
  const uploaded = await uploadFiles(client, jobId, importId, files)
  return invokeRead(
    client,
    { action: 'read', job_id: jobIdOrNull(jobId), import_id: importId, files: uploaded },
    'The documents could not be read.',
  )
}

/** A price list JSON the person got by running the instructions by hand; documents are optional. */
export async function pastePriceList(jobId, answer, files = []) {
  const client = await requireSupabase()
  const importId = crypto.randomUUID()
  const uploaded = files.length > 0 ? await uploadFiles(client, jobId, importId, files) : []
  return invokeRead(
    client,
    { action: 'paste', job_id: Number(jobId), import_id: importId, answer, files: uploaded },
    'The price list could not be checked.',
  )
}

/** What applying would do, row by row, without changing anything. */
export async function previewPriceListImport(importId, excluded) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('apply_price_list_import', {
    p_import_id: importId,
    p_excluded: excluded,
    p_dry_run: true,
  })
  if (error) fail(error, 'The read could not be compared with the Job.')
  return data
}

export async function applyPriceListImport(importId, excluded) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('apply_price_list_import', {
    p_import_id: importId,
    p_excluded: excluded,
    p_dry_run: false,
  })
  if (error) fail(error, 'The prices could not be saved. Nothing was changed.')
  return data
}

export async function discardPriceListImport(importId) {
  const client = await requireSupabase()
  const { error } = await client.rpc('discard_price_list_import', { p_import_id: importId })
  if (error) fail(error, 'The read could not be set aside.')
}
