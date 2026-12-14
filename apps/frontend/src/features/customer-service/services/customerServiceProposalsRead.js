// The proposals the schedule reads. Apart from the repository so the tests can load it without
// a Supabase client.
const PROPOSAL_COLUMNS = [
  'id', 'request_id', 'status', 'sender_mailbox', 'sent_at', 'reminder_sent_at', 'builder_contacted_at',
  'responded_at', 'response_via', 'counter_dates', 'counter_day_part', 'customer_note', 'cancelled_at', 'cancel_reason',
  'alternatives',
].join(', ')

// answer_handled_at (finding H-03, 14 Dec 2026) arrives with migration 20261214140000. Until it
// is applied the proposals are read without it, so this screen works in either order.
export async function loadProposals(client) {
  const read = (columns) => client.from('service_proposals').select(columns).order('sent_at', { ascending: false })
  const result = await read(`${PROPOSAL_COLUMNS}, answer_handled_at`)
  return result.error?.code === '42703' ? read(PROPOSAL_COLUMNS) : result
}
