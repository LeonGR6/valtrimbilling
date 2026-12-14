import { useEffect, useMemo, useRef, useState } from 'react'

import { changeOrderPoNumbers, formPoDocuments, poDocuments } from '../services/changeOrderPoDocuments.js'
import {
  downloadPoFile,
  listJobPoFiles,
  listJobPoOrders,
} from '../services/changeOrderPoFileRepository.js'

const NONE = []

/**
 * The PDFs the page of an Extra / CO offers to look at: only its own builder POs, each at its page — the
 * ones behind its lines and the ones of the Job that carry its PO / CO #. `{ documents, ready }`; `ready`
 * is false until both the POs of the lines (`loading`) and the orders of the Job have arrived, so nothing
 * jumps while they come in. It only informs: what cannot be read is left out.
 */
export function useChangeOrderPoDocuments(order, summary, loading) {
  const jobId = order?.jobId ? String(order.jobId) : ''
  const [job, setJob] = useState({ jobId: '', orders: NONE, files: NONE })

  useEffect(() => {
    if (!jobId) return undefined
    let cancelled = false

    Promise.all([
      listJobPoOrders(jobId).catch(() => NONE),
      listJobPoFiles(jobId).catch(() => NONE),
    ]).then(([orders, files]) => {
      if (!cancelled) setJob({ jobId, orders, files })
    })

    return () => {
      cancelled = true
    }
  }, [jobId])

  const ready = Boolean(jobId) && !loading && job.jobId === jobId
  const numbers = useMemo(() => changeOrderPoNumbers(order).join(','), [order])
  const documents = useMemo(
    () => (ready
      ? poDocuments({ pos: summary.pos, orders: job.orders, files: job.files, numbers: numbers.split(',') })
      : NONE),
    [ready, summary.pos, job, numbers],
  )
  return { documents, ready }
}

/**
 * The builder's POs the form of an Extra / CO can show beside it (`formPoDocuments`): the order it was filled from
 * (`orderId`) and the orders of the Job with its PO / CO #. The orders and PDFs of the Job are read again when the
 * Job changes or a new order is chosen (it may come from a PDF just uploaded). `{ documents }`; what cannot be read
 * is left out.
 */
export function useFormPoDocuments(jobId, poCoNumber, orderId = '') {
  const id = jobId ? String(jobId) : ''
  const [job, setJob] = useState({ key: '', orders: NONE, files: NONE })
  const key = id ? `${id}:${orderId}` : ''

  useEffect(() => {
    if (!key) return undefined
    let cancelled = false
    Promise.all([
      listJobPoOrders(id).catch(() => NONE),
      listJobPoFiles(id).catch(() => NONE),
    ]).then(([orders, files]) => {
      if (!cancelled) setJob({ key, orders, files })
    })
    return () => {
      cancelled = true
    }
  }, [id, key])

  const documents = useMemo(
    () => (key && job.key === key
      ? formPoDocuments({ orders: job.orders, files: job.files, poCoNumber, orderId })
      : NONE),
    [key, job, poCoNumber, orderId],
  )
  return { documents }
}

/**
 * The PDF of `file` as an address a frame can show: `{ url, loading, error, retry }`. A PDF already read is
 * kept while the page is open, so going back and forth between two does not read them again.
 */
export function usePoPdf(file) {
  const id = file ? String(file.id) : ''
  // { [fileId]: { url } | { error } }
  const [loaded, setLoaded] = useState({})
  // What is being read, what was made, and whether the page is still there.
  const reading = useRef(new Set())
  const urls = useRef([])
  const alive = useRef(true)
  const entry = id ? loaded[id] : null

  useEffect(() => {
    if (!id || entry || reading.current.has(id)) return
    reading.current.add(id)

    downloadPoFile(file)
      .then((blob) => {
        const url = URL.createObjectURL(blob)
        urls.current.push(url)
        return { url }
      })
      .catch((error) => ({ error: error.message }))
      .then((result) => {
        reading.current.delete(id)
        // Kept even when another PDF is on screen by now: coming back to this one does not read it again.
        if (alive.current) setLoaded((current) => ({ ...current, [id]: result }))
      })
  }, [file, id, entry])

  // The PDFs are released when the page is left.
  useEffect(() => {
    alive.current = true
    const created = urls.current
    return () => {
      alive.current = false
      for (const url of created) URL.revokeObjectURL(url)
      created.length = 0
    }
  }, [])

  return {
    url: entry?.url ?? '',
    error: entry?.error ?? '',
    loading: Boolean(id) && !entry,
    retry: () => setLoaded((current) => {
      const next = { ...current }
      delete next[id]
      return next
    }),
  }
}
