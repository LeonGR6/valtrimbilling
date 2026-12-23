import { createCustomerServiceEmailImportRepository, safeEmailWebLink } from './customerServiceEmailImportRepository.js'
import { emailImportProblemCause, emailImportProblemTitle } from '../utils/emailImportProblems.js'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// DISMISSED: marked "Not a request" (finding H-10, 14 Dec 2026).
const states = new Set(['PROCESSING', 'REQUIRES_ACTION', 'REGISTERED', 'DISMISSED'])
const kinds = new Set(['IMPORT', 'FOLDER_MESSAGE'])
const text = (value) => typeof value === 'string' ? value.trim() : ''
const positiveId = (value) => Number.isSafeInteger(value) && value > 0
const date = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null

export function toEmailInboxItem(row) {
  if (!row || !uuid.test(row.id) || !kinds.has(row.sourceKind) || !states.has(row.state)
    || !Number.isSafeInteger(row.resolutionVersion) || row.resolutionVersion < 0
    || !date(row.updatedAt) || (row.requestId != null && !positiveId(row.requestId))
    || (row.state === 'REGISTERED' && (!positiveId(row.requestId) || !text(row.requestFolio)))) {
    throw new Error('The email status could not be confirmed. Refresh the inbox.')
  }
  const sender = row.sender?.emailAddress ?? row.sender
  return {
    id: row.id, sourceKind: row.sourceKind, state: row.state,
    subject: text(row.subject) || 'Subject not yet available',
    metadataPending: row.sourceKind === 'FOLDER_MESSAGE' && !text(row.subject) && !row.sender && !row.receivedAt,
    sender: typeof sender === 'string' ? text(sender) : [text(sender?.name), text(sender?.address)].filter(Boolean).join(' · '),
    webLink: safeEmailWebLink(row.webLink), reasonCode: text(row.reasonCode),
    errorMessage: row.errorMessage ? emailImportProblemTitle(row.reasonCode) : '',
    errorCause: emailImportProblemCause(row.errorMessage),
    createdAt: date(row.createdAt), updatedAt: row.updatedAt, receivedAt: date(row.receivedAt), lastAttemptAt: date(row.lastAttemptAt),
    requestId: row.requestId ?? null, requestFolio: text(row.requestFolio), requestWorkflowStage: text(row.requestWorkflowStage),
    previousRequestFolio: text(row.previousRequestFolio), confirmedAt: date(row.confirmedAt),
    resolutionVersion: row.resolutionVersion, importStatus: text(row.importStatus), sourceStatus: text(row.sourceStatus),
    importUpdatedAt: date(row.importUpdatedAt), nextAttemptAt: date(row.nextAttemptAt),
    dismissedAt: date(row.dismissedAt), dismissedBy: text(row.dismissedBy),
  }
}

// An email that no longer needs anyone: it has its request, or it was marked "Not a request".
export const emailInboxItemResolved = (item) => ['REGISTERED', 'DISMISSED'].includes(item?.state)

export function toEmailInboxCounts(row) {
  if (!row || !['processing', 'requiresAction', 'unmatched', 'importIssues', 'registered', 'total'].every((key) => Number.isSafeInteger(row[key]) && row[key] >= 0)
    || row.processing + row.requiresAction + row.registered !== row.total
    || row.unmatched + row.importIssues !== row.requiresAction || typeof row.revision !== 'string') {
    throw new Error('Email counts could not be confirmed. Refresh the inbox.')
  }
  // The emails marked "Not a request" are counted apart, outside the total (H-10). A server
  // without that change does not send them.
  const dismissed = row.dismissed ?? 0
  if (!Number.isSafeInteger(dismissed) || dismissed < 0) throw new Error('Email counts could not be confirmed. Refresh the inbox.')
  return { processing: row.processing, requiresAction: row.requiresAction, unmatched: row.unmatched, importIssues: row.importIssues,
    registered: row.registered, dismissed, total: row.total, revision: row.revision }
}

export function emailInboxImportReceipt(item) {
  return { id: item.id, subject: item.subject, originalSubject: item.subject, sender: item.sender, originalSender: item.sender,
    status: item.importStatus, sourceStatus: item.sourceStatus, updatedAt: item.importUpdatedAt,
    requestId: item.requestId, requestFolio: item.requestFolio, errorCode: item.reasonCode, errorMessage: item.errorMessage,
    webLink: item.webLink, nextAttemptAt: item.nextAttemptAt }
}

export function createCustomerServiceEmailInboxRepository({ getClient }) {
  const imports = createCustomerServiceEmailImportRepository({ getClient })
  async function rpc(name, args) {
    const client = await getClient()
    const { data, error } = await client.rpc(name, args)
    if (error) {
      const messages = {
        '42501': 'Your session does not have permission for this operation.',
        '40001': 'The email changed during review. Refresh and check its result.',
        '55000': 'The email is being processed or already has another result. Refresh before continuing.',
        P0002: 'The email or request is no longer available. Refresh the inbox.',
      }
      throw new Error(messages[error.code] || 'The operation could not be confirmed. Refresh the status before repeating it.', { cause: error })
    }
    return data
  }
  function identity(item) {
    if (!uuid.test(item?.id) || !kinds.has(item?.sourceKind)) throw new Error('The selected email is invalid.')
  }
  async function list({ state = null, limit = 10, offset = 0 } = {}) {
    if ((state !== null && !states.has(state)) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100
      || !Number.isSafeInteger(offset) || offset < 0) throw new Error('The email query is invalid.')
    const data = await rpc('list_customer_service_email_inbox', { p_state: state, p_limit: limit, p_offset: offset })
    if (!Array.isArray(data) || data.length > limit) throw new Error('The email list could not be read.')
    const rows = data.map(toEmailInboxItem)
    if (rows.some((row) => state && row.state !== state)
      || new Set(rows.map((row) => `${row.sourceKind}:${row.id}`)).size !== rows.length) throw new Error('The email list changed. Refresh the view.')
    return rows
  }
  return {
    async count() { return toEmailInboxCounts(await rpc('count_customer_service_email_inbox', {})) },
    list,
    // Every email in one state, 100 per call, so a list filtered on screen sees all of them
    // (History → Imported emails, 3 Dec 2026). An email that moves between calls is kept once.
    // { items, complete }: complete is false when there are more than max, so the list says it
    // shows only the newest (finding H-18, 14 Dec 2026).
    async listAll({ state = null, max = 2000 } = {}) {
      const rows = new Map()
      let complete = false
      for (let offset = 0; offset < max; offset += 100) {
        const page = await list({ state, limit: Math.min(100, max - offset), offset })
        for (const row of page) rows.set(`${row.sourceKind}:${row.id}`, row)
        if (page.length < Math.min(100, max - offset)) {
          complete = true
          break
        }
      }
      if (!complete) complete = (await list({ state, limit: 1, offset: max })).length === 0
      return { items: [...rows.values()], complete }
    },
    async read(item) {
      identity(item)
      const data = await rpc('read_customer_service_email_inbox_item', { p_source_kind: item.sourceKind, p_id: item.id })
      if (data?.id !== item.id || data?.sourceKind !== item.sourceKind) throw new Error('The email is no longer in this inbox. Refresh the view.')
      return toEmailInboxItem(data)
    },
    async retry(item) {
      identity(item)
      if (item.sourceKind !== 'IMPORT') throw new Error('This email does not yet have an analysis to retry.')
      return imports.retry(emailInboxImportReceipt(item))
    },
    // Finding H-10 (14 Dec 2026): an email in review that is not a service request leaves review.
    // It cannot be undone.
    async dismiss(item) {
      identity(item)
      if (item.state !== 'REQUIRES_ACTION') throw new Error('Only an email that needs review can be marked as not a request.')
      const data = await rpc('dismiss_customer_service_email', { p_source_kind: item.sourceKind, p_id: item.id })
      if (data?.id !== item.id || data.sourceKind !== item.sourceKind || data.state !== 'DISMISSED') {
        throw new Error('The email was not marked. Refresh the email status.')
      }
      return toEmailInboxItem(data)
    },
    async confirm(item, requestId) {
      identity(item)
      if (item.sourceKind !== 'FOLDER_MESSAGE' || item.state !== 'REQUIRES_ACTION' || !positiveId(requestId)
        || !Number.isSafeInteger(item.resolutionVersion) || item.resolutionVersion < 0) throw new Error('Select a pending email and an existing request.')
      const data = await rpc('confirm_customer_service_email_request', {
        p_message_id: item.id, p_request_id: requestId, p_expected_version: item.resolutionVersion,
      })
      if (data?.id !== item.id || data.state !== 'REGISTERED' || data.requestId !== requestId || !text(data.requestFolio)) {
        throw new Error('The match was not confirmed. Refresh the email status.')
      }
      return data
    },
  }
}
