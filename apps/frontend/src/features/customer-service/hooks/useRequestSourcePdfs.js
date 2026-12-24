import { useEffect, useMemo, useState } from 'react'
import { requireSupabase } from '../../../services/api.js'
import { canOpenImportSource, createCustomerServiceImportSourceRepository } from '../services/customerServiceImportSourceRepository.js'
import { getCustomerServiceSourcePdfUrls } from '../services/customerServiceSourcePdf.js'

const repository = createCustomerServiceImportSourceRepository({ getClient: requireSupabase })
const empty = { importId: null, files: null, error: '' }

// The stored PDFs of a request, shown first so nobody has to dig for them (decided 1 Dec 2026):
// the Builder PDFs attached to its email, then a PDF uploaded by hand or during a recovery.
// Pass null to read nothing.
export default function useRequestSourcePdfs(request) {
  const importId = request?.emailImportId ?? null
  const storage = request?.sourceDocument?.storage ?? null
  const storedRequestId = storage?.requestId ?? null
  const storedFileId = storage?.fileId ?? null
  const storedName = storage?.originalFilename ?? null
  const [state, setState] = useState(empty)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!importId) return undefined
    let active = true
    repository.list(importId)
      .then((files) => { if (active) setState({ importId, files, error: '' }) })
      .catch((failure) => { if (active) setState({ importId, files: null, error: failure.message }) })
    return () => { active = false }
  }, [importId, attempt])

  const current = importId && state.importId === importId ? state : empty
  // Built from plain values: the requests reload every minute, and a new link would reload the PDF.
  const pdfs = useMemo(() => {
    const list = (current.files?.attachments ?? [])
      .filter((file) => file.mimeType === 'application/pdf' && canOpenImportSource(file))
      .map((file) => ({
        key: `email-${file.fileId}`,
        name: file.originalFilename,
        loadUrls: () => repository.urls(importId, file),
      }))
    if (storedRequestId != null) {
      list.push({
        key: `stored-${storedFileId}`,
        name: storedName || 'Source PDF',
        loadUrls: () => getCustomerServiceSourcePdfUrls(storedRequestId),
      })
    }
    return list
  }, [current.files, importId, storedRequestId, storedFileId, storedName])

  return {
    pdfs,
    loading: Boolean(importId) && state.importId !== importId,
    error: current.error,
    reload: () => { setState(empty); setAttempt((value) => value + 1) },
  }
}
