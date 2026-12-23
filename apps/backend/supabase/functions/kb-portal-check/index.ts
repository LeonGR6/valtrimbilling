// Connection test with the KB Home trade partner portal. It SAVES NOTHING, in Valtrim or in KB Home.
//
// POST body: { division: '3022' | '3020', community: 'Sample Oaks' }. Signs in to that division, reads the
// Work Orders of the community and answers { division, community, pages, ms, totalCents, orders }.
//
// It is here to find out whether the portal lets a Supabase function in without a browser. What it may ask the
// portal for is the closed list of _shared/kbPortal.ts: it cannot open an order or press Request Change.
//
// Secrets: KB_PORTAL_<division>_VENDOR_ID and KB_PORTAL_<division>_PASSWORD (each KB Home division has its own
// sign-in), and KB_PORTAL_CHECK_SECRET.
//
// Trust boundary: verify_jwt is off; nothing runs before x-check-secret matches KB_PORTAL_CHECK_SECRET. The
// database is not used. Credentials, pages and orders are never logged; failures are logged by code only.

import { handlePreflight, json } from '../_shared/cors.ts'
import { cronSecretMatches } from '../_shared/cronSecret.ts'
import { KbPortal, KbPortalError } from '../_shared/kbPortal.ts'

const DIVISIONS = ['3020', '3022']

const STATUS: Partial<Record<KbPortalError['code'], number>> = { COMMUNITY_NOT_FOUND: 404, NOT_ALLOWED: 500 }

const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

Deno.serve(async (req) => {
  const preflight = handlePreflight(req)
  if (preflight) return preflight
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)
  if (!(await cronSecretMatches(Deno.env.get('KB_PORTAL_CHECK_SECRET'), req.headers.get('x-check-secret')))) {
    return json({ error: 'Not allowed.' }, 401)
  }

  const body = await req.json().catch(() => null)
  const division = String(body?.division ?? '')
  const community = typeof body?.community === 'string' ? plain(body.community) : ''
  if (!DIVISIONS.includes(division) || !community) return json({ error: 'Send the division (3020 or 3022) and the community.' }, 400)

  const vendorId = Deno.env.get(`KB_PORTAL_${division}_VENDOR_ID`)?.trim()
  const password = Deno.env.get(`KB_PORTAL_${division}_PASSWORD`)
  if (!vendorId || !password) return json({ error: `The KB Home sign-in of division ${division} is not set up.` }, 503)

  const startedAt = Date.now()
  let step = 'SIGN_IN'
  try {
    const portal = new KbPortal()
    await portal.signIn(vendorId, password)

    step = 'SEARCH'
    const search = await portal.openSearch()
    if (search.division.code !== division) {
      throw new KbPortalError('WRONG_DIVISION', `This sign-in opens division ${search.division.code}, not ${division}.`)
    }
    const found = search.communities.filter(({ name }) => plain(name).startsWith(community))
    if (found.length !== 1) {
      return json({ code: 'COMMUNITY_NOT_FOUND', error: `${found.length} communities start with that name.`, found }, 404)
    }

    step = 'READ'
    const { orders, pages } = await portal.orders(found[0].id, ['Work Order'])
    return json({
      division: search.division,
      community: found[0],
      pages,
      ms: Date.now() - startedAt,
      totalCents: orders.reduce((sum, { amountCents }) => sum + amountCents, 0),
      orders,
    })
  } catch (error) {
    if (error instanceof KbPortalError) {
      console.error('kb-portal-check failed:', step, error.code)
      return json({ code: error.code, step, error: error.message, ms: Date.now() - startedAt }, STATUS[error.code] ?? 502)
    }
    console.error('kb-portal-check failed:', step, (error as Error)?.name ?? 'Error')
    return json({ code: 'INTERNAL', step, error: 'The test stopped by an unexpected error.' }, 500)
  }
})
