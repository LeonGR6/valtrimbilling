import { requireSupabase } from '../../../services/api.js'
import { functionErrorMessage } from '../../../services/functionErrors.js'
import {
  PO_FILE_BUCKET,
  PO_FILE_COLUMNS,
  PO_ORDER_COLUMNS,
  toPoOrder,
  poFileErrorMessage,
  poFileProblem,
  poFileStoragePath,
  sha256Hex,
  toPoFile,
} from './changeOrderPoFileRecord.js'
import { LINE_PO_COLUMNS, toLinePo } from './changeOrderLinePoRecord.js'

const fail = (error, fallback) => {
  throw new Error(poFileErrorMessage(error, fallback), { cause: error })
}

/** Every Purchase Order PDF, newest first. */
export async function listPoFiles() {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('change_order_po_files')
    .select(PO_FILE_COLUMNS)
    .order('created_at', { ascending: false })
  if (error) fail(error, 'The Purchase Orders could not be loaded.')
  return (data ?? []).map(toPoFile)
}

/** Every order read from the Purchase Order PDFs, with its lines. */
export async function listPoOrders() {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('change_order_pos')
    .select(PO_ORDER_COLUMNS)
    .order('file_id')
    .order('position')
  if (error) fail(error, 'The orders read from the PDFs could not be loaded.')
  return (data ?? []).map(toPoOrder)
}

/**
 * Reads the orders inside a PDF (OCR for scanned pages, AI with every number checked against the
 * PDF). Replaces what an earlier reading found. Returns { orders, warnings, ocr_pages }.
 */
export async function readPoFile(fileId) {
  const client = await requireSupabase()
  const { data, error } = await client.functions.invoke('change-order-po-read', { body: { file_id: fileId } })
  if (error || data?.error) {
    throw new Error(await functionErrorMessage(error, data, 'The PDF could not be read. Try again.'))
  }
  return data
}

/**
 * The PDF already uploaded with the very same content (same SHA-256), in any Job or waiting for one, or
 * null: uploading it again would only be refused.
 */
export async function findPoFileByContent(file) {
  const sha256 = await sha256Hex(await file.arrayBuffer())
  const client = await requireSupabase()
  const { data, error } = await client
    .from('change_order_po_files')
    .select(PO_FILE_COLUMNS)
    .eq('content_sha256', sha256)
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) fail(error, 'The Purchase Orders could not be checked.')
  return data?.[0] ? toPoFile(data[0]) : null
}

/** One PDF by its id, or null when it is gone. */
export async function getPoFile(fileId) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('change_order_po_files')
    .select(PO_FILE_COLUMNS)
    .eq('id', fileId)
    .maybeSingle()
  if (error) fail(error, 'The Purchase Order PDF could not be loaded.')
  return data ? toPoFile(data) : null
}

/**
 * The PDFs of the "upload the PO first" screen: the ones waiting for a Job (all of them) and the ones
 * uploaded in the last `days` days, newest first.
 */
export async function listRecentPoFiles(days = 14) {
  const client = await requireSupabase()
  const since = new Date(Date.now() - days * 86400000).toISOString()
  const { data, error } = await client
    .from('change_order_po_files')
    .select(PO_FILE_COLUMNS)
    .or(`job_id.is.null,created_at.gte.${since}`)
    .order('created_at', { ascending: false })
    .limit(200)
  if (error) fail(error, 'The Purchase Orders could not be loaded.')
  return (data ?? []).map(toPoFile)
}

/** The orders read from some PDFs (by file id), with their lines. */
export async function listPoOrdersOfFiles(fileIds) {
  if (fileIds.length === 0) return []
  const client = await requireSupabase()
  const { data, error } = await client
    .from('change_order_pos')
    .select(PO_ORDER_COLUMNS)
    .in('file_id', fileIds)
    .order('file_id')
    .order('position')
  if (error) fail(error, 'The orders read from the PDFs could not be loaded.')
  return (data ?? []).map(toPoOrder)
}

/**
 * What the orders already filed under a Job print as their project: `[{ project, community, builder,
 * jobId }]`. It is how the Job of a new PO is recognised when the PO never names the community as the
 * Job does ("Glendora 3 - FILM" is Heritage Walk).
 */
export async function listPoJobHints() {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('change_order_pos')
    .select('job_id, project_text, community_text, builder_text')
    .not('job_id', 'is', null)
    .limit(2000)
  if (error) fail(error, 'The Purchase Orders already filed could not be loaded.')
  return (data ?? []).map((row) => ({
    jobId: row.job_id,
    project: row.project_text ?? '',
    community: row.community_text ?? '',
    builder: row.builder_text ?? '',
  }))
}

/**
 * What the live Extras / COs of a Job charge, line by line, as rows of `change_order_lines` with their Extra /
 * CO: to tell when a Lot would be charged twice (`toChargedLine` reads them).
 */
export async function listJobChargedLines(jobId) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('change_order_lines')
    .select('change_order_id, lot_id, lot_number, location, amount, change_orders!inner(change_order_number, po_co_number, status)')
    .eq('job_id', Number(jobId))
    .neq('change_orders.status', 'CANCELLED')
    .limit(5000)
  if (error) fail(error, 'The Extras / COs of the Job could not be loaded.')
  return data ?? []
}

/** Every order read from the PO PDFs of one Job, with its lines. */
export async function listJobPoOrders(jobId) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('change_order_pos')
    .select(PO_ORDER_COLUMNS)
    .eq('job_id', Number(jobId))
    .order('file_id')
    .order('position')
  if (error) fail(error, 'The orders read from the PDFs of the Job could not be loaded.')
  return (data ?? []).map(toPoOrder)
}

/** How many PDFs wait for someone to choose their Job. */
export async function countWaitingPoFiles() {
  const client = await requireSupabase()
  const { count, error } = await client
    .from('change_order_po_files')
    .select('id', { count: 'exact', head: true })
    .is('job_id', null)
  if (error) fail(error, 'The Purchase Orders could not be loaded.')
  return count ?? 0
}

/** Gives a PDF (and the orders read from it) its Job, or moves it to another Job. */
export async function assignPoFile(fileId, jobId) {
  const client = await requireSupabase()
  const { error } = await client.rpc('assign_change_order_po_file', {
    p_file_id: fileId,
    p_job_id: Number(jobId),
  })
  if (error) fail(error, 'The PDF could not be filed under that Job.')
}

/** The number of some Extras / COs by id: `{ [id]: 'CO-0012' }`. */
export async function listChangeOrderNumbers(ids) {
  if (ids.length === 0) return {}
  const client = await requireSupabase()
  const { data, error } = await client
    .from('change_orders')
    .select('id, change_order_number')
    .in('id', ids.map(Number))
  if (error) fail(error, 'The Extras / COs could not be loaded.')
  return Object.fromEntries((data ?? []).map((row) => [row.id, row.change_order_number]))
}

/**
 * Uploads one PDF, to a Job or (with no `jobId`) to wait for one: the file goes to private Storage, then
 * it is registered. If the registration is refused (for example the same PDF is already there) the
 * uploaded copy is removed.
 */
export async function uploadPoFile(jobId, file) {
  const problem = poFileProblem(file)
  if (problem) throw new Error(`${file.name}: ${problem}`)

  const bytes = await file.arrayBuffer()
  const signature = new TextDecoder().decode(bytes.slice(0, 5))
  if (signature !== '%PDF-') throw new Error(`${file.name}: this is not a PDF.`)
  const sha256 = await sha256Hex(bytes)

  const client = await requireSupabase()
  const storagePath = poFileStoragePath(jobId, crypto.randomUUID())
  const { error: uploadError } = await client.storage
    .from(PO_FILE_BUCKET)
    .upload(storagePath, file, { cacheControl: '3600', contentType: 'application/pdf', upsert: false })
  if (uploadError) fail(uploadError, `${file.name} could not be uploaded.`)

  const { data: fileId, error } = await client.rpc('register_change_order_po_file', {
    p_job_id: jobId === null || jobId === undefined || jobId === '' ? null : Number(jobId),
    p_storage_path: storagePath,
    p_original_name: file.name,
    p_size_bytes: file.size,
    p_content_sha256: sha256,
  })
  if (error) {
    await client.storage.from(PO_FILE_BUCKET).remove([storagePath])
    fail(error, `${file.name} could not be registered.`)
  }
  return fileId
}

/** A link that opens the PDF for a minute. */
export async function poFileSignedUrl(poFile) {
  const client = await requireSupabase()
  const { data, error } = await client.storage
    .from(PO_FILE_BUCKET)
    .createSignedUrl(poFile.storagePath, 60)
  if (error) fail(error, 'The PDF could not be opened.')
  return data.signedUrl
}

/** The PDF itself, to show it inside the page (a signed address lasts a minute; this does not expire). */
export async function downloadPoFile(poFile) {
  const client = await requireSupabase()
  const { data, error } = await client.storage.from(PO_FILE_BUCKET).download(poFile.storagePath)
  if (error || !data) fail(error, 'The PDF could not be loaded.')
  // Storage does not always say what it is; the frame needs to know it is a PDF.
  return data.type === 'application/pdf' ? data : new Blob([data], { type: 'application/pdf' })
}

/** Removes the PDF from Storage, then its record (which the database allows only once it is gone). */
export async function deletePoFile(poFile) {
  if (!poFile?.id || poFile.bucket !== PO_FILE_BUCKET || !poFile.storagePath) {
    throw new Error('Select a Purchase Order PDF to delete.')
  }
  const client = await requireSupabase()
  const { error: storageError } = await client.storage.from(PO_FILE_BUCKET).remove([poFile.storagePath])
  if (storageError) fail(storageError, `${poFile.name} could not be deleted.`)
  const { error } = await client.rpc('delete_change_order_po_file', { p_file_id: poFile.id })
  if (error) fail(error, `${poFile.name} could not be deleted.`)
}

/**
 * Which PO backs each line of the Extras / COs (worked out by the database from the orders read). With a
 * `changeOrderId`, only that Extra / CO; without, every one, for the Documents tab.
 */
export async function listLinePoMatches(changeOrderId = null) {
  const client = await requireSupabase()
  let query = client.from('change_order_line_po_matches').select(LINE_PO_COLUMNS)
  if (changeOrderId) query = query.eq('change_order_id', changeOrderId)
  const { data, error } = await query
  if (error) fail(error, 'The Purchase Orders of the Extras / COs could not be loaded.')
  return (data ?? []).map(toLinePo)
}

/** The Purchase Order PDFs of one Job, newest first. */
export async function listJobPoFiles(jobId) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('change_order_po_files')
    .select(PO_FILE_COLUMNS)
    .eq('job_id', Number(jobId))
    .order('created_at', { ascending: false })
  if (error) fail(error, 'The Purchase Orders of the Job could not be loaded.')
  return (data ?? []).map(toPoFile)
}

/** The orders read from one PDF, in the order they are in it. */
export async function listFilePoOrders(fileId) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('change_order_pos')
    .select(PO_ORDER_COLUMNS)
    .eq('file_id', fileId)
    .order('position')
  if (error) fail(error, 'The orders read from the PDF could not be loaded.')
  return (data ?? []).map(toPoOrder)
}

/** The Extras / COs of a Job that are not cancelled, with their PO / CO #: `[{ id, number, poCoNumber, status }]`. */
export async function listJobChangeOrderPoNumbers(jobId) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('change_orders')
    .select('id, change_order_number, po_co_number, status')
    .eq('job_id', Number(jobId))
    .neq('status', 'CANCELLED')
    .not('po_co_number', 'is', null)
  if (error) fail(error, 'The Extras / COs of the Job could not be loaded.')
  return (data ?? []).map((row) => ({
    id: row.id,
    number: row.change_order_number,
    poCoNumber: row.po_co_number,
    status: row.status,
  }))
}
