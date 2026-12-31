import { effectiveRequestWorkflowStage } from './requestInbox.js'

// Possible duplicate warning (plan v2 step 1.1, decision D5, built 2 Dec 2026). Two open
// requests may be the same case when they share the Builder's order number, the house (Job
// and lot, or the address) or the email conversation. It only warns: it never blocks or
// merges, and a coordinator can mark a pair "Not a duplicate". The same owner alone does not
// count. A completed or closed request does not count either: the same house can have a new
// case months later.

export const duplicateReasonLabels = {
  ORDER: 'same order number',
  HOUSE: 'same house',
  THREAD: 'same email thread',
}

const settledStages = new Set(['COMPLETED', 'CLOSED'])

export function isOpenServiceRequest(request) {
  return !settledStages.has(effectiveRequestWorkflowStage(request))
}

const textKey = (value) => String(value ?? '')
  .normalize('NFD').replace(/[̀-ͯ]/gu, '')
  .toLowerCase().replace(/[^a-z0-9]+/gu, ' ').trim()

// "000030" and "30" are the same lot.
const lotKey = (value) => textKey(value).replace(/\b0+(?=\d)/gu, '')

// An order number counts with at least 5 letters or digits, one of them a digit: a short
// number such as "1194" is often a lot or a page, not the order.
export function orderNumberKey(value) {
  const key = String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/gu, '')
  return key.length >= 5 && /\d/u.test(key) ? key : ''
}

// The imports' rows as read from Supabase: the email conversation and the order numbers the
// email analysis combined from the email and its PDFs.
export function toDuplicateImportRows(rows = []) {
  return rows.filter((row) => row?.request_id != null).map((row) => ({
    requestId: Number(row.request_id),
    conversationId: typeof row.conversation_id === 'string' ? row.conversation_id : '',
    orderNumbers: Array.isArray(row.order_numbers) ? row.order_numbers.filter((value) => typeof value === 'string') : [],
  }))
}

export function notDuplicatePairKey(requestId, otherRequestId) {
  return [Number(requestId), Number(otherRequestId)].sort((left, right) => left - right).join(':')
}

function signalsOf(request, importRows) {
  const imports = request.id == null ? [] : importRows.filter((row) => row.requestId === Number(request.id))
  // A saved request keeps them (also in the light list); a New request draft has its extraction.
  const pdfOrders = request.workOrderNumbers ?? request.sourceDocument?.extraction?.structuredData?.document?.workOrderNumbers
  const orders = [...imports.flatMap((row) => row.orderNumbers), ...(Array.isArray(pdfOrders) ? pdfOrders : [])]
  const lot = lotKey(request.lotNumber)
  const address = textKey(request.address)
  return {
    orders: new Set(orders.map(orderNumberKey).filter(Boolean)),
    threads: new Set([...imports.map((row) => row.conversationId), request.conversationId].filter(Boolean)),
    house: request.jobId && lot ? `${request.jobId}:${lot}` : '',
    // A street number and a name at least: "Lot 70" alone is not an address.
    address: /\d/u.test(address) && /[a-z]{3}/u.test(address) ? address : '',
    builder: textKey(request.builderName),
  }
}

function reasonsBetween(mine, theirs) {
  const reasons = []
  const sameBuilder = !mine.builder || !theirs.builder || mine.builder === theirs.builder
  if (sameBuilder && [...mine.orders].some((key) => theirs.orders.has(key))) reasons.push('ORDER')
  if ((mine.house && mine.house === theirs.house) || (mine.address && mine.address === theirs.address)) {
    reasons.push('HOUSE')
  }
  if ([...mine.threads].some((id) => theirs.threads.has(id))) reasons.push('THREAD')
  return reasons
}

const byStrength = (left, right) => right.reasons.length - left.reasons.length
  || String(left.request.createdAt ?? '').localeCompare(String(right.request.createdAt ?? ''))

// The open requests that may be the same case as `request`, strongest first. `request` can be
// a saved request or a New request draft (no id yet: { jobId, lotNumber, address, builderName,
// sourceDocument }).
export function findPossibleDuplicates(request, requests = [], { importRows = [], notDuplicatePairs = [] } = {}) {
  if (!request || !isOpenServiceRequest(request)) return []
  const dismissed = new Set(notDuplicatePairs.map(({ requestId, otherRequestId }) => (
    notDuplicatePairKey(requestId, otherRequestId))))
  const mine = signalsOf(request, importRows)
  return requests
    .filter((other) => other.id !== request.id && isOpenServiceRequest(other)
      && !(request.id != null && dismissed.has(notDuplicatePairKey(request.id, other.id))))
    .map((other) => ({ request: other, reasons: reasonsBetween(mine, signalsOf(other, importRows)) }))
    .filter((match) => match.reasons.length > 0)
    .sort(byStrength)
}

// Every open request with its possible duplicates, for the lists. Each request's signals are
// read once.
export function possibleDuplicatesByRequest(requests = [], { importRows = [], notDuplicatePairs = [] } = {}) {
  const open = requests.filter(isOpenServiceRequest)
  const signals = new Map(open.map((request) => [request.id, signalsOf(request, importRows)]))
  const dismissed = new Set(notDuplicatePairs.map(({ requestId, otherRequestId }) => (
    notDuplicatePairKey(requestId, otherRequestId))))
  const result = new Map()
  open.forEach((request, index) => {
    open.slice(index + 1).forEach((other) => {
      if (dismissed.has(notDuplicatePairKey(request.id, other.id))) return
      const reasons = reasonsBetween(signals.get(request.id), signals.get(other.id))
      if (!reasons.length) return
      result.set(request.id, [...(result.get(request.id) ?? []), { request: other, reasons }])
      result.set(other.id, [...(result.get(other.id) ?? []), { request, reasons }])
    })
  })
  result.forEach((matches) => matches.sort(byStrength))
  return result
}

export function possibleDuplicateText({ request, reasons }) {
  return `${request.requestNumber} · ${reasons.map((reason) => duplicateReasonLabels[reason]).join(', ')}`
}
