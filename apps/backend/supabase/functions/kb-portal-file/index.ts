// KB Orders: downloads the PDF of KB Home orders and saves it with what it says (migration 20270108137200).
// READ ONLY for KB Home: what may be asked of the portal is the closed list of _shared/kbPortal.ts. It sees the PDF of
// an order; it cannot press Request Change, nor confirm to KB Home that an order was readable.
//
// POST body, with a signed-in Admin (it answers when the PDFs are saved):
//   { orderNumber }   the PDF of that order
//   { reread: true, after? }  reads again the saved PDFs that could not be read well. KB Home is not contacted. Answers
//                     { read, last, more }: call it again with `after: last` while `more` is true.
//   { division }      the next PDFs of the orders with the Options of each Lot. Call it again while `more` is true.
// With the x-cron-secret header: { division }, the same in the background (it answers 202 at once).
//
// Answers { saved, failed, more }. Secrets: the ones of kb-portal-read.
//
// Trust boundary: verify_jwt is off so the database can call it. The download is opened first, with the caller's own JWT
// (the database lets only an active Admin through) or, after the cron secret matched, with the service role. Only then is
// the portal contacted. Credentials, pages and orders are never logged; failures are logged by code only.

import { handlePreflight, json } from '../_shared/cors.ts'
import { cronSecretMatches } from '../_shared/cronSecret.ts'
import { type KbLayout, KbPortal, KbPortalError } from '../_shared/kbPortal.ts'
import { downloadFiles, type FilesStore, rereadFiles, type SavedFile, type WantedOrder } from '../_shared/kbPortalFiles.ts'
import { readReleasePdf } from '../_shared/releasePdf.ts'
import { serviceClient, userClient } from '../_shared/supabase.ts'

const DIVISIONS = ['3020', '3022']
const BUCKET = 'kb-portal-orders'
const MAX_PDF_PAGES = 30

type Client = ReturnType<typeof serviceClient>
interface Run {
  runId: number | null
  division: string
  orders: WantedOrder[]
  layouts?: KbLayout[]
}

const sha256 = async (bytes: Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice()))].map((byte) => byte.toString(16).padStart(2, '0')).join('')

function databaseStore(client: Client, run: Run, count: { saved: number; failed: number }): FilesStore {
  const call = async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await client.rpc(name, { p_run_id: run.runId, ...args })
    if (!error) return data
    console.error(`kb-portal-file ${name} failed:`, error.code ?? 'unknown')
    throw new Error('The PDF could not be registered.')
  }
  return {
    save: async (orderNumber, file) => {
      const path = `${run.division}/${orderNumber}/${crypto.randomUUID()}.pdf`
      const bucket = client.storage.from(BUCKET)
      const { error } = await bucket.upload(path, file.pdf, { contentType: 'application/pdf' })
      if (error) {
        console.error('kb-portal-file upload failed:', error.name)
        throw new Error('The PDF could not be saved.')
      }
      let kept = false
      try {
        kept = (await call('save_kb_portal_file', {
          p_order_number: orderNumber, p_path: path, p_sha256: await sha256(file.pdf), p_size: file.pdf.length, p_pages: file.pages,
          p_status: file.status, p_content: file.order, p_problems: file.problems,
        })).kept
      } finally {
        // Not registered, or the same as the one there was.
        if (!kept) await bucket.remove([path])
      }
      count.saved += 1
    },
    fail: async (orderNumber, code, message) => {
      await call('fail_kb_portal_file', { p_order_number: orderNumber, p_code: code, p_error: message })
      count.failed += 1
    },
  }
}

/** Downloads the orders of the run. Answers what went wrong for all of them, in words, or null. */
async function download(run: Run, count: { saved: number; failed: number }): Promise<string | null> {
  const client = serviceClient()
  const finish = async (code: string | null, message: string | null) => {
    const { error } = await client.rpc('finish_kb_portal_files', { p_run_id: run.runId, p_error_code: code, p_error: message })
    if (error) console.error('kb-portal-file finish failed:', error.code ?? 'unknown')
    return message
  }
  const vendorId = Deno.env.get(`KB_PORTAL_${run.division}_VENDOR_ID`)?.trim()
  const password = Deno.env.get(`KB_PORTAL_${run.division}_PASSWORD`)
  if (!vendorId || !password) return await finish('NOT_SET_UP', `The KB Home sign-in of division ${run.division} is not set up.`)
  try {
    await downloadFiles(
      new KbPortal({ layouts: run.layouts ?? [] }),
      databaseStore(client, run, count),
      readPdf,
      { division: run.division, vendorId, password },
      run.orders,
    )
    return await finish(null, null)
  } catch (error) {
    if (error instanceof KbPortalError) {
      console.error('kb-portal-file failed:', run.division, error.code)
      return await finish(error.code, error.message)
    }
    console.error('kb-portal-file failed:', run.division, error instanceof Error ? error.name : 'unknown')
    return await finish('INTERNAL', 'The download stopped by an unexpected error. The PDFs before it are saved.')
  }
}

const readPdf = (pdf: Uint8Array) => readReleasePdf(pdf.slice(), { maxContentPages: MAX_PDF_PAGES })

async function reread(caller: Client, after: number) {
  // With the caller's own JWT: the database answers only an active Admin.
  const { data, error } = await caller.rpc('kb_portal_files_to_reread', { p_after: after })
  if (error) {
    if (error.code === '42501') return json({ error: 'Only an active administrator can read the PDFs again.' }, 403)
    console.error('kb-portal-file reread list failed:', error.code ?? 'unknown')
    return json({ error: 'The PDFs could not be read again. Try again.' }, 500)
  }
  const files = data as SavedFile[]
  const service = serviceClient()
  try {
    const read = await rereadFiles(
      files,
      async (path) => {
        const { data: blob, error: missing } = await service.storage.from(BUCKET).download(path)
        if (missing || !blob) throw new Error('The saved PDF could not be loaded.')
        return new Uint8Array(await blob.arrayBuffer())
      },
      async (fileId, file) => {
        const { error: refused } = await service.rpc('reread_kb_portal_file', {
          p_file_id: fileId, p_status: file.status, p_content: file.order, p_problems: file.problems,
        })
        if (refused) throw new Error('The PDF could not be registered.')
      },
      readPdf,
    )
    return json({ read, last: files.at(-1)?.fileId ?? after, more: files.length === 25 })
  } catch (failure) {
    console.error('kb-portal-file reread failed:', failure instanceof Error ? failure.name : 'unknown')
    return json({ error: 'The PDFs could not be read again. Try again.' }, 500)
  }
}

declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void } | undefined

Deno.serve(async (req) => {
  const preflight = handlePreflight(req)
  if (preflight) return preflight
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)

  const scheduled = await cronSecretMatches(Deno.env.get('KB_PORTAL_CRON_SECRET'), req.headers.get('x-cron-secret'))
  if (!scheduled) {
    const { data: { user }, error } = await userClient(req).auth.getUser()
    if (error || !user) return json({ error: 'Sign in again.' }, 401)
  }

  const body = await req.json().catch(() => null)
  if (body?.reread === true && !scheduled) {
    const after = Number(body.after ?? 0)
    return await reread(userClient(req) as unknown as Client, Number.isSafeInteger(after) && after > 0 ? after : 0)
  }
  const orderNumber = body?.orderNumber == null || scheduled ? null : String(body.orderNumber)
  const division = String(body?.division ?? '')
  if (orderNumber === null ? !DIVISIONS.includes(division) : !/^\d{1,20}$/.test(orderNumber)) {
    return json({ error: 'Send the KB Home order, or the division.' }, 400)
  }

  const caller = scheduled ? serviceClient() : userClient(req) as unknown as Client
  const { data, error } = await caller.rpc('begin_kb_portal_files', {
    p_division: orderNumber === null ? division : null,
    p_order_number: orderNumber,
  })
  if (error) {
    if (error.code === '42501') return json({ error: 'Only an active administrator can download PDFs from KB Home.' }, 403)
    if (error.code === '55P03') return json({ error: error.message }, 409)
    if (error.code === '22023') return json({ error: error.message }, 400)
    console.error('kb-portal-file begin failed:', error.code ?? 'unknown')
    return json({ error: 'The download could not start. Try again.' }, 500)
  }
  const run = data as Run
  const count = { saved: 0, failed: 0 }
  if (run.runId === null) return json({ ...count, more: false })

  const work = download(run, count)
  if (scheduled) {
    if (typeof EdgeRuntime === 'undefined') await work
    else EdgeRuntime.waitUntil(work)
    return json({ runId: run.runId }, 202)
  }
  const problem = await work
  if (problem) return json({ error: problem, ...count }, 502)
  return json({ ...count, more: orderNumber === null })
})
