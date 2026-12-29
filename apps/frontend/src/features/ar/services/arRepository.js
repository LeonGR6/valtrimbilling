import { requireSupabase } from '../../../services/api.js'
import { functionErrorMessage } from '../../../services/functionErrors.js'
import { listAllRows } from '../../../services/pagedQuery.js'
import { CHECK_COLUMNS, toCheck, toSavedLine } from './arRecord.js'
import { shrinkFile } from './shrinkFile.js'

// AR: migration 20270108137540. The tables are only read here; every change goes through its functions.

export const CHECK_BUCKET = 'ar-checks'
// What the AI takes in one reading; a heavier file is made lighter first.
const MAX_FILE_BYTES = 14 * 1024 * 1024
const MAX_ORIGINAL_BYTES = 150 * 1024 * 1024
const EXTENSIONS = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
export const ACCEPTED_FILES = '.pdf,.jpg,.jpeg,.png,.webp'

const fail = (error, fallback) => {
  // 57014: the database stopped it for taking too long. Its own words say nothing to a person.
  throw new Error(error.code === '57014' ? `${fallback} It took too long: try again.` : error.message || fallback, { cause: error })
}

async function call(name, args, fallback) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc(name, args)
  if (error) fail(error, fallback)
  return data
}

export const getFacts = () => call('ar_facts', {}, 'What is owed could not be loaded.')

export async function listChecks() {
  const client = await requireSupabase()
  const rows = await listAllRows(
    () => client.from('ar_checks').select(CHECK_COLUMNS).order('received_on', { ascending: false }).order('id', { ascending: false }),
    (error) => fail(error, 'The checks could not be loaded.'),
  )
  return rows.map(toCheck)
}

export async function getCheck(id) {
  const client = await requireSupabase()
  const { data, error } = await client.from('ar_checks').select(CHECK_COLUMNS).eq('id', id).maybeSingle()
  if (error) fail(error, 'The check could not be loaded.')
  return data ? toCheck(data) : null
}

/** Whose Lots the order numbers printed on a check are: KB Home and Hyphen orders, Extras / COs. */
export const findReferences = (numbers) => (numbers.length === 0
  ? Promise.resolve([])
  : call('ar_find_references', { p_numbers: numbers }, 'The order numbers could not be looked for.'))

const startsWith = (bytes, ...codes) => codes.every((code, index) => bytes[index] === code)
function kindOfFile(bytes) {
  if (startsWith(bytes, 0x25, 0x50, 0x44, 0x46)) return 'application/pdf'
  if (startsWith(bytes, 0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (startsWith(bytes, 0x89, 0x50, 0x4e, 0x47)) return 'image/png'
  if (startsWith(bytes, 0x52, 0x49, 0x46, 0x46) && startsWith(bytes.subarray(8), 0x57, 0x45, 0x42, 0x50)) return 'image/webp'
  return null
}

/** Uploads the files of one check and creates its Draft. With no files, an empty one to fill in by hand. */
export async function createCheck(files = []) {
  const client = await requireSupabase()
  const uploaded = []
  const cleanUp = () => uploaded.length > 0 && client.storage.from(CHECK_BUCKET).remove(uploaded.map(({ path }) => path))
  try {
    for (const file of files) {
      if (file.size > MAX_ORIGINAL_BYTES) throw new Error(`${file.name} is larger than 150 MB. Split it in parts.`)
      const original = new Uint8Array(await file.arrayBuffer())
      const kind = kindOfFile(original)
      if (!kind) throw new Error(`${file.name} is not a PDF, JPG, PNG or WebP file.`)
      const { bytes, mimeType } = await shrinkFile(original, kind)
      if (bytes.length > MAX_FILE_BYTES) throw new Error(`${file.name} is still too large after making it lighter. Split it in parts.`)
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      const path = `${crypto.randomUUID()}.${EXTENSIONS[mimeType]}`
      const { error } = await client.storage.from(CHECK_BUCKET)
        .upload(path, new Blob([bytes], { type: mimeType }), { contentType: mimeType, cacheControl: '3600', upsert: false })
      if (error) fail(error, `${file.name} could not be uploaded.`)
      uploaded.push({ path, name: file.name, mimeType, size: bytes.length, sha256: [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('') })
    }
    return await call('create_ar_check', { p_files: uploaded }, 'The check could not be saved.')
  } catch (error) {
    await cleanUp()
    throw error
  }
}

/** Reads the files of a check with AI. Answers the ids of the checks found in them; the first one is this check. */
export async function readCheck(id) {
  const client = await requireSupabase()
  const { data, error } = await client.functions.invoke('ar-check-read', { body: { check_id: id } })
  if (error || data?.error) throw new Error(await functionErrorMessage(error, data, 'The check could not be read. Try again, or type it in by hand.'))
  return data.check_ids
}

export const saveCheck = (id, check, lines, updatedAt) => call(
  'save_ar_check',
  { p_check_id: id, p_check: check, p_lines: lines.map(toSavedLine), p_updated_at: updatedAt },
  'The check could not be saved.',
)

export const applyCheck = (id, { acceptUnassigned, updatedAt }) => call(
  'apply_ar_check',
  { p_check_id: id, p_accept_unassigned: acceptUnassigned, p_updated_at: updatedAt },
  'The check could not be applied.',
)

export const reopenCheck = (id) => call('reopen_ar_check', { p_check_id: id }, 'The check could not be opened again.')
export const voidCheck = (id, reason) => call('void_ar_check', { p_check_id: id, p_reason: reason }, 'The check could not be voided.')

export async function deleteCheck(id) {
  const paths = await call('delete_ar_check', { p_check_id: id }, 'The check could not be deleted.')
  if (paths?.length) {
    const client = await requireSupabase()
    await client.storage.from(CHECK_BUCKET).remove(paths)
  }
}

export async function downloadCheckFile(file) {
  const client = await requireSupabase()
  const { data, error } = await client.storage.from(CHECK_BUCKET).download(file.path)
  if (error || !data) fail(error ?? {}, `${file.name} could not be opened.`)
  return new Blob([data], { type: file.mimeType })
}

export const removeDifferences = (items, reason) => call(
  'remove_ar_differences', { p_items: items, p_reason: reason }, 'The difference could not be removed.',
)
export const undoAdjustment = (id) => call('undo_ar_adjustment', { p_adjustment_id: id }, 'The difference could not be put back.')
export const setChangeOrder = (id, { treatment, phaseId }) => call(
  'set_ar_change_order',
  { p_change_order_id: id, p_treatment: treatment, p_phase_id: phaseId },
  'The Extra / CO could not be saved.',
)
