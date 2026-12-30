import { requireSupabase } from '../../../services/api.js'
import { toEmailHistory } from '../utils/automationHealth.js'
import { resendTargetOf, withEmailTopics, withResendOptions } from '../utils/customerServiceEmailResend.js'

// The same hint as the Edge Functions: a proposal has two links to its options.
const OPTIONS = 'service_proposal_options!service_proposal_options_proposal_id_fkey'

// The proposals and visits these emails belong to, to tell which can go out again and to
// group them by visit and proposal (10 Dec 2026), and the request's current visit, which a
// cancelled email must not remove (finding H-01, 11 Dec 2026). A visit reminder that failed also
// needs its retry, when it is still tried on its own (finding 8, 30 Dec 2026). A failed read leaves
// them unknown: the server still decides when Resend is pressed.
async function loadResendTargets(client, requestId, emails) {
  const ids = { proposals: new Set(), appointments: new Set() }
  const add = (set, value) => {
    const id = value === null || value === undefined || value === '' ? NaN : Number(value)
    if (Number.isSafeInteger(id) && id > 0) set.add(id)
  }
  for (const email of emails) {
    const target = resendTargetOf(email)
    if (target?.kind === 'PROPOSAL_INVITATION' || target?.kind === 'PROPOSAL_REMINDER') ids.proposals.add(target.targetId)
    else if (target) ids.appointments.add(target.targetId)
    add(ids.appointments, email.appointmentId)
    if (email.appointmentId === null || email.appointmentId === undefined) add(ids.proposals, email.proposalId)
  }
  const cancelEmailed = emails.some((email) => resendTargetOf(email)?.kind === 'VISIT_CANCELLED')
  const reminderFailed = emails.some((email) => !email.sent && resendTargetOf(email)?.kind === 'VISIT_REMINDER')
  const [proposals, appointments, current, deliveries] = await Promise.all([
    ids.proposals.size
      ? client.from('service_proposals').select(`id, status, ${OPTIONS}(window_starts_at)`).in('id', [...ids.proposals])
      : { data: [], error: null },
    ids.appointments.size
      ? client.from('service_appointments').select('id, state, is_current, window_starts_at, window_ends_at')
        .in('id', [...ids.appointments])
      : { data: [], error: null },
    cancelEmailed
      ? client.from('service_appointments').select('id').eq('request_id', requestId).eq('is_current', true)
      : { data: [], error: null },
    reminderFailed
      ? client.from('service_reminder_deliveries').select('target_id, status, next_attempt_at, claimed_until')
        .eq('kind', 'VISIT_REMINDER').in('status', ['RETRY', 'CLAIMED']).in('target_id', [...ids.appointments])
      : { data: [], error: null },
  ])
  const found = (result, wanted, toValue) => {
    if (result.error) return new Map()
    const rows = new Map((result.data ?? []).map((row) => [Number(row.id), toValue(row)]))
    // Read but missing: it is gone.
    return new Map([...wanted].map((id) => [id, rows.get(id) ?? null]))
  }
  return {
    proposals: found(proposals, ids.proposals, (row) => ({
      status: row.status, optionStarts: (row.service_proposal_options ?? []).map((option) => option.window_starts_at),
    })),
    appointments: found(appointments, ids.appointments, (row) => ({
      state: row.state, isCurrent: row.is_current, windowStartsAt: row.window_starts_at, windowEndsAt: row.window_ends_at,
    })),
    currentVisitIds: current.error ? null : (current.data ?? []).map((row) => Number(row.id)),
    reminderDeliveries: deliveries.error ? null : new Map((deliveries.data ?? []).map((row) => [Number(row.target_id), {
      status: row.status, retryAt: row.next_attempt_at, claimedUntil: row.claimed_until,
    }])),
  }
}

// The emails of one request, newest first (plan v2 step 1.3), for the Emails window (10 Dec
// 2026): each email to the customer with its resend option on its latest attempt. RLS shows them only to
// whoever works Customer Service.
export async function listRequestEmails(requestId) {
  const client = await requireSupabase()
  const { data, error } = await client.from('service_communications')
    // What the Emails window shows: the email's subject, text and mailbox, and what Resend needs.
    .select('id, communication_type, status, occurred_at, error_message, created_by, appointment_id, recipient, '
      + 'kind:metadata->>kind, proposal_id:metadata->>proposalId, resent_by:metadata->>resentBy, '
      + 'subject:metadata->>subject, body:metadata->>text, sender:metadata->>sender')
    .eq('request_id', requestId)
    .order('occurred_at', { ascending: false })
    .limit(50)
  if (error) throw new Error('The emails of this request could not be loaded.', { cause: error })
  const emails = toEmailHistory(data)
  const targets = await loadResendTargets(client, requestId, emails)
  return withEmailTopics(withResendOptions(emails, { ...targets, now: new Date() }), targets)
}
