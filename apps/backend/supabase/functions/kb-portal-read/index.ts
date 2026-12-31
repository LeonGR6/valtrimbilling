// KB Orders: reads the KB Home trade partner portal and saves its orders in Valtrim (migration 20270108136700).
// READ ONLY for KB Home: what may be asked of the portal is the closed list of _shared/kbPortal.ts. It cannot
// open an order or press Request Change.
//
// POST body: { division: '3020' | '3022', community?: '18115', since?: ISO moment }
//
//   signed-in Admin          a read by hand: every community with a Job, or only `community`. `since` is the
//                            moment the read by hand began, to go on with the parts that are left.
//   x-cron-secret header     the schedule: the communities that are due. No community, no since.
//
// It answers 202 { runId, since } at once and reads in the background, one part per call (_shared/kbPortalRead.ts).
// The page follows valtrim.kb_portal_runs. After a scheduled read it sends the email with what is new, when an Admin
// turned the emails on (_shared/kbPortalNotice.ts, migration 20270108136900).
//
// Secrets: KB_PORTAL_<division>_VENDOR_ID, KB_PORTAL_<division>_PASSWORD, KB_PORTAL_CRON_SECRET.
//
// Trust boundary: verify_jwt is off so the database can call it. The run is opened first, with the caller's own
// JWT (the database lets only an active Admin through) or, after the cron secret matched, with the service role.
// Only then is the portal contacted. The orders are saved with the service role. Credentials, pages and orders
// are never logged; failures are logged by code only.

import { handlePreflight, json } from '../_shared/cors.ts'
import { cronSecretMatches } from '../_shared/cronSecret.ts'
import { type KbLayout, KbPortal, KbPortalError } from '../_shared/kbPortal.ts'
import { noticeAfterRead, noticeAppUrl } from '../_shared/kbPortalNotice.ts'
import { readPart, type ReadStore, RefusedOrders } from '../_shared/kbPortalRead.ts'
import { serviceClient, userClient } from '../_shared/supabase.ts'

const DIVISIONS = ['3020', '3022']

type Client = ReturnType<typeof serviceClient>

function databaseStore(client: Client, runId: number): ReadStore {
  const call = async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await client.rpc(name, { p_run_id: runId, ...args })
    if (error) {
      // The one refusal that is about the orders themselves (too many gone at once): the community keeps the reason.
      if (error.code === 'P0001') throw new RefusedOrders(error.message)
      console.error(`kb-portal-read ${name} failed:`, error.code ?? 'unknown')
      throw new Error('The orders could not be saved.')
    }
    return data
  }
  return {
    saveCommunities: (communities) => call('save_kb_portal_communities', { p_communities: communities }),
    saveOrders: async (communityId, orders) => {
      await call('save_kb_portal_orders', { p_community_id: communityId, p_orders: orders })
    },
    failCommunity: async (communityId, code, message) => {
      await call('fail_kb_portal_community', { p_community_id: communityId, p_code: code, p_error: message })
    },
    saveSample: async ({ columns, rows }) => {
      await call('save_kb_portal_page_sample', { p_columns: columns, p_rows: rows })
    },
  }
}

async function read(runId: number, division: string, layouts: KbLayout[]) {
  const client = serviceClient()
  const finish = async (code: string | null, message: string | null) => {
    const { error } = await client.rpc('finish_kb_portal_run', { p_run_id: runId, p_error_code: code, p_error: message })
    if (error) console.error('kb-portal-read finish failed:', error.code ?? 'unknown')
  }

  const vendorId = Deno.env.get(`KB_PORTAL_${division}_VENDOR_ID`)?.trim()
  const password = Deno.env.get(`KB_PORTAL_${division}_PASSWORD`)
  if (!vendorId || !password) return await finish('NOT_SET_UP', `The KB Home sign-in of division ${division} is not set up.`)

  try {
    await readPart(new KbPortal({ layouts }), databaseStore(client, runId), { division, vendorId, password })
    await finish(null, null)
  } catch (error) {
    if (error instanceof KbPortalError) {
      console.error('kb-portal-read failed:', division, error.code)
      return await finish(error.code, error.message)
    }
    console.error('kb-portal-read failed:', division, error instanceof Error ? error.name : 'unknown')
    await finish('INTERNAL', 'The read stopped by an unexpected error. What was read before it is saved.')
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
  const division = String(body?.division ?? '')
  const community = body?.community == null ? null : String(body.community)
  const since = body?.since == null ? null : new Date(String(body.since))
  if (!DIVISIONS.includes(division) || (community !== null && !/^\d{1,10}$/.test(community)) || (since && Number.isNaN(since.getTime()))) {
    return json({ error: 'Send the KB Home division to read.' }, 400)
  }

  const caller = scheduled ? serviceClient() : userClient(req) as unknown as Client
  const { data: run, error } = await caller.rpc('begin_kb_portal_run', {
    p_division: division,
    p_community_id: scheduled ? null : community,
    p_since: scheduled ? null : since?.toISOString() ?? null,
  })
  if (error) {
    if (error.code === '42501') return json({ error: 'Only an active administrator can read KB Home.' }, 403)
    if (error.code === '55P03') return json({ error: error.message }, 409)
    if (error.code === '22023') return json({ error: error.message }, 400)
    console.error('kb-portal-read begin failed:', error.code ?? 'unknown')
    return json({ error: 'The read could not start. Try again.' }, 500)
  }

  const work = read(run.runId, division, run.layouts ?? []).then(async () => {
    if (scheduled) await noticeAfterRead(run.runId, { client: serviceClient(), appUrl: noticeAppUrl() })
  })
  if (typeof EdgeRuntime === 'undefined') await work
  else EdgeRuntime.waitUntil(work)
  return json({ runId: run.runId, since: run.since }, 202)
})
