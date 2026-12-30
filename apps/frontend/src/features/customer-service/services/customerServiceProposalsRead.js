import { readAllRows } from './readAllRows.js'

// The proposals the schedule reads. Apart from the repository so the tests can load it without
// a Supabase client.
const PROPOSAL_COLUMNS = [
  'id', 'request_id', 'status', 'sender_mailbox', 'sent_at', 'reminder_sent_at', 'builder_contacted_at',
  'responded_at', 'response_via', 'counter_dates', 'counter_day_part', 'customer_note', 'cancelled_at', 'cancel_reason',
  'alternatives',
  // The offered days, to not suggest again the ones the customer declined (30 Dec 2026). The hint is
  // needed because a proposal has two links to its options.
  'service_proposal_options!service_proposal_options_proposal_id_fkey(window_starts_at)',
].join(', ')

// answer_handled_at (finding H-03, 14 Dec 2026) arrives with migration 20270108135300 and
// invitation_failed_at (D7, 23 Dec 2026) with 20270109102000. Until they are applied the
// proposals are read without them, so this screen works in either order.
const NEWER_COLUMNS = [', answer_handled_at, invitation_failed_at', ', answer_handled_at', '']

export async function loadProposals(client) {
  let result
  for (const newer of NEWER_COLUMNS) {
    result = await readAllRows((from, to) => client.from('service_proposals').select(`${PROPOSAL_COLUMNS}${newer}`)
      .order('id', { ascending: false }).range(from, to))
    if (result.error?.code !== '42703') break
  }
  return result
}
