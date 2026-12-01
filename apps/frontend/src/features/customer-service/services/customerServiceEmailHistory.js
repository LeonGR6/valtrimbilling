import { requireSupabase } from '../../../services/api.js'
import { toEmailHistory } from '../utils/automationHealth.js'

// The emails of one request, newest first (plan v2 step 1.3). RLS shows them only to
// whoever works Customer Service.
export async function listRequestEmails(requestId) {
  const client = await requireSupabase()
  const { data, error } = await client.from('service_communications')
    // Only the kind from the metadata: the email's text is not needed here.
    .select('id, communication_type, status, occurred_at, error_message, created_by, kind:metadata->>kind')
    .eq('request_id', requestId)
    .order('occurred_at', { ascending: false })
    .limit(50)
  if (error) throw new Error('The emails of this request could not be loaded.', { cause: error })
  return toEmailHistory(data)
}
