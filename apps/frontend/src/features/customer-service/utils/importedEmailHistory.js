import { getCustomerServiceClock } from './dates.js'
import { importedEmailLinkLabel } from './emailInboxPresentation.js'
import { proposalQueueOf, requestLocationLabel, requestWorkflowStages } from './requestInbox.js'

// History → Imported emails (3 Dec 2026): the Outlook emails that already have a request,
// filtered on screen like the completed requests above them.
export const emptyImportedEmailFilters = { search: '', stage: 'all', from: '', to: '' }

export const notARequestStage = 'NOT_A_REQUEST'

const receivedTime = (item) => Date.parse(item.receivedAt ?? item.createdAt ?? '') || 0

// The California day the email arrived, for the From / To filters.
export function importedEmailReceivedDate(item) {
  const time = receivedTime(item)
  return time ? getCustomerServiceClock(new Date(time)).date : ''
}

// Each email with its request (when loaded) and the stage Requests shows for it, newest first.
export function importedEmailRows(items, requests = []) {
  const byId = new Map(requests.map((request) => [String(request.id), request]))
  return items.map((item) => {
    const request = byId.get(String(item.requestId)) ?? null
    // An email marked "Not a request" (H-10) has its own value in the Stage filter.
    const stage = item.state === 'DISMISSED' ? notARequestStage
      : request ? proposalQueueOf(request) : item.requestWorkflowStage || ''
    return { item, request, stage, date: importedEmailReceivedDate(item) }
  }).sort((left, right) => receivedTime(right.item) - receivedTime(left.item))
}

export function filterImportedEmails(rows, { search = '', stage = 'all', from = '', to = '' } = {}) {
  const query = search.trim().toLowerCase()
  return rows.filter(({ item, request, stage: rowStage, date }) => (!query || [
    item.subject, item.sender, item.requestFolio, importedEmailLinkLabel(item),
    request?.contactName, request ? requestLocationLabel(request) : '', request?.builderName,
  ].filter(Boolean).join(' ').toLowerCase().includes(query))
    && (stage === 'all' || rowStage === stage)
    && (!from || (Boolean(date) && date >= from))
    && (!to || (Boolean(date) && date <= to)))
}

// Only the stages the emails have, in the order Requests lists them.
export function importedEmailStageOptions(rows) {
  const present = new Set(rows.map((row) => row.stage))
  return [
    ...Object.entries(requestWorkflowStages)
      .filter(([value]) => present.has(value))
      .map(([value, stage]) => ({ value, label: stage.label })),
    ...(present.has(notARequestStage) ? [{ value: notARequestStage, label: 'Not a request' }] : []),
  ]
}
