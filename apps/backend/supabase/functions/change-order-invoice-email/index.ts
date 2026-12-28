// The email with the approved Extras / COs nobody invoiced yet: every week, or when an Admin sends it.
//
// From pg_cron (private.dispatch_change_order_invoice_email): POST { emailId } with the single-use pass of that email
// in x-valtrim-scheduled-call. The database checks the pass and says what to send and to whom.
//
// From the page, with the caller's own JWT; the database lets only an active Admin through:
//   { action: 'preview' }   how the email looks now, as { subject, html }. Sends nothing.
//   { action: 'send', recipients: [email] }   sends it now to them. They must be of the company; the list is saved.
//
// verify_jwt is off because the database has no JWT to send. It leaves from the company mailbox (companyMailbox.ts;
// CHANGE_ORDER_INVOICE_MAILBOX can name another one). FOLLOW_UP_PUBLIC_APP_URL gives the links.

import { type BegunEmail, buildPendingEmail, type PendingContent, sendPendingEmail } from '../_shared/changeOrderInvoiceEmail.ts'
import { handlePreflight, json } from '../_shared/cors.ts'
import { serviceClient, userClient } from '../_shared/supabase.ts'

const PASS = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u

Deno.serve(async (req) => {
  const preflight = handlePreflight(req)
  if (preflight) return preflight
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)

  const body = await req.json().catch(() => null) as Record<string, unknown> | null
  const appUrl = Deno.env.get('FOLLOW_UP_PUBLIC_APP_URL') ?? null

  const pass = req.headers.get('x-valtrim-scheduled-call')?.trim().toLowerCase()
  if (pass) {
    const emailId = Number(body?.emailId)
    if (!PASS.test(pass) || !Number.isSafeInteger(emailId) || emailId < 1) {
      return json({ error: 'Only the scheduler can send this email.' }, 401)
    }
    const admin = serviceClient()
    const { data, error } = await admin.rpc('begin_change_order_invoice_email', { p_email_id: emailId, p_pass: pass })
    if (error) {
      console.error('The Extras / COs email could not start:', error.code ?? 'unknown')
      return json({ error: 'The email could not start.' }, 503)
    }
    if (!data) return json({ error: 'Only the scheduler can send this email.' }, 401)
    const outcome = await sendPendingEmail(data as BegunEmail, { client: admin, appUrl })
    // Neither the recipients nor the message are logged: they can name people.
    if (outcome.status !== 'SENT') console.error('The Extras / COs email ended as', outcome.status)
    return json({ status: outcome.status }, outcome.status === 'FAILED' ? 502 : 200)
  }

  const caller = userClient(req)
  const { data: { user }, error: authError } = await caller.auth.getUser()
  if (authError || !user) return json({ error: 'Sign in again.' }, 401)

  const action = body?.action
  if (action !== 'preview' && action !== 'send') return json({ error: 'Choose the preview or to send the email.' }, 400)
  const recipients = body?.recipients
  if (action === 'send' && !(Array.isArray(recipients) && recipients.every((item) => typeof item === 'string'))) {
    return json({ error: 'Add who receives the email first.' }, 400)
  }

  const { data, error } = action === 'preview'
    ? await caller.rpc('change_order_invoice_email_preview')
    : await caller.rpc('begin_change_order_invoice_email_now', { p_recipients: recipients })
  if (error) {
    if (error.code === '42501') return json({ error: 'Only an active administrator can manage this email.' }, 403)
    if (error.code === '22023') return json({ error: error.message }, 400)
    console.error('change-order-invoice-email failed:', error.code ?? 'unknown')
    return json({ error: 'The email could not be prepared. Try again.' }, 500)
  }
  if (action === 'preview') return json(buildPendingEmail(data as PendingContent, { appUrl }))

  const outcome = await sendPendingEmail(data as BegunEmail, { client: serviceClient(), appUrl })
  if (outcome.status === 'SENT') return json({ status: outcome.status, recipients: outcome.recipients })
  return json({
    error: outcome.status === 'UNCERTAIN'
      ? 'Microsoft did not confirm the email, so it may have been sent. Ask who receives it before sending it again.'
      : outcome.error ?? 'The email could not be sent.',
  }, 502)
})
