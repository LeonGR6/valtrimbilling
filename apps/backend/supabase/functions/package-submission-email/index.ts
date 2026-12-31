import {
  attachmentFileName,
  parseRecipients,
  type PackageSubmissionContext,
  pdfAttachment,
  renderPackageSubmissionEmail,
} from '../_shared/packageSubmissionEmail.ts'
import {
  collectPackageParts,
  describePackageParts,
  mergePackageParts,
  PackageDocumentsError,
  type PackageToSend,
  parsePackageSelection,
  sha256Hex,
} from '../_shared/packageSubmissionDocuments.ts'
import {
  addressesIn,
  externalRecipients,
  externalRecipientsConfirmed,
  renderExternalNotice,
} from '../_shared/packageSubmissionRecipients.ts'
import { adminEmails, knownRecipientTexts, packageDocumentStore } from '../_shared/packageSubmissionStore.ts'
import { sendPackageSubmissionWithMicrosoft } from '../_shared/packageSubmissionMicrosoft.ts'
import { sendFromCompanyMailbox } from '../_shared/companyMailbox.ts'
import { handlePreflight, json } from '../_shared/cors.ts'
import { serviceClient, userClient } from '../_shared/supabase.ts'

// Sends a Draw Package PDF to the Builder by email, for a Builder whose setup
// says "submit by email". It leaves from the company mailbox in
// PACKAGE_SUBMISSION_MAILBOX, through Microsoft 365, so replies go there too.
//
// The PDF is joined here from the documents saved on the Package; the browser only
// says which ones go in, with their fingerprints (packageSubmissionDocuments.ts).
// An address that is not the Builder's nor the company's needs its own confirmation
// (409 EXTERNAL_RECIPIENTS) and is told to the Admins (packageSubmissionRecipients.ts).

interface RequestBody {
  packageId?: string | number
  recipientEmails?: string[]
  subject?: string
  message?: string
  fileName?: string
  // Which documents go into the PDF: { invoice, release, schedule, purchaseOrders, changeOrderPos }.
  documents?: unknown
  // The external addresses the person was shown and confirmed.
  confirmedExternalRecipients?: unknown
  requestId?: string
}

const SUBMIT_ROLES = ['ADMIN', 'ACCOUNTING', 'DRAW_INVOICE']

function requiredEnv(name: string) {
  const value = Deno.env.get(name)?.trim()
  if (value) return value
  throw new Error(`Missing Edge Function secret: ${name}.`)
}

function safeError(error: unknown) {
  if (!(error instanceof Error)) return 'Unknown Package email error.'
  return error.message.slice(0, 1000)
}

function requiredPositiveId(value: unknown, label: string) {
  const normalized = String(value ?? '').trim()
  if (!/^[1-9][0-9]*$/u.test(normalized)) throw new Error(`Select a valid ${label}.`)
  return normalized
}

function requestId(value: unknown) {
  const normalized = String(value ?? '').trim()
  if (!/^[A-Za-z0-9_-]{8,100}$/u.test(normalized)) {
    throw new Error('The email request identifier is invalid. Generate the Package again.')
  }
  return normalized
}

async function authorizeUser(req: Request) {
  const caller = userClient(req)
  const {
    data: { user },
    error: authError,
  } = await caller.auth.getUser()
  if (authError || !user) return null

  const { data: profile, error: profileError } = await caller
    .from('app_users')
    .select('name, role, is_active')
    .eq('id', user.id)
    .maybeSingle()
  if (profileError) throw profileError
  if (!profile?.is_active || !SUBMIT_ROLES.includes(profile.role)) return null

  return { caller, userId: user.id, userName: String(profile.name ?? user.email ?? 'A ValtrimBilling user') }
}

async function loadPackage(caller: ReturnType<typeof userClient>, packageId: string) {
  const { data: record, error } = await caller
    .from('draw_packages')
    .select('id, package_number, package_type, status, job_id, builder_id, setup_version_id, change_order_id, quickbooks_status, quickbooks_reference, quickbooks_environment')
    .eq('id', packageId)
    .maybeSingle()
  if (error) throw error
  if (!record) throw new Error('The Package is no longer available.')
  if (['CANCELLED', 'VOIDED'].includes(String(record.status))) {
    throw new Error('A cancelled Package cannot be sent.')
  }
  // An invoice in the QuickBooks Test company is not a real one: the Builder must not receive it.
  if (record.quickbooks_environment === 'sandbox') {
    throw new Error(
      'This Package was invoiced in QuickBooks Test, so it cannot be sent to the Builder. Move it back to Production first.',
    )
  }

  const [setup, job, builder, invoice] = await Promise.all([
    caller
      .from('billing_setup_versions')
      .select('submission_method')
      .eq('id', record.setup_version_id)
      .maybeSingle(),
    caller.from('jobs').select('code, community').eq('id', record.job_id).maybeSingle(),
    caller.from('builders').select('name').eq('id', record.builder_id).maybeSingle(),
    caller.from('invoices').select('net_amount').eq('package_id', record.id).maybeSingle(),
  ])
  for (const result of [setup, job, builder, invoice]) {
    if (result.error) throw result.error
  }

  if (setup.data?.submission_method !== 'EMAIL') {
    throw new Error("This Builder's setup does not submit packages by email.")
  }

  const context: PackageSubmissionContext = {
    packageNumber: String(record.package_number),
    packageType: String(record.package_type ?? 'DRAW'),
    // The invoice number the Builder knows it by: QuickBooks'.
    invoiceNumber: (record.quickbooks_status === 'CREATED' ? record.quickbooks_reference : null) ?? null,
    jobCode: String(job.data?.code ?? ''),
    community: String(job.data?.community ?? ''),
    builderName: String(builder.data?.name ?? ''),
    netAmount: invoice.data?.net_amount == null ? null : Number(invoice.data.net_amount),
  }
  const toSend: PackageToSend = {
    id: Number(record.id),
    jobId: Number(record.job_id),
    packageType: context.packageType ?? 'DRAW',
    changeOrderId: record.change_order_id == null ? null : Number(record.change_order_id),
  }
  return {
    packageId: String(record.id),
    context,
    toSend,
    builderId: Number(record.builder_id),
    setupVersionId: record.setup_version_id == null ? null : Number(record.setup_version_id),
  }
}

Deno.serve(async (req) => {
  const preflight = handlePreflight(req)
  if (preflight) return preflight
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)

  try {
    const authorized = await authorizeUser(req)
    if (!authorized) {
      return json({ error: 'Sign in with an Admin, Accounting or Project Management role first.' }, 401)
    }

    const body = await req.json().catch(() => ({})) as RequestBody
    const loaded = await loadPackage(authorized.caller, requiredPositiveId(body.packageId, 'Package'))
    // The Builder's saved address is only where the list starts: the person may
    // remove it or add more, so what is sent is the list they confirmed.
    const recipients = parseRecipients(body.recipientEmails)
    const rendered = renderPackageSubmissionEmail(loaded.context, body.subject, body.message)
    const selection = parsePackageSelection(body.documents)
    const fileName = attachmentFileName(body.fileName)

    // Microsoft has no idempotency key and returns no message id, so the record
    // keeps our own reference. If the answer of a sent email was lost, trying
    // again finds that record instead of emailing the Builder twice.
    const reference = `package-submission-${loaded.packageId}-${requestId(body.requestId)}`
    const { data: previous, error: previousError } = await authorized.caller
      .from('package_submissions')
      .select('destination, subject, sent_at, attachment_bytes')
      .eq('package_id', loaded.packageId)
      .eq('provider_message_id', reference)
      .limit(1)
      .maybeSingle()
    if (previousError) throw previousError

    let recordError = null
    let sentAt = previous?.sent_at
    let attachmentBytes = previous?.attachment_bytes ?? null
    let adminsNotified: boolean | null = null
    if (!previous) {
      const admin = serviceClient()
      const known = addressesIn(await knownRecipientTexts(authorized.caller, admin, loaded))
      const external = externalRecipients(recipients, known)
      if (!externalRecipientsConfirmed(external, body.confirmedExternalRecipients)) {
        return json({
          code: 'EXTERNAL_RECIPIENTS',
          error: 'Confirm the addresses that are not in the Builder\'s setup or contacts.',
          externalRecipients: external,
        }, 409)
      }

      const parts = await collectPackageParts(packageDocumentStore(authorized.caller), loaded.toSend, selection)
      const pdf = await mergePackageParts(parts)
      const attachment = pdfAttachment(pdf, fileName)
      const sha256 = await sha256Hex(pdf)
      attachmentBytes = attachment.size
      const mailbox = requiredEnv('PACKAGE_SUBMISSION_MAILBOX')

      await sendPackageSubmissionWithMicrosoft({
        tenantId: requiredEnv('MS365_TENANT_ID'),
        clientId: requiredEnv('MS365_CLIENT_ID'),
        clientSecret: requiredEnv('MS365_CLIENT_SECRET'),
        mailbox,
        recipients,
        rendered,
        attachment,
      })

      // The email is out: keep a record so the Package can say it was sent. The
      // caller's role was checked above; users cannot write this table themselves.
      sentAt = new Date().toISOString()
      const { data: record, error } = await admin
        .from('package_submissions')
        .insert({
          package_id: loaded.packageId,
          method: 'EMAIL',
          destination: recipients.join(', '),
          subject: rendered.subject,
          file_name: attachment.fileName,
          provider_message_id: reference,
          sent_by: authorized.userId,
          sent_at: sentAt,
          attachment_sha256: sha256,
          attachment_bytes: attachment.size,
          documents: describePackageParts(parts),
          external_recipients: external,
        })
        .select('id')
        .single()
      recordError = error
      if (recordError) console.error('Package submission was sent but not recorded:', recordError)

      // The email is already out, so a notice that fails is told to the person instead of undoing it.
      if (external.length > 0) {
        try {
          const notice = renderExternalNotice({
            packageNumber: loaded.context.packageNumber,
            builderName: loaded.context.builderName,
            jobCode: loaded.context.jobCode,
            community: loaded.context.community,
            sentBy: authorized.userName,
            sentAt: sentAt as string,
            mailbox,
            external,
            recipients,
            subject: rendered.subject,
            sha256,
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
          const { error: noticeRecordError } = await admin
            .from('package_submissions')
            .update({ admins_notified_at: new Date().toISOString() })
            .eq('id', record.id)
          if (noticeRecordError) console.error('The notice was sent but not recorded:', noticeRecordError)
        }
      }
    }

    // Once it is out, the Package waits for payment (a Package already past
    // Draft stays as it is). The email is sent either way, so a failure here is
    // reported instead of undoing it.
    const { data: workflowStatus, error: statusError } = await authorized.caller.rpc(
      'mark_package_submitted',
      { p_package_id: Number(loaded.packageId) },
    )
    if (statusError) console.error('Package was sent but its status was not updated:', statusError)

    return json({
      sent: true,
      recorded: !recordError,
      workflowStatus: statusError ? null : workflowStatus,
      sentAt,
      providerMessageId: reference,
      // For an email already sent, who received it then, not this request's list.
      recipients: previous ? String(previous.destination).split(', ') : recipients,
      subject: previous ? previous.subject : rendered.subject,
      attachmentBytes,
      // Null when every address was known.
      adminsNotified,
    })
  } catch (error) {
    if (error instanceof PackageDocumentsError) {
      return json({ code: error.code, error: error.message }, error.code === 'CHANGED' ? 409 : 400)
    }
    console.error('Package submission email failed:', error)
    return json({ error: safeError(error) }, 400)
  }
})
