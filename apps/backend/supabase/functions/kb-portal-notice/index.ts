// KB Orders by email, for the page: how the email looks.
//
// POST { action: 'preview' }   the email with everything open now, as { subject, html }. Sends nothing.
//
// The real emails go out from kb-portal-read after a scheduled read. Trust boundary: it runs with the caller's own JWT
// and the database lets only an active Admin through.
//
// Secrets: FOLLOW_UP_PUBLIC_APP_URL (or KB_PORTAL_APP_URL) for the links.

import { handlePreflight, json } from '../_shared/cors.ts'
import { buildKbNotice, noticeAppUrl, type NoticeContent } from '../_shared/kbPortalNotice.ts'
import { userClient } from '../_shared/supabase.ts'

Deno.serve(async (req) => {
  const preflight = handlePreflight(req)
  if (preflight) return preflight
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)

  const caller = userClient(req)
  const { data: { user }, error: authError } = await caller.auth.getUser()
  if (authError || !user) return json({ error: 'Sign in again.' }, 401)

  const action = (await req.json().catch(() => null))?.action
  if (action !== 'preview') return json({ error: 'Only the preview is available.' }, 400)

  const { data, error } = await caller.rpc('kb_portal_notice_preview')
  if (error) {
    if (error.code === '42501') return json({ error: 'Only an active administrator can use KB Orders.' }, 403)
    console.error('kb-portal-notice failed:', error.code ?? 'unknown')
    return json({ error: 'The email could not be prepared. Try again.' }, 500)
  }
  return json(buildKbNotice(data as NoticeContent, { appUrl: noticeAppUrl() }))
})
