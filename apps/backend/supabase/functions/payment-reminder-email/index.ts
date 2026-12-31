// Reminds a Builder of its overdue invoices: it gives the overdue invoices and the email to review (preview) and
// sends it (send). Nothing is sent on its own.
//
// POST body: {
//   action: 'preview' | 'send',
//   builderId: number,
//   invoices?: [{ packageId, balanceCents }],            // send only: the ones left in, as the person saw them
//   recipientEmails?, subject?, message?, confirmedExternalRecipients?, requestId?   // send only
// }
//
// What is overdue is always read here, from QuickBooks' last reading of each invoice: the browser only says which of
// them go in. If one was paid or changed since the preview, nothing is sent (409 CHANGED). An address that is not the
// Builder's nor the company's needs its own confirmation (409 EXTERNAL_RECIPIENTS) and is told to the Admins, as with
// the Package emails. Each reminder is recorded in payment_reminder_emails.
//
// It leaves from the company Microsoft 365 mailbox (companyMailbox.ts; PAYMENT_REMINDER_MAILBOX can name another one).

import { hasAnyRole, ROLE_COLUMNS } from '../_shared/appRoles.ts'
import { companyMailbox, sendFromCompanyMailbox } from '../_shared/companyMailbox.ts'
import { handlePreflight, json } from '../_shared/cors.ts'
import { recipientEmails, requiredPositiveId } from '../_shared/optionsEmailRequestParsing.ts'
import {
  addressesIn,
  externalRecipients,
  externalRecipientsConfirmed,
} from '../_shared/packageSubmissionRecipients.ts'
import { adminEmails, knownRecipientTexts } from '../_shared/packageSubmissionStore.ts'
import {
  oldestCheck,
  type OpenInvoiceRow,
  overdueInvoices,
  ReminderChangedError,
  renderReminderEmail,
  renderReminderExternalNotice,
  reviewedInvoices,
  suggestedRecipients,
  totalCents,
} from '../_shared/paymentReminder.ts'
import { californiaToday } from '../_shared/purchasingDates.ts'
import { serviceClient, userClient } from '../_shared/supabase.ts'

type Caller = ReturnType<typeof userClient>

interface RequestBody {
  action?: string
  builderId?: string | number
  invoices?: unknown
  recipientEmails?: unknown
  subject?: string
  message?: string
  confirmedExternalRecipients?: unknown
  requestId?: string
}

const REMINDER_ROLES = ['ADMIN', 'ACCOUNTING']

function safeError(error: unknown) {
  return error instanceof Error ? error.message.slice(0, 1000) : 'The payment reminder failed.'
}

function requestId(value: unknown) {
  const normalized = String(value ?? '').trim()
  if (!/^[A-Za-z0-9_-]{8,100}$/u.test(normalized)) {
    throw new Error('The email request identifier is invalid. Open the reminder again.')
  }
  return normalized
}

async function authorizeUser(req: Request) {
  const caller = userClient(req)
  const { data: { user }, error: authError } = await caller.auth.getUser()
  if (authError || !user) return null

  const { data: profile, error } = await caller
    .from('app_users')
    .select(`name, ${ROLE_COLUMNS}, is_active`)
    .eq('id', user.id)
    .maybeSingle()
  if (error) throw error
  if (!profile?.is_active || !hasAnyRole(profile, REMINDER_ROLES)) return null
  return { caller, userId: user.id, userName: String(profile.name ?? user.email ?? '') }
}

const cents = (value: unknown) => Math.round(Number(value) * 100)

/** The Builder's open invoices in QuickBooks Production, read like the A/R screen does. */
async function loadOpenInvoices(caller: Caller, builderId: number): Promise<OpenInvoiceRow[]> {
  const { data: rows, error } = await caller
    .from('draw_packages')
    .select(
      'id, job_id, quickbooks_reference, quickbooks_invoice_syncs!inner('
        + 'qbo_doc_number, qbo_invoice_date, qbo_due_date, qbo_total, total_amount, '
        + 'qbo_balance, qbo_state, qbo_state_checked_at)',
    )
    .eq('builder_id', builderId)
    .eq('quickbooks_status', 'CREATED')
    .eq('quickbooks_environment', 'production')
    .neq('status', 'VOIDED')
    .eq('quickbooks_invoice_syncs.status', 'CREATED')
    .gt('quickbooks_invoice_syncs.qbo_balance', 0)
    .order('id')
    .limit(1000)
  if (error) throw error

  // deno-lint-ignore no-explicit-any
  const packages = (rows ?? []) as any[]
  const { data: jobs, error: jobsError } = await caller
    .from('jobs')
    .select('id, code, community')
    .in('id', [...new Set(packages.map((row) => row.job_id))])
  if (jobsError) throw jobsError
  const jobById = new Map((jobs ?? []).map((job) => [String(job.id), job]))

  return packages.map((row) => {
    const embedded = row.quickbooks_invoice_syncs
    const sync = Array.isArray(embedded) ? embedded[0] : embedded
    const job = jobById.get(String(row.job_id))
    const original = sync.qbo_total ?? sync.total_amount
    return {
      packageId: Number(row.id),
      invoiceNumber: sync.qbo_doc_number ?? row.quickbooks_reference ?? null,
      jobCode: String(job?.code ?? ''),
      community: String(job?.community ?? ''),
      invoiceDate: sync.qbo_invoice_date ?? null,
      dueDate: sync.qbo_due_date ?? null,
      originalCents: original == null ? null : cents(original),
      balanceCents: cents(sync.qbo_balance),
      state: sync.qbo_state ?? null,
      checkedAt: sync.qbo_state_checked_at ?? null,
    }
  })
}

async function loadRecipients(caller: Caller, builderId: number, builderEmail: string | null) {
  const { data: setups, error: setupsError } = await caller
    .from('billing_setups').select('id').eq('builder_id', builderId)
  if (setupsError) throw setupsError
  const [contacts, versions] = await Promise.all([
    caller.from('builder_contacts').select('email')
      .eq('builder_id', builderId).eq('is_active', true).eq('type', 'AP_CONTACT').order('id'),
    caller.from('billing_setup_versions').select('submission_destination')
      .eq('status', 'ACTIVE').in('setup_id', (setups ?? []).map(({ id }) => id)),
  ])
  for (const result of [contacts, versions]) if (result.error) throw result.error
  return suggestedRecipients({
    apContacts: (contacts.data ?? []).map(({ email }) => email),
    setupDestinations: (versions.data ?? []).map((row) => row.submission_destination),
    builderEmail,
  })
}

Deno.serve(async (req: Request) => {
  const preflight = handlePreflight(req)
  if (preflight) return preflight
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)

  try {
    const auth = await authorizeUser(req)
    if (!auth) return json({ error: 'Sign in with an Admin or Accounting role first.' }, 401)

    const body = await req.json().catch(() => ({})) as RequestBody
    const action = body.action ?? 'preview'
    if (!['preview', 'send'].includes(action)) return json({ error: 'Select a supported email action.' }, 400)

    const builderId = Number(requiredPositiveId(body.builderId, 'Builder'))
    const { data: builder, error: builderError } = await auth.caller
      .from('builders').select('name, contact_email').eq('id', builderId).maybeSingle()
    if (builderError) throw builderError
    if (!builder) throw new Error('The Builder is no longer available.')

    const mailbox = companyMailbox('PAYMENT_REMINDER_MAILBOX')

    if (action === 'preview') {
      const [open, recipients, last] = await Promise.all([
        loadOpenInvoices(auth.caller, builderId),
        loadRecipients(auth.caller, builderId, builder.contact_email),
        auth.caller.from('payment_reminder_emails')
          .select('sent_at, recipients, total_balance')
          .eq('builder_id', builderId).order('sent_at', { ascending: false }).limit(1).maybeSingle(),
      ])
      if (last.error) throw last.error
      const overdue = overdueInvoices(open, californiaToday())
      const rendered = renderReminderEmail(overdue, { senderName: auth.userName })
      return json({
        preview: true,
        builder: { id: builderId, name: builder.name },
        invoices: overdue,
        checkedAt: oldestCheck(overdue),
        recipients: recipients.emails,
        recipientsSource: recipients.source,
        subject: rendered.subject,
        message: rendered.message,
        sentFrom: mailbox,
        lastReminder: last.data
          ? {
            sentAt: last.data.sent_at,
            recipients: last.data.recipients,
            totalBalance: Number(last.data.total_balance),
          }
          : null,
      })
    }

    // --- send ---
    const admin = serviceClient()
    const reference = `payment-reminder-${builderId}-${requestId(body.requestId)}`

    // Microsoft has no idempotency key: the same request sent again (its answer was lost) finds its record.
    const { data: earlier, error: earlierError } = await admin
      .from('payment_reminder_emails')
      .select('sent_at, recipients, subject')
      .eq('provider_message_id', `microsoft:${reference}`)
      .maybeSingle()
    if (earlierError) throw earlierError
    if (earlier) {
      return json({
        sent: true,
        alreadySent: true,
        recorded: true,
        sentAt: earlier.sent_at,
        recipients: earlier.recipients,
        subject: earlier.subject,
        adminsNotified: null,
      })
    }

    const recipients = recipientEmails(body.recipientEmails)
    const invoices = reviewedInvoices(
      overdueInvoices(await loadOpenInvoices(auth.caller, builderId), californiaToday()),
      body.invoices,
    )
    const rendered = renderReminderEmail(invoices, {
      senderName: auth.userName,
      subject: body.subject,
      message: body.message,
    })

    const known = addressesIn(
      await knownRecipientTexts(auth.caller, admin, { builderId, setupVersionId: null }),
    )
    const external = externalRecipients(recipients, known)
    if (!externalRecipientsConfirmed(external, body.confirmedExternalRecipients)) {
      return json({
        code: 'EXTERNAL_RECIPIENTS',
        error: "Confirm the addresses that are not in the Builder's setup or contacts.",
        externalRecipients: external,
      }, 409)
    }

    const providerMessageId = await sendFromCompanyMailbox({
      mailbox,
      to: recipients,
      subject: rendered.subject,
      html: rendered.html,
      reference,
    })

    // The email is out: what fails from here is told to the person, never undone.
    const sentAt = new Date().toISOString()
    const { data: record, error: recordError } = await admin
      .from('payment_reminder_emails')
      .insert({
        builder_id: builderId,
        invoices: invoices.map(({ packageId, invoiceNumber, dueDate, daysPastDue, balanceCents }) => ({
          packageId,
          invoiceNumber,
          dueDate,
          daysPastDue,
          balance: balanceCents / 100,
        })),
        total_balance: totalCents(invoices) / 100,
        recipients,
        external_recipients: external,
        subject: rendered.subject,
        provider_message_id: providerMessageId,
        sent_by: auth.userId,
        sent_at: sentAt,
      })
      .select('id')
      .single()
    if (recordError) console.error('The payment reminder was sent but not recorded:', recordError)

    let adminsNotified: boolean | null = null
    if (external.length > 0) {
      try {
        const notice = renderReminderExternalNotice({
          builderName: String(builder.name),
          external,
          recipients,
          sentBy: auth.userName,
          mailbox,
          subject: rendered.subject,
          total: totalCents(invoices),
        })
        await sendFromCompanyMailbox({
          mailbox,
          to: await adminEmails(admin),
          subject: notice.subject,
          html: notice.html,
          reference: `${reference}-notice`,
        })
        adminsNotified = true
      } catch (noticeError) {
        adminsNotified = false
        console.error('The Admins were not told about external recipients:', (noticeError as Error)?.message)
      }
      if (adminsNotified && record) {
        const { error } = await admin.from('payment_reminder_emails')
          .update({ admins_notified_at: new Date().toISOString() }).eq('id', record.id)
        if (error) console.error('The notice was sent but not recorded:', error)
      }
    }

    return json({
      sent: true,
      recorded: !recordError,
      sentAt,
      recipients,
      subject: rendered.subject,
      // Null when every address was known.
      adminsNotified,
    })
  } catch (error) {
    if (error instanceof ReminderChangedError) return json({ code: 'CHANGED', error: error.message }, 409)
    console.error('Payment reminder failed:', error)
    return json({ error: safeError(error) }, 400)
  }
})
