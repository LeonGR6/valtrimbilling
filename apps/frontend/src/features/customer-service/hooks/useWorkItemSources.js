import { useEffect, useMemo, useState } from 'react'
import { readImportedWorkItems } from '../services/customerServiceImportWorkItems.js'
import { workItemSources } from '../utils/repeatedWorkItems.js'

const none = []

// Where each work of an imported request was read, while it waits for its review. Only a help for
// that review: a failed read leaves the window as it was.
export default function useWorkItemSources(request, savedItems) {
  const importId = request?.workflowStage === 'NEEDS_REVIEW' && !request.closedAt ? request.emailImportId ?? null : null
  const [read, setRead] = useState({ importId: null, items: none })
  useEffect(() => {
    if (!importId) return undefined
    let current = true
    readImportedWorkItems(importId)
      .then((items) => { if (current) setRead({ importId, items }) })
      .catch(() => {})
    return () => { current = false }
  }, [importId])
  const items = importId && read.importId === importId ? read.items : none
  return useMemo(() => workItemSources(savedItems, items), [items, savedItems])
}
