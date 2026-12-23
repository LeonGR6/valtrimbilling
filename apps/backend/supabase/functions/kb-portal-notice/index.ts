// KB Orders by email, for the page: how the email looks, and a test copy.
//
// POST { action }
//   preview  the email with everything open now, as { subject, html }. Sends nothing.
//   test     sends that email to the caller alone, "[TEST]" in the subject. Answers { status, recipients, error }.
//
// The real emails go out from kb-portal-read after a scheduled read. Trust boundary: both actions run with the
// caller's own JWT and the database lets only an active Admin through; it also says where the test goes. The service
// role only records how the test ended.
//
// Secrets: the MS365 ones and PACKAGE_SUBMISSION_MAILBOX (or KB_PORTAL_NOTICE_MAILBOX), as the app's other emails;
// FOLLOW_UP_PUBLIC_APP_URL (or KB_PORTAL_APP_URL) for the links.

import { handlePreflight, json } from '../_shared/cors.ts'
import { type BegunNotice, buildKbNotice, noticeAppUrl, type NoticeContent, sendKbNotice } from '../_shared/kbPortalNotice.ts'
import { serviceClient, userClient } from '../_shared/supabase.ts'

Deno.serve(async (req) => {
  const preflight = handlePreflight(req)
  if (preflight) return preflight
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)

  const caller = userClient(req)
  const { data: { user }, error: authError } = await caller.auth.getUser()
  if (authError || !user) return json({ error: 'Sign in again.' }, 401)

  const action = (await req.json().catch(() => null))?.action
  if (action !== 'preview' && action !== 'test') return json({ error: 'Choose preview or test.' }, 400)

  const { data, error } = await caller.rpc(action === 'preview' ? 'kb_portal_notice_preview' : 'begin_kb_portal_notice_test')
  if (error) {
    if (error.code === '42501') return json({ error: 'Only an active administrator can use KB Orders.' }, 403)
    if (error.code === '22023') return json({ error: error.message }, 400)
    console.error('kb-portal-notice failed:', error.code ?? 'unknown')
    return json({ error: 'The email could not be prepared. Try again.' }, 500)
  }
  if (action === 'preview') return json(buildKbNotice(data as NoticeContent, { appUrl: noticeAppUrl() }))

  const outcome = await sendKbNotice(data as BegunNotice, { client: serviceClient(), appUrl: noticeAppUrl() }, true)
  return json(outcome, outcome.status === 'FAILED' ? 502 : 200)
})
