import { useCallback, useEffect, useRef, useState } from 'react'
import { useToast } from '../../../components/common/Toasts'

import { useAuth } from '../../auth/context/useAuth.js'
import { useJobs } from '../../jobs/context/useJobs.js'
import { poFileProblem } from '../services/changeOrderPoFileRecord.js'
import {
  assignPoFile,
  deletePoFile,
  findPoFileByContent,
  getPoFile,
  listChangeOrderNumbers,
  listFilePoOrders,
  listJobChangeOrderPoNumbers,
  listJobChargedLines,
  listPoJobHints,
  listPoOrdersOfFiles,
  listRecentPoFiles,
  poFileSignedUrl,
  readPoFile,
  uploadPoFile,
} from '../services/changeOrderPoFileRepository.js'
import { canEditChangeOrders, toSetPoCoNumberRpc } from '../services/changeOrderRecord.js'
import { createChangeOrder, setChangeOrderPoCoNumber } from '../services/changeOrderRepository.js'
import { toChargedLine } from '../utils/chargedLots.js'
import { orderNextStep, poNumberTarget } from '../utils/poImport.js'
import { poLotKey } from '../utils/poPrefill.js'
import { matchPoJob } from '../utils/poJobMatch.js'

// How many PDFs are uploaded and read at the same time: each reading takes up to a minute.
const AT_ONCE = 2

let nextKey = 0

/**
 * The "upload the PO first" flow. A PDF is uploaded with no Job, read with AI, and its Job is worked out
 * from what was read; with a Job, every order in it that lacks nothing is saved as a Draft Extra / CO and
 * the rest wait to be finished in the form. A PDF whose Job could not be worked out waits (it is kept)
 * until the person chooses the Job.
 *
 * `items` are the PDFs on the screen, newest first:
 *   { key, name, file, fresh, phase: 'queued' | 'uploading' | 'reading' | 'ready' | 'failed', error, orders,
 *     jobId, jobReason, jobChosen, match, busy, outcomes: { [orderId]: { state, ... } } }
 * with `outcomes[orderId].state` one of 'creating', 'created' ({ changeOrderId, number, notes }), 'exists'
 * ({ changeOrders }), 'ready' (a Draft can be created: { draft, notes }), 'review' ({ reasons, notes }) or
 * 'failed' ({ error, notes }).
 */
export function usePoImport({ enabled = true, days = 14 } = {}) {
  const toast = useToast()
  const { profile } = useAuth()
  const { jobs, loading: jobsLoading } = useJobs()
  const canManage = canEditChangeOrders(profile?.roles)
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // The latest Jobs and hints, for the work that runs across several renders.
  const jobsRef = useRef(jobs)
  const hintsRef = useRef([])
  useEffect(() => { jobsRef.current = jobs }, [jobs])

  const patch = useCallback((key, changes) => {
    setItems((current) => current.map((item) => (
      item.key === key ? { ...item, ...(typeof changes === 'function' ? changes(item) : changes) } : item
    )))
  }, [])
  const setOutcome = useCallback((key, orderId, outcome) => {
    patch(key, (item) => ({ outcomes: { ...item.outcomes, [orderId]: outcome } }))
  }, [patch])

  const jobOf = (jobId) => jobsRef.current.find((job) => String(job.id) === String(jobId)) ?? null

  /**
   * What the Extras / COs of a Job already are: their PO / CO # (`existing`) and what they charge Lot by Lot
   * (`charged`). Either one that cannot be read is taken as empty: the check is a help, not a gate. `known`
   * keeps what each Job gave, so several PDFs of one Job ask once.
   */
  const jobContext = (jobId, known = new Map()) => {
    const id = String(jobId)
    if (!known.has(id)) {
      known.set(id, Promise.all([
        listJobChangeOrderPoNumbers(jobId).catch(() => []),
        listJobChargedLines(jobId).then((rows) => rows.map(toChargedLine).filter(Boolean)).catch(() => []),
      ]).then(([existing, charged]) => ({ existing, charged })))
    }
    return known.get(id)
  }

  /** What each order needs next, without saving anything: used when the screen opens. */
  const lookAt = useCallback(async (orders, jobId, known = new Map()) => {
    const job = jobOf(jobId)
    if (!job) return {}
    const { existing, charged } = await jobContext(job.id, known)
    return Object.fromEntries(orders.map((order) => [order.id, orderNextStep(order, job, existing, charged)]))
  }, [])

  /**
   * Saves a Draft for every order of the PDF that lacks nothing; the others say what is missing. With
   * `ignoreCharged` the person said the order is other work than what already charges its Lots.
   */
  const createDrafts = useCallback(async (key, orders, jobId, onlyOrderId = null, { ignoreCharged = false } = {}) => {
    const job = jobOf(jobId)
    if (!job) return {}
    const { existing, charged } = await jobContext(job.id)
    const outcomes = {}
    const createdIds = []
    for (const order of orders) {
      if (onlyOrderId !== null && String(order.id) !== String(onlyOrderId)) continue
      const step = orderNextStep(order, job, existing, charged, { ignoreCharged })
      if (step.state !== 'ready') {
        outcomes[order.id] = step
        setOutcome(key, order.id, step)
        continue
      }
      setOutcome(key, order.id, { state: 'creating' })
      try {
        const changeOrderId = await createChangeOrder(step.draft.rpc)
        createdIds.push(changeOrderId)
        toast(`Extra / CO Draft created${order.number ? ` for PO ${order.number}` : ''}.`)
        outcomes[order.id] = { state: 'created', changeOrderId, number: '', notes: step.notes, total: step.draft.total, lines: step.draft.lines }
        // The next order of the same PDF with the same number, or the same Lots for the same amounts, is the
        // same work: not created twice.
        existing.push({ id: changeOrderId, number: '', poCoNumber: order.number, status: 'DRAFT' })
        for (const line of order.lines ?? []) {
          const lots = line.lots ?? []
          if (lots.length === 0 || line.amount === null || line.amount === undefined) continue
          const share = Math.round((Number(line.amount) / lots.length) * 100) / 100
          for (const lot of lots) {
            charged.push({
              lotKey: poLotKey(lot),
              lot: String(lot),
              amount: share,
              changeOrder: { id: changeOrderId, number: '', poCoNumber: order.number, status: 'DRAFT' },
            })
          }
        }
      } catch (createError) {
        outcomes[order.id] = { state: 'failed', error: createError.message, notes: step.notes }
      }
      setOutcome(key, order.id, outcomes[order.id])
    }
    if (createdIds.length > 0) {
      const numbers = await listChangeOrderNumbers(createdIds).catch(() => ({}))
      for (const [orderId, outcome] of Object.entries(outcomes)) {
        if (outcome.state === 'created') {
          outcome.number = numbers[outcome.changeOrderId] ?? ''
          setOutcome(key, orderId, { ...outcome })
        }
      }
    }
    return outcomes
  }, [setOutcome, toast])

  // The PDFs waiting for a Job and the ones of the last days, as they were left.
  const reload = useCallback(async () => {
    try {
      const [files, hints] = await Promise.all([listRecentPoFiles(days), listPoJobHints().catch(() => [])])
      hintsRef.current = hints
      const orders = await listPoOrdersOfFiles(files.map((file) => file.id))
      const known = new Map()
      const loaded = await Promise.all(files.map(async (file) => {
        const own = orders.filter((order) => order.fileId === file.id)
        const read = file.readStatus === 'READ'
        const match = !file.jobId && read
          ? matchPoJob({ orders: own, fileName: file.name }, jobsRef.current, hints)
          : null
        return {
          key: file.id,
          name: file.name,
          file,
          fresh: false,
          phase: file.readStatus === 'FAILED' ? 'failed' : read ? 'ready' : file.readStatus === 'READING' ? 'reading' : 'failed',
          error: file.readStatus === 'FAILED' ? file.readError : read || file.readStatus === 'READING' ? '' : 'This PDF was not read yet.',
          orders: own,
          jobId: file.jobId,
          jobReason: '',
          match,
          busy: false,
          outcomes: file.jobId && read ? await lookAt(own, file.jobId, known) : {},
        }
      }))
      // What is being worked on in this visit stays as it is; the rest is replaced by what was saved.
      setItems((current) => {
        const fresh = current.filter((item) => item.fresh)
        const keys = new Set(fresh.map((item) => item.key))
        return [...fresh, ...loaded.filter((item) => !keys.has(item.key))]
      })
      setError('')
    } catch (loadError) {
      setError(loadError.message)
    } finally {
      setLoading(false)
    }
  }, [lookAt, days])

  const started = useRef(false)
  useEffect(() => {
    if (!enabled || !profile?.id || jobsLoading || started.current) return
    started.current = true
    reload()
  }, [enabled, profile?.id, jobsLoading, reload])

  /** One PDF from the person's computer, start to end. Returns the item as it ended. */
  const runOne = useCallback(async (key, picked) => {
    const state = { outcomes: {}, jobId: null, phase: 'uploading' }
    const fail = (message) => {
      state.phase = 'failed'
      patch(key, { phase: 'failed', error: message, busy: false })
      return state
    }
    try {
      const problem = poFileProblem(picked)
      if (problem) return fail(problem)
      patch(key, { phase: 'uploading' })

      // The very same PDF uploaded before is used as it is, wherever it is.
      let file = await findPoFileByContent(picked)
      const reused = Boolean(file)
      if (!file) file = await getPoFile(await uploadPoFile(null, picked))
      if (!file) return fail('The PDF could not be saved. Try again.')
      // From here on the PDF is known by its record: a second copy of it on the screen goes away. The
      // names are fixed before the update runs: React runs it later, when `key` has already changed.
      const firstKey = key
      const record = file
      setItems((current) => current
        .filter((item) => item.key === firstKey || item.key !== record.id)
        .map((item) => (item.key === firstKey ? { ...item, key: record.id, file: record, name: record.name, reused } : item)))
      key = record.id
      state.key = key

      if (file.readStatus !== 'READ') {
        patch(key, { phase: 'reading' })
        await readPoFile(file.id)
        file = (await getPoFile(file.id)) ?? file
      }
      const orders = await listFilePoOrders(file.id)
      if (orders.length === 0) {
        patch(key, { file })
        return fail('No order was found in this PDF. Create the Extra / CO by hand.')
      }

      let jobId = file.jobId
      let jobReason = jobId ? 'it was already in the Documents of this Job' : ''
      let match = null
      if (!jobId) {
        match = matchPoJob({ orders, fileName: file.name }, jobsRef.current, hintsRef.current)
        if (match.confidence === 'high') {
          await assignPoFile(file.id, match.jobId)
          jobId = match.jobId
          jobReason = match.reason
          file = { ...file, jobId }
          hintsRef.current = [...hintsRef.current, ...orders.map((order) => ({
            jobId, project: order.project, community: order.community, builder: order.builder,
          }))]
        }
      }
      state.jobId = jobId
      state.phase = 'ready'
      patch(key, { file, phase: 'ready', error: '', orders, jobId, jobReason, match, busy: Boolean(jobId) })
      if (jobId) {
        state.outcomes = await createDrafts(key, orders, jobId)
        patch(key, { busy: false })
      }
      return state
    } catch (runError) {
      return fail(runError.message)
    }
  }, [patch, createDrafts])

  /**
   * Uploads, reads and files the PDFs picked, a few at a time. Resolves with how each one ended
   * (`{ key, phase, jobId, outcomes }`), in the order picked.
   */
  const addFiles = useCallback(async (list) => {
    const picked = [...list]
    if (picked.length === 0) return []
    const entries = picked.map((file) => ({ key: `new-${nextKey += 1}`, file }))
    setItems((current) => [
      ...entries.map(({ key, file }) => ({
        key, name: file.name, file: null, fresh: true, phase: 'queued', error: '', orders: [],
        jobId: null, jobReason: '', match: null, busy: true, outcomes: {},
      })),
      ...current,
    ])
    const results = new Array(entries.length)
    let next = 0
    const worker = async () => {
      while (next < entries.length) {
        const index = next
        next += 1
        results[index] = await runOne(entries[index].key, entries[index].file)
      }
    }
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, entries.length) }, worker))
    return results
  }, [runOne])

  /** The person chose (or confirmed) the Job of a PDF: it is filed there and its Drafts are created. */
  const chooseJob = useCallback(async (key, jobId) => {
    const item = items.find((candidate) => candidate.key === key)
    if (!item?.file) return {}
    patch(key, { busy: true, error: '' })
    try {
      await assignPoFile(item.file.id, jobId)
      hintsRef.current = [...hintsRef.current, ...item.orders.map((order) => ({
        jobId, project: order.project, community: order.community, builder: order.builder,
      }))]
      patch(key, { jobId, jobReason: '', jobChosen: true, file: { ...item.file, jobId }, outcomes: {} })
      const outcomes = await createDrafts(key, item.orders, jobId)
      patch(key, { busy: false })
      return outcomes
    } catch (assignError) {
      patch(key, { busy: false, error: assignError.message })
      return {}
    }
  }, [items, patch, createDrafts])

  /** Creates the Draft of one order that was left ready (a PDF filed in an earlier visit). */
  const createDraft = useCallback(async (key, orderId) => {
    const item = items.find((candidate) => candidate.key === key)
    if (!item?.jobId) return {}
    return createDrafts(key, item.orders, item.jobId, orderId)
  }, [items, createDrafts])

  /** Creates the Draft of an order whose Lots another Extra / CO already charges: the person says it is other work. */
  const createAnyway = useCallback(async (key, orderId) => {
    const item = items.find((candidate) => candidate.key === key)
    if (!item?.jobId) return {}
    return createDrafts(key, item.orders, item.jobId, orderId, { ignoreCharged: true })
  }, [items, createDrafts])

  /**
   * Writes the PO's number as the PO / CO # of the one Extra / CO that already charges its Lots (made by a
   * "Specific plan types" rule, typically): the PO is then the builder's paper for that charge.
   */
  const writePoNumber = useCallback(async (key, orderId) => {
    const item = items.find((candidate) => candidate.key === key)
    const order = item?.orders.find((candidate) => String(candidate.id) === String(orderId))
    const outcome = item?.outcomes[orderId]
    const target = poNumberTarget(outcome)
    if (!order?.number || !target) return
    setOutcome(key, orderId, { ...outcome, writing: true, error: '' })
    try {
      await setChangeOrderPoCoNumber(toSetPoCoNumberRpc(target.id, order.number))
      toast(`PO ${order.number} added to ${target.number || 'its Extra / CO'}.`)
      setOutcome(key, orderId, {
        state: 'exists',
        changeOrders: [{ ...target, poCoNumber: order.number }],
        written: true,
      })
    } catch (writeError) {
      setOutcome(key, orderId, { ...outcome, writing: false, error: writeError.message })
    }
  }, [items, setOutcome, toast])

  /** Reads a PDF again (a reading that failed, or one to refresh). */
  const readAgain = useCallback(async (key) => {
    const item = items.find((candidate) => candidate.key === key)
    if (!item?.file) return
    patch(key, { phase: 'reading', error: '', busy: true })
    try {
      await readPoFile(item.file.id)
      const file = (await getPoFile(item.file.id)) ?? item.file
      const orders = await listFilePoOrders(file.id)
      if (orders.length === 0) {
        patch(key, { file, phase: 'failed', busy: false, error: 'No order was found in this PDF. Create the Extra / CO by hand.' })
        return
      }
      const match = file.jobId ? null : matchPoJob({ orders, fileName: file.name }, jobsRef.current, hintsRef.current)
      patch(key, {
        file, orders, match, phase: 'ready', busy: false,
        outcomes: file.jobId ? await lookAt(orders, file.jobId) : {},
      })
    } catch (readError) {
      patch(key, { phase: 'failed', busy: false, error: readError.message })
    }
  }, [items, patch, lookAt])

  /** Deletes the PDF (and what was read from it). Extras / COs already created stay. */
  const remove = useCallback(async (key) => {
    const item = items.find((candidate) => candidate.key === key)
    if (!item) return
    if (item.file) await deletePoFile(item.file)
    setItems((current) => current.filter((candidate) => candidate.key !== key))
  }, [items])

  /** Takes a PDF off the screen without deleting it (it stays in Documents). */
  const dismiss = useCallback((key) => {
    setItems((current) => current.filter((candidate) => candidate.key !== key))
  }, [])

  const open = useCallback(async (key) => {
    const item = items.find((candidate) => candidate.key === key)
    if (!item?.file) return
    // The tab is opened before the wait, so the browser does not block it as a pop-up.
    const preview = window.open('', '_blank')
    if (preview) preview.opener = null
    try {
      const url = await poFileSignedUrl(item.file)
      if (preview) preview.location.href = url
      else window.location.assign(url)
    } catch (openError) {
      preview?.close()
      patch(key, { error: openError.message })
    }
  }, [items, patch])

  return {
    items, jobs, loading: loading || jobsLoading, error, canManage,
    reload, addFiles, chooseJob, createDraft, createAnyway, writePoNumber, readAgain, remove, dismiss, open,
  }
}
