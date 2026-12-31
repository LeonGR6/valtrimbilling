// Reads the files of a check with AI and saves what is printed on them (valtrim.save_ar_check_reading).
//
// POST body: { check_id: number }
//
// It applies nothing: the page proposes what the check pays and a person confirms it.
//
// Trust boundary: the caller's JWT and role are checked first (ADMIN, ACCOUNTING) and the check is read with the
// caller's own permissions (RLS). Only then does the function act as the system: it downloads the private files and
// saves the reading with the service role. Nothing from the check is logged; errors are logged by class and code only.
// GEMINI_API_KEY is needed; AR_CHECK_GEMINI_MODEL chooses another model.

import { saveAiUsage, usageCollector } from '../_shared/aiUsage.ts'
import { hasAnyRole, ROLE_COLUMNS } from '../_shared/appRoles.ts'
import { ArCheckReadError, type CheckFile, readChecksWithAi } from '../_shared/arCheckRead.ts'
import { handlePreflight, json } from '../_shared/cors.ts'
import { serviceClient, userClient } from '../_shared/supabase.ts'

const ALLOWED_ROLES = ['ADMIN', 'ACCOUNTING']
// Inside one request to the AI, which takes about 20 MB once encoded.
const MAX_TOTAL_BYTES = 14 * 1024 * 1024

function failure(error: unknown) {
  if (error instanceof ArCheckReadError) return { status: 422, message: error.message }
  const code = (error as { code?: unknown })?.code
  if (code === '55P03') return { status: 409, message: (error as Error).message }
  if (code === '22023') return { status: 422, message: (error as Error).message }
  if (code === 'P0002') return { status: 404, message: 'The check is no longer available.' }
  console.error('ar-check-read failed:', (error as Error)?.name ?? 'Error', typeof code === 'string' ? code : '')
  return { status: 500, message: 'The check could not be read. Try again, or type it in by hand.' }
}

Deno.serve(async (req) => {
  const preflight = handlePreflight(req)
  if (preflight) return preflight
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)
  const body = await req.json().catch(() => null) as { check_id?: unknown } | null
  const checkId = Number(body?.check_id)
  if (!Number.isSafeInteger(checkId) || checkId < 1) return json({ error: 'Send the check_id of a check.' }, 400)

  const caller = userClient(req)
  const { data: { user }, error: authError } = await caller.auth.getUser()
  if (authError || !user) return json({ error: 'Sign in again.' }, 401)
  const { data: profile, error: profileError } = await caller
    .from('app_users').select(`${ROLE_COLUMNS}, is_active`).eq('id', user.id).maybeSingle()
  if (profileError) return json({ error: 'Your role could not be checked. Try again.' }, 500)
  if (!profile?.is_active || !hasAnyRole(profile, ALLOWED_ROLES)) {
    return json({ error: 'You do not have permission to read checks.' }, 403)
  }
  const apiKey = Deno.env.get('GEMINI_API_KEY')?.trim() ?? ''
  if (!apiKey) return json({ error: 'Reading checks with AI is not set up (GEMINI_API_KEY is missing). Type it in by hand.' }, 503)
  const { data: files, error: filesError } = await caller
    .from('ar_check_files').select('storage_path, original_name, mime_type, size_bytes').eq('check_id', checkId).order('id')
  if (filesError) return json({ error: 'The files of the check could not be found. Try again.' }, 500)
  if (!files?.length) return json({ error: 'The check has no file to read.' }, 404)

  const db = serviceClient()
  const { error: claimError } = await db.rpc('claim_ar_check_read', { p_check_id: checkId })
  if (claimError) {
    const result = failure(claimError)
    return json({ error: result.message }, result.status)
  }

  const usage = usageCollector()
  try {
    if (files.reduce((total, file) => total + Number(file.size_bytes), 0) > MAX_TOTAL_BYTES) {
      throw new ArCheckReadError('The files are too large for the AI (14 MB in all). Type the check in by hand, or upload a smaller scan.')
    }
    const contents: CheckFile[] = []
    for (const file of files) {
      const { data: blob, error } = await db.storage.from('ar-checks').download(file.storage_path)
      if (error || !blob) throw new ArCheckReadError('A file of the check could not be opened.')
      contents.push({ name: file.original_name, mimeType: file.mime_type, bytes: new Uint8Array(await blob.arrayBuffer()) })
    }
    const { checks, model } = await readChecksWithAi(contents, {
      apiKey, model: Deno.env.get('AR_CHECK_GEMINI_MODEL') ?? undefined, onUsage: usage.sink,
    })
    const { data: ids, error: saveError } = await db.rpc('save_ar_check_reading', { p_check_id: checkId, p_checks: checks, p_model: model })
    if (saveError) throw saveError
    return json({ check_ids: ids })
  } catch (error) {
    const result = failure(error)
    await db.rpc('fail_ar_check_read', { p_check_id: checkId, p_error: result.message })
    return json({ error: result.message }, result.status)
  } finally {
    await saveAiUsage(caller, 'ar_checks', usage.events)
  }
})
