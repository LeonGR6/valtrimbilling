import { requireSupabase } from '../../../services/api.js'
import { toDuplicateImportRows } from '../utils/possibleDuplicates.js'

// Possible duplicate warning (2 Dec 2026). Each imported request's email conversation and the
// order numbers its email analysis read, and the pairs a coordinator marked "Not a duplicate".
// Only whoever works Customer Service reads them (RLS).
export async function loadDuplicateSignals() {
  const client = await requireSupabase()
  const [imports, pairs] = await Promise.all([
    client.from('service_request_imports')
      .select('request_id, conversation_id:source_payload->>conversationId, '
        + 'order_numbers:analysis_payload->structuredData->document->workOrderNumbers')
      .not('request_id', 'is', null),
    client.from('service_request_not_duplicate_pairs').select('request_id, other_request_id'),
  ])
  if (imports.error) throw imports.error
  if (pairs.error) throw pairs.error
  return {
    importRows: toDuplicateImportRows(imports.data),
    notDuplicatePairs: (pairs.data ?? []).map((row) => ({
      requestId: Number(row.request_id), otherRequestId: Number(row.other_request_id),
    })),
  }
}

// The pair is stored once, the lower id first. Marking it twice is not an error.
export async function markRequestsNotDuplicate(requestId, otherRequestId) {
  const client = await requireSupabase()
  const [low, high] = [Number(requestId), Number(otherRequestId)].sort((left, right) => left - right)
  const { error } = await client.from('service_request_not_duplicate_pairs')
    .insert({ request_id: low, other_request_id: high })
  if (error && error.code !== '23505') throw error
}
