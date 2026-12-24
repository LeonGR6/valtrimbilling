import test from 'node:test'
import assert from 'node:assert/strict'
import { createCustomerServiceEmailInboxRepository, toEmailInboxItem, toEmailInboxCounts } from '../src/features/customer-service/services/customerServiceEmailInboxRepository.js'
import { createCustomerServiceEmailInboxStore } from '../src/features/customer-service/context/customerServiceEmailInboxStore.js'
import { toCustomerServiceIntakeRecord } from '../src/features/customer-service/services/customerServiceIntakeRecord.js'
import { canRetryInboxItem, emailInboxActions, emailInboxItemState, emailInboxReason, emailInboxAttention, emailInboxLayout, emailInboxRequestLabel, emailInboxRequestStage, importedEmailLinkLabel } from '../src/features/customer-service/utils/emailInboxPresentation.js'

const id = '11111111-1111-4111-8111-111111111111'
const otherId = '22222222-2222-4222-8222-222222222222'
const stamp = '2026-11-02T17:00:00Z'
const row = (extra = {}) => ({ id, sourceKind: 'IMPORT', state: 'REQUIRES_ACTION', reasonCode: 'ANALYSIS_INCOMPLETE',
  subject: 'Real warranty email', sender: { emailAddress: { name: 'Builder', address: 'builder@example.com' } },
  createdAt: stamp, updatedAt: stamp, importUpdatedAt: stamp, importStatus: 'NEEDS_ATTENTION', sourceStatus: 'AVAILABLE',
  resolutionVersion: 0, requestId: null, requestFolio: null, ...extra })
const counts = (requiresAction = 1, registered = 0) => ({ requiresAction, registered, processing: 0, unmatched: 0, importIssues: requiresAction,
  total: requiresAction + registered, revision: `${requiresAction}:${registered}` })
const success = (extra = {}) => toEmailInboxItem(row({ state: 'REGISTERED', importStatus: 'PROCESSED',
  requestId: 1031, requestFolio: 'CS-2031', requestWorkflowStage: 'NEEDS_REVIEW', reasonCode: null, ...extra }))
function fixture() {
  let item = toEmailInboxItem(row())
  let failRead = false, failCounts = false
  const calls = []
  const repository = {
    count: async () => { if (failCounts) throw new Error('Count unavailable'); return item.state === 'REGISTERED' ? counts(0, 1) : counts() },
    list: async ({ state }) => { calls.push('list'); return !state || state === item.state ? [item] : [] },
    read: async () => { calls.push('read'); if (failRead) throw new Error('Read unavailable'); return item },
    retry: async () => { calls.push('retry'); item = success(); return { requestId: 1031, status: 'PROCESSED' } },
    confirm: async () => { calls.push('confirm'); item = success({ sourceKind: 'FOLDER_MESSAGE' }); return { requestId: 1031, state: 'REGISTERED' } },
  }
  return { repository, calls, store: createCustomerServiceEmailInboxStore(repository),
    get item() { return item }, set item(value) { item = value },
    set failRead(value) { failRead = value }, set failCounts(value) { failCounts = value } }
}
function deferred() { let resolve; const promise = new Promise((r) => { resolve = r }); return { promise, resolve } }

test('inbox projection includes readable metadata and strips bodies, binary transport, provider IDs and leases', () => {
  const item = toEmailInboxItem(row({ provider_message_id: 'PRIVATE', body: 'BODY', bytes: [1], worker_token: 'PRIVATE',
    sender: { emailAddress: { name: 'Builder', address: 'b@example.com', contentBytes: 'PRIVATE' } } }))
  assert.equal(item.sender, 'Builder · b@example.com')
  assert.equal(JSON.stringify(item).includes('PRIVATE'), false)
  assert.equal(JSON.stringify(item).includes('BODY'), false)
  assert.equal(toEmailInboxItem(row({ subject: null })).subject, 'Subject not yet available')
})
test('a registered badge requires an actual request ID and folio, and malformed counters stay unknown', () => {
  for (const invalid of [row({ state: 'REGISTERED' }), row({ state: 'REGISTERED', requestId: 1031 }), row({ state: 'WRONG' }), row({ resolutionVersion: -1 })]) {
    assert.throws(() => toEmailInboxItem(invalid), /confirmed/)
  }
  for (const invalid of [null, { ...counts(), total: 20 }, { ...counts(), requiresAction: '1' },
    { ...counts(), unmatched: 1 }, { ...counts(), importIssues: undefined }, { ...counts(), unmatched: -1 }]) assert.throws(() => toEmailInboxCounts(invalid))
})

test('two unmatched originals are emails to match, not two failed requests; real import issues remain visible', () => {
  const totals = toEmailInboxCounts({ ...counts(2, 3), unmatched: 2, importIssues: 0 })
  assert.deepEqual(emailInboxAttention(totals), { severity: 'warning', title: '2 Outlook emails need review', detail: '2 to match' })
  assert.deepEqual(emailInboxItemState(row({ sourceKind: 'FOLDER_MESSAGE', reasonCode: 'NO_IMPORT' })),
    { label: 'Unmatched email', color: 'info' })
  assert.deepEqual(emailInboxItemState(row()), { label: 'Import issue', color: 'warning' })
  assert.deepEqual(emailInboxItemState(row({ sourceKind: 'FOLDER_MESSAGE', reasonCode: 'LINKED_REQUEST_REMOVED' })),
    { label: 'Request link missing', color: 'warning' })
  // An old reply of the same conversation links itself (1 Dec 2026) and needs no review.
  const linked = row({ sourceKind: 'FOLDER_MESSAGE', state: 'REGISTERED', reasonCode: 'SAME_CONVERSATION', requestFolio: 'CS-4390' })
  assert.deepEqual(emailInboxItemState(linked), { label: 'Linked automatically', color: 'success' })
  assert.equal(emailInboxReason(linked), 'Linked automatically: it is part of the same email conversation as CS-4390.')
  assert.equal(importedEmailLinkLabel(linked), 'Linked automatically: same conversation')
  assert.equal(emailInboxAttention({ ...totals, requiresAction: 3, importIssues: 1 }).detail, '2 to match · 1 with an import issue')
  // Requests shows nothing while no email needs anyone; registered emails are listed in History (3 Dec 2026).
  assert.equal(emailInboxAttention(counts(0, 3)), null)
  assert.equal(emailInboxAttention(null), null)
  assert.deepEqual(emailInboxAttention({ ...counts(0, 3), processing: 1, total: 4 }), { severity: 'info',
    title: '1 Outlook email is being imported', detail: 'Its request appears in the list when ready.' })
  assert.equal(emailInboxAttention({ ...counts(1, 3), processing: 2, total: 6 }).detail, '1 with an import issue · 2 being imported')
  assert.equal(emailInboxAttention(counts(1)).title, '1 Outlook email needs review')
})

test('matching reads and captures the current version without selecting a target or mutating', async () => {
  const f = fixture()
  const stale = toEmailInboxItem(row({ sourceKind: 'FOLDER_MESSAGE', reasonCode: 'NO_IMPORT', resolutionVersion: 1 }))
  f.item = { ...stale, resolutionVersion: 3 }
  assert.equal((await f.store.select(stale)).resolutionVersion, 3)
  assert.deepEqual(f.calls, ['read'])
  f.failRead = true
  assert.equal(await f.store.select(stale), null)
  assert.equal(f.store.getSnapshot().selected, null)
  const read = deferred()
  f.repository.read = () => read.promise
  const selection = f.store.select(stale)
  f.store.clearSelection()
  read.resolve(f.item)
  assert.equal(await selection, null)
  assert.equal(f.store.getSnapshot().selected, null)
})

test('Match existing request lists and finds a saved request by its address, or by its lot (15 Dec 2026)', () => {
  // As the database returns it, so the label reads the fields a saved request really has.
  const saved = (property) => toCustomerServiceIntakeRecord({
    light: true, request: { id: 3, folio: 'CS-2003', workflow_stage: 'READY_TO_PROPOSE' }, community: 'Solana', property,
    contacts: [{ role: 'PRIMARY', name: 'Ana Ruiz' }], items: [], workflowHistory: [],
  })
  assert.equal(emailInboxRequestLabel(saved({ address: '103 Oak St', lot_number: '63' })), 'CS-2003 · Ana Ruiz · Solana · 103 Oak St')
  assert.equal(emailInboxRequestLabel(saved({ lot_number: '63' })), 'CS-2003 · Ana Ruiz · Solana · Lot 63')
  assert.equal(emailInboxRequestLabel({ requestNumber: 'CS-2004', contactName: 'Ana Ruiz' }), 'CS-2004 · Ana Ruiz')
})

test('the details of an email open under it, and a reload keeps the list while they are open (15 Dec 2026)', () => {
  const first = toEmailInboxItem(row()), second = toEmailInboxItem(row({ id: otherId }))
  const layout = (state, clicked = null) => emailInboxLayout({ items: [first, second], loading: false, selected: null,
    detailLoading: false, detailError: null, ...state }, clicked)
  assert.deepEqual(layout({}, first), { opened: null, inList: false, listLoading: false }, 'closed details stay closed')
  assert.equal(layout({ loading: true }).listLoading, true)
  // Asked for, read and failed: always at the email that was clicked.
  assert.deepEqual(layout({ detailLoading: true }, second), { opened: second, inList: true, listLoading: false })
  assert.equal(layout({ detailError: 'Read unavailable' }, second).opened, second)
  assert.deepEqual(layout({ selected: { ...second }, loading: true }, second), { opened: second, inList: true, listLoading: false })
  // The same id from another source is another email.
  assert.equal(layout({ selected: { ...second, sourceKind: 'FOLDER_MESSAGE' } }).inList, false)
  // Registered meanwhile: it left the list, so its details go after it.
  assert.deepEqual(layout({ items: [first], selected: second, loading: true }, second), { opened: second, inList: false, listLoading: false })
})

test('stored diagnostic text is rendered as English product copy, preserving original email metadata', () => {
  const item = toEmailInboxItem(row({ subject: 'Solicitud original', errorMessage: 'Error interno PRIVATE_TOKEN' }))
  assert.equal(item.subject, 'Solicitud original')
  assert.equal(item.errorMessage, 'Required details are missing to create the request')
  assert.doesNotMatch(JSON.stringify(item), /PRIVATE_TOKEN|Error interno/)
})
test('read and confirmation use opaque identities, exact target and the version the user reviewed', async () => {
  const calls = []
  const item = toEmailInboxItem(row({ sourceKind: 'FOLDER_MESSAGE', reasonCode: 'NO_IMPORT', resolutionVersion: 2 }))
  const repository = createCustomerServiceEmailInboxRepository({ getClient: async () => ({ rpc: async (name, args) => {
    calls.push({ name, args })
    return { data: name.startsWith('confirm_') ? { id, state: 'REGISTERED', requestId: 1031, requestFolio: 'CS-2031' } : row({ sourceKind: 'FOLDER_MESSAGE' }) }
  } }) })
  await repository.read(item)
  await repository.confirm(item, 1031)
  assert.deepEqual(calls, [
    { name: 'read_customer_service_email_inbox_item', args: { p_source_kind: 'FOLDER_MESSAGE', p_id: id } },
    { name: 'confirm_customer_service_email_request', args: { p_message_id: id, p_request_id: 1031, p_expected_version: 2 } },
  ])
})
test('wrong confirmations, missing items and mixed-state/duplicate lists cannot be presented as success', async () => {
  for (const data of [null, row({ id: otherId }), { id, state: 'REGISTERED', requestId: 77, requestFolio: 'CS-1077' }]) {
    const repository = createCustomerServiceEmailInboxRepository({ getClient: async () => ({ rpc: async () => ({ data }) }) })
    await assert.rejects(repository.read(toEmailInboxItem(row())))
    await assert.rejects(repository.confirm(toEmailInboxItem(row({ sourceKind: 'FOLDER_MESSAGE' })), 1031))
  }
  for (const data of [[row(), row()], [row({ state: 'PROCESSING' })]]) {
    const repository = createCustomerServiceEmailInboxRepository({ getClient: async () => ({ rpc: async () => ({ data }) }) })
    await assert.rejects(repository.list({ state: 'REQUIRES_ACTION' }))
  }
})
test('permission and stale errors are actionable and never expose raw server diagnostics', async () => {
  for (const code of ['42501', '40001', '55000', 'P0002', 'OTHER']) {
    const repository = createCustomerServiceEmailInboxRepository({ getClient: async () => ({ rpc: async () => ({ error: { code, message: 'PRIVATE_TOKEN' } }) }) })
    await assert.rejects(repository.count(), (error) => !error.message.includes('PRIVATE_TOKEN'))
  }
})
test('successful retry verifies stored state, clears pending counters and keeps the visible success/folio', async () => {
  const f = fixture()
  await f.store.refresh()
  await f.store.select(f.item)
  f.calls.length = 0
  await f.store.act('RETRY', f.item)
  assert.deepEqual(f.calls.slice(0, 2), ['retry', 'read'])
  assert.equal(f.store.getSnapshot().result.requestFolio, 'CS-2031')
  assert.equal(f.store.getSnapshot().result.requestWorkflowStage, 'NEEDS_REVIEW')
  assert.equal(f.store.getSnapshot().counts.requiresAction, 0)
  assert.equal(f.store.getSnapshot().items.length, 0)
  assert.equal(f.store.getSnapshot().selected.state, 'REGISTERED')
})
test('a worker success response with an unconfirmed stored result never shows a green registered result', async () => {
  const f = fixture()
  f.repository.retry = async () => ({ requestId: 1031, status: 'PROCESSED' })
  await f.store.act('RETRY', f.item)
  assert.equal(f.store.getSnapshot().result.state, 'REQUIRES_ACTION')
  f.failRead = true
  await f.store.act('RETRY', f.item)
  assert.equal(f.store.getSnapshot().result, null)
  assert.match(f.store.getSnapshot().actionError, /could not be checked/)
})
test('a lost confirmation response is reconciled by reading its durable result without repeating the mutation', async () => {
  const f = fixture()
  f.item = toEmailInboxItem(row({ sourceKind: 'FOLDER_MESSAGE', reasonCode: 'NO_IMPORT' }))
  let mutations = 0
  f.repository.confirm = async () => { mutations++; f.item = success({ sourceKind: 'FOLDER_MESSAGE' }); throw new Error('Network response lost') }
  await f.store.act('CONFIRM', f.item, 1031)
  assert.equal(f.store.getSnapshot().actionError, null)
  assert.equal(f.store.getSnapshot().result.requestId, 1031)
  assert.equal(mutations, 1)
})
test('a competing confirmed target is shown as changed, never as the target the user selected', async () => {
  const f = fixture()
  f.repository.confirm = async () => { f.item = success({ sourceKind: 'FOLDER_MESSAGE', requestId: 77, requestFolio: 'CS-1077' }); throw new Error('Conflict') }
  await f.store.act('CONFIRM', f.item, 1031)
  assert.equal(f.store.getSnapshot().result, null)
  assert.match(f.store.getSnapshot().actionError, /another request/)
  assert.equal(f.store.getSnapshot().selected.requestId, 77)
})
test('a counter refresh failure preserves verified success while counters remain unknown', async () => {
  const f = fixture()
  f.failCounts = true
  await f.store.act('RETRY', f.item)
  assert.equal(f.store.getSnapshot().result.requestFolio, 'CS-2031')
  assert.equal(f.store.getSnapshot().counts, null)
  assert.equal(f.store.getSnapshot().error, 'Count unavailable')
})
test('automatic completion refreshes a selected pending detail and replaces it with the stored success', async () => {
  const f = fixture()
  await f.store.select(f.item)
  f.item = success()
  await f.store.refresh()
  assert.equal(f.store.getSnapshot().selected.state, 'REGISTERED')
  assert.equal(f.store.getSnapshot().result.requestFolio, 'CS-2031')
})

test('refreshing an initially unconfirmed action clears its old warning once the stored result is available', async () => {
  const f = fixture()
  let retries = 0
  f.repository.retry = async () => { retries++; f.item = success(); f.failRead = true }
  await f.store.act('RETRY', f.item)
  assert.equal(f.store.getSnapshot().result, null)
  assert.match(f.store.getSnapshot().actionError, /could not be checked/)
  f.failRead = false
  await f.store.refresh()
  assert.equal(f.store.getSnapshot().result.requestFolio, 'CS-2031')
  assert.equal(f.store.getSnapshot().actionError, null)
  assert.equal(f.store.getSnapshot().unconfirmedAction, null)
  assert.equal(retries, 1)
})
test('a pending continuation remains processing and a later removed link removes stale success', async () => {
  const f = fixture()
  f.repository.retry = async () => { f.item = toEmailInboxItem(row({ state: 'PROCESSING', importStatus: 'PENDING' })) }
  await f.store.act('RETRY', f.item)
  assert.equal(f.store.getSnapshot().result.state, 'PROCESSING')
  f.item = success()
  await f.store.refresh()
  f.item = toEmailInboxItem(row({ reasonCode: 'LINKED_REQUEST_REMOVED' }))
  await f.store.refresh()
  assert.equal(f.store.getSnapshot().result.state, 'REQUIRES_ACTION')
})
test('repeated clicks cannot overlap a paid retry and canceled account loads cannot publish results', async () => {
  const f = fixture()
  const wait = deferred()
  let mutations = 0
  f.repository.retry = async () => { mutations++; await wait.promise; f.item = success() }
  const first = f.store.act('RETRY', f.item)
  assert.equal(await f.store.act('RETRY', f.item), null)
  f.store.cancelLoads()
  wait.resolve()
  await first
  assert.equal(mutations, 1)
  assert.equal(f.store.getSnapshot().result, null)
})
test('late page responses cannot replace a newer filter and an empty final page clamps safely', async () => {
  const f = fixture()
  const wait = deferred()
  f.repository.list = ({ state }) => state === 'PROCESSING' ? wait.promise : Promise.resolve([])
  const first = f.store.refresh('PROCESSING')
  await f.store.refresh('REGISTERED')
  wait.resolve([toEmailInboxItem(row({ state: 'PROCESSING' }))])
  await first
  assert.equal(f.store.getSnapshot().filter, 'REGISTERED')
  assert.deepEqual(f.store.getSnapshot().items, [])
  await f.store.refresh('REQUIRES_ACTION', 5)
  assert.equal(f.store.getSnapshot().page, 0)
})
test('opening the Requests bar picks a filter without loading, and hiding it clears the last result (3 Dec 2026)', async () => {
  const f = fixture()
  f.store.setFilter('PROCESSING')
  assert.deepEqual([f.store.getSnapshot().filter, f.store.getSnapshot().page, f.calls.length], ['PROCESSING', 0, 0])
  await f.store.act('RETRY', f.item)
  assert.equal(f.store.getSnapshot().result.requestFolio, 'CS-2031')
  f.store.dismissResult()
  assert.equal(f.store.getSnapshot().result, null)
  assert.equal(f.store.getSnapshot().actionError, null)
})
test('retry availability honors due time and successful import state stays distinct from human review', () => {
  const now = Date.parse(stamp)
  assert.equal(canRetryInboxItem(toEmailInboxItem(row()), now), true)
  assert.equal(canRetryInboxItem(toEmailInboxItem(row({ nextAttemptAt: '2026-11-02T18:00:00Z' })), now), false)
  assert.equal(canRetryInboxItem(success(), now), false)
  // Finding 13: an email whose files could not be saved can be retried; a rejected one cannot.
  const unsaved = toEmailInboxItem(row({ sourceStatus: 'UPLOADING', reasonCode: 'SOURCE_STORAGE_FAILED' }))
  assert.equal(canRetryInboxItem(unsaved, now), true)
  assert.match(emailInboxReason(unsaved), /files of this email could not be saved .* Retry to save them/)
  assert.equal(canRetryInboxItem(toEmailInboxItem(row({ sourceStatus: 'REJECTED' })), now), false)
  assert.equal(canRetryInboxItem(toEmailInboxItem(row({ sourceKind: 'FOLDER_MESSAGE' })), now), false)
  assert.equal(emailInboxRequestStage('NEEDS_REVIEW'), 'Awaiting human review')
  assert.match(emailInboxReason(toEmailInboxItem(row({ sourceKind: 'FOLDER_MESSAGE', reasonCode: 'NO_IMPORT' }))), /match it to that request/)
})

test('an import issue shows the cause the worker kept, and nothing else of the stored text (M6)', () => {
  const item = toEmailInboxItem(row({
    reasonCode: 'WORKER_ERROR',
    errorMessage: 'The automatic import could not be completed. Review the analysis and the original email. Cause: 23514: new row violates check constraint',
  }))
  assert.equal(item.errorMessage, 'Processing needs review')
  assert.equal(item.errorCause, '23514: new row violates check constraint')
  // Old messages without a cause show nothing more.
  assert.equal(toEmailInboxItem(row({ errorMessage: 'Error interno PRIVATE_TOKEN' })).errorCause, '')
  assert.equal(toEmailInboxItem(row({ errorMessage: null })).errorCause, '')
})

// Finding H-10 (14 Dec 2026): an email in review that is not a service request.
const dismissedRow = (extra = {}) => row({ state: 'DISMISSED', dismissedAt: '2026-12-14T17:30:00Z', dismissedBy: 'Victor Ruiz', ...extra })

test('an email marked "Not a request" reads with who marked it and when, and its counts stay compatible (H-10)', () => {
  const item = toEmailInboxItem(dismissedRow())
  assert.equal(item.state, 'DISMISSED')
  assert.equal(item.dismissedBy, 'Victor Ruiz')
  assert.equal(item.dismissedAt, '2026-12-14T17:30:00Z')
  assert.deepEqual(emailInboxItemState(item), { label: 'Not a request', color: 'neutral' })
  assert.match(emailInboxReason(item), /^Marked as not a request by Victor Ruiz on .+\. It is listed in History, under Imported emails\.$/)
  assert.equal(importedEmailLinkLabel(item), 'Not a request: marked by Victor Ruiz')
  // Counted apart from the total; a server without the change sends no "dismissed".
  assert.equal(toEmailInboxCounts({ ...counts(1, 2), dismissed: 3 }).dismissed, 3)
  assert.equal(toEmailInboxCounts(counts(1, 2)).dismissed, 0)
  assert.throws(() => toEmailInboxCounts({ ...counts(1, 2), dismissed: -1 }), /could not be confirmed/)
})

test('marking an email sends its identity and accepts only a stored "Not a request" (H-10)', async () => {
  const calls = []
  let answer = dismissedRow({ sourceKind: 'FOLDER_MESSAGE', reasonCode: 'NO_IMPORT' })
  const repository = createCustomerServiceEmailInboxRepository({ getClient: async () => ({ rpc: async (name, args) => {
    calls.push({ name, args })
    return { data: answer }
  } }) })
  const item = toEmailInboxItem(row({ sourceKind: 'FOLDER_MESSAGE', reasonCode: 'NO_IMPORT' }))
  assert.equal((await repository.dismiss(item)).state, 'DISMISSED')
  assert.deepEqual(calls, [{ name: 'dismiss_customer_service_email', args: { p_source_kind: 'FOLDER_MESSAGE', p_id: id } }])
  answer = row({ sourceKind: 'FOLDER_MESSAGE' })
  await assert.rejects(repository.dismiss(item), /was not marked/)
  // Only an email that still needs review.
  await assert.rejects(repository.dismiss(success()), /Only an email that needs review/)
  assert.equal(calls.length, 2)
})

test('the inbox shows a marked email as done, without a warning, and it leaves the review list (H-10)', async () => {
  const f = fixture()
  f.repository.dismiss = async () => { f.calls.push('dismiss'); f.item = toEmailInboxItem(dismissedRow()); return f.item }
  await f.store.refresh()
  await f.store.select(f.item)
  f.calls.length = 0
  await f.store.act('DISMISS', f.item)
  assert.deepEqual(f.calls.slice(0, 2), ['dismiss', 'read'])
  const snapshot = f.store.getSnapshot()
  assert.equal(snapshot.result.state, 'DISMISSED')
  assert.equal(snapshot.actionError, null)
  assert.equal(snapshot.selected.state, 'DISMISSED')
  assert.equal(snapshot.items.length, 0)
  assert.equal(snapshot.busy, false)
})

// Finding 33 (23 Dec 2026): the list has the buttons, not only the details.
test('an email in review lists what can be done with it, and the others nothing', () => {
  const kinds = (extra, now) => emailInboxActions(toEmailInboxItem(row(extra)), now).map(({ kind, label }) => [kind, label])
  assert.deepEqual(kinds(), [['RETRY', 'Retry analysis'], ['RECOVER', 'Complete details'], ['DISMISS', 'Not a request']])
  assert.deepEqual(kinds({ reasonCode: 'SOURCE_STORAGE_FAILED', sourceStatus: 'UPLOADING' })[0], ['RETRY', 'Retry'])
  // Waiting for its next attempt, there is nothing to retry yet.
  assert.deepEqual(kinds({ nextAttemptAt: '2026-11-02T18:00:00Z' }, Date.parse(stamp)).map(([kind]) => kind), ['RECOVER', 'DISMISS'])
  assert.deepEqual(kinds({ sourceKind: 'FOLDER_MESSAGE', reasonCode: 'NO_IMPORT', importStatus: null, sourceStatus: null }),
    [['CONFIRM', 'Match existing request'], ['DISMISS', 'Not a request']])
  assert.deepEqual(emailInboxActions(success()), [])
  assert.deepEqual(emailInboxActions(null), [])
})

test('emails in review show five at a time, and the page size can be changed (24 Dec 2026)', async () => {
  const emails = Array.from({ length: 21 }, (_, index) => toEmailInboxItem(row({ id: `${id.slice(0, -2)}${index + 10}` })))
  const asked = []
  const store = createCustomerServiceEmailInboxStore({ count: async () => counts(21),
    list: async ({ limit, offset }) => { asked.push([limit, offset]); return emails.slice(offset, offset + limit) } })
  const shown = () => store.getSnapshot().items.map((item) => emails.indexOf(item))
  await store.refresh()
  assert.deepEqual(shown(), [0, 1, 2, 3, 4])
  await store.refresh('REQUIRES_ACTION', 4)
  assert.deepEqual(shown(), [20])
  await store.refresh('REQUIRES_ACTION', 0, 20)
  assert.equal(shown().length, 20)
  // The chosen size stays, also when the last page no longer exists.
  await store.refresh('REQUIRES_ACTION', 4)
  assert.equal(store.getSnapshot().page, 1)
  assert.deepEqual(asked, [[5, 0], [5, 20], [20, 0], [20, 80], [20, 20]])
})
