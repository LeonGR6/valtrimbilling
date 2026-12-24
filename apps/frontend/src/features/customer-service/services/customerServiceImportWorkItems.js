import { requireSupabase } from '../../../services/api.js'
import { importedWorkItems } from '../utils/repeatedWorkItems.js'

// The works the email import read and where it read each one: the email's text, a PDF or a photo
// (23 Dec 2026). Only ADMIN and CUSTOMER_SERVICE read it (RLS).
export async function readImportedWorkItems(importId) {
  const client = await requireSupabase()
  const { data, error } = await client.from('service_request_imports')
    .select('items:analysis_payload->structuredData->serviceItems, excluded:analysis_payload->excludedItemIndexes, '
      + 'provenance:analysis_payload->provenance, files:source_manifest')
    .eq('id', importId).maybeSingle()
  if (error) throw error
  return importedWorkItems({
    items: data?.items, excludedItemIndexes: data?.excluded, provenance: data?.provenance, files: data?.files,
  })
}
