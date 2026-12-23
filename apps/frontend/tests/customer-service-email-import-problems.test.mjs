import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createCustomerServiceEmailImportRepository, safeEmailWebLink, toEmailImportDetail, toEmailImportSummary,
} from '../src/features/customer-service/services/customerServiceEmailImportRepository.js'
import {
  emailImportProblemTitle, formatEmailImportDate, missingPhotosMessage, skippedAttachmentsWarning,
  splitSkippedAttachments, waitingPhotosMessage,
} from '../src/features/customer-service/utils/emailImportProblems.js'
import { readFile } from 'node:fs/promises'

const id = 'ea7461c0-0b79-4bc9-85bf-fa6910fd7d5b'
function receipt(overrides = {}) {
  return {
    id, subject: 'Solicitud de prueba', from: 'builder@example.com', status: 'NEEDS_ATTENTION',
    created_at: '2026-10-23T18:00:00Z', updated_at: '2026-10-23T18:05:00Z',
    attempt_count: 3, last_attempt_at: '2026-10-23T18:04:00Z',
    error_code: 'ANALYSIS_FAILED', error_message: 'Could not read the PDF.',
    request_id: null, request_folio: null,
    ...overrides,
  }
}
function repositoryFor(rpc) {
  return createCustomerServiceEmailImportRepository({ getClient: async () => ({ rpc }) })
}

test('counter reads needsAttention, never treats pending/processed or requests awaiting review as problems', async () => {
  const calls = []
  const repository = repositoryFor(async (name, params) => {
    calls.push({ name, params })
    return { data: { total: 20, pending: 8, processing: 4, needsAttention: 3, processed: 5 } }
  })
  assert.equal(await repository.count(), 3)
  assert.deepEqual(calls, [{ name: 'count_customer_service_email_imports', params: {} }])
})

test('only NEEDS_ATTENTION summaries are loaded in bounded pages, without fetching detail or mutating', async () => {
  const calls = []
  const repository = repositoryFor(async (name, params) => {
    calls.push({ name, params })
    return { data: [receipt({ request_id: 596, request_folio: 'CS-1596' })] }
  })
  const [summary] = await repository.list({ limit: 10, offset: 20 })
  assert.deepEqual(calls, [{ name: 'list_customer_service_email_imports', params: {
    p_status: 'NEEDS_ATTENTION', p_limit: 10, p_offset: 20,
  } }])
  assert.equal(summary.requestId, 596)
  assert.equal(summary.requestFolio, 'CS-1596')
})

test('the logos inside the text are counted apart and never warned about (finding 6)', async () => {
  const graph = await readFile(new URL('../../backend/supabase/functions/_shared/customerServiceMicrosoftGraph.ts', import.meta.url), 'utf8')
  const reason = graph.match(/^ {2}small: "([^"]+)"/mu)[1]
  const logo = { name: 'image001.png', reason }
  const gif = { name: 'plan.gif', reason: 'not a PDF, JPG or PNG' }
  assert.deepEqual(splitSkippedAttachments([logo, gif, logo]), { files: [gif], smallImages: 2 })
  assert.deepEqual(splitSkippedAttachments(undefined), { files: [], smallImages: 0 })
  assert.equal(skippedAttachmentsWarning([logo, logo]), '')
  assert.equal(skippedAttachmentsWarning([logo, gif]),
    '1 file was skipped: plan.gif. Open the original email in Outlook to see them.')
})

test('the request says how many photos could not be copied or are still waiting (finding 14)', () => {
  assert.deepEqual([missingPhotosMessage(0), waitingPhotosMessage(0)], ['', ''])
  assert.equal(missingPhotosMessage(1), '1 photo could not be copied. Open the original email in Outlook to see it.')
  assert.equal(missingPhotosMessage(3), '3 photos could not be copied. Open the original email in Outlook to see them.')
  assert.equal(waitingPhotosMessage(1), '1 photo is still being copied from Outlook.')
  assert.equal(waitingPhotosMessage(2), '2 photos are still being copied from Outlook.')
})

test('invalid paging arguments make no network request', async () => {
  const repository = repositoryFor(() => assert.fail('RPC must not run'))
  for (const args of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { offset: -1 }, { offset: NaN }]) {
    await assert.rejects(repository.list(args), /page/)
  }
})

test('a genuine empty list/count is distinct from absent or malformed server results', async () => {
  assert.equal(await repositoryFor(async () => ({ data: { needsAttention: 0 } })).count(), 0)
  assert.deepEqual(await repositoryFor(async () => ({ data: [] })).list(), [])
  for (const data of [null, {}, { needsAttention: -1 }, { needsAttention: '3' }]) {
    await assert.rejects(repositoryFor(async () => ({ data })).count(), /valid count/)
  }
  for (const data of [null, {}, [null], [receipt({ status: 'PENDING' })]]) {
    await assert.rejects(repositoryFor(async () => ({ data })).list(), /valid import list/)
  }
})

test('permission and transport failures do not become an empty inbox or expose raw infrastructure errors', async () => {
  for (const method of ['count', 'list', 'detail']) {
    const cause = { code: '42501', message: 'raw database internals' }
    await assert.rejects(repositoryFor(async () => ({ error: cause }))[method](id), (error) => {
      assert.match(error.message, /permission/)
      assert.equal(error.cause, cause)
      assert.doesNotMatch(error.message, /internals/)
      return true
    })
    await assert.rejects(repositoryFor(async () => ({ error: { message: 'raw provider secret' } }))[method](id),
      (error) => !error.message.includes('secret'))
  }
})

test('sender formats support strings, normalized objects and Microsoft emailAddress envelopes', () => {
  assert.equal(toEmailImportSummary(receipt()).sender, 'builder@example.com')
  for (const from of [{ name: 'Builder', address: 'builder@example.com' },
    { emailAddress: { name: 'Builder', address: 'builder@example.com' } }]) {
    assert.equal(toEmailImportSummary(receipt({ from })).sender, 'Builder · builder@example.com')
  }
  const summary = toEmailImportSummary(receipt({ subject: null, from: null }))
  assert.equal(summary.subject, 'No subject')
  assert.equal(summary.sender, 'Sender not available')
})

test('summaries and detail retain only display metadata and never worker tokens, bodies, extraction or binary refs', async () => {
  const row = receipt({ worker_token: 'do-not-retain', worker_checkpoint: { sources: ['private'] },
    extraction_payload: { intake: 'private' }, analysis_payload: { sources: ['private'] },
    attachment_refs: [{ objectPath: 'private-object' }],
    source_payload: { subject: 'Original', from: 'original@example.com', bodyText: 'Private body',
      webLink: 'https://outlook.office.com/mail/test' },
  })
  const calls = []
  const detail = await repositoryFor(async (name, params) => {
    calls.push({ name, params })
    return { data: row }
  }).detail(id)
  assert.deepEqual(calls, [{ name: 'read_customer_service_email_import', params: { p_import_id: id } }])
  assert.equal(detail.subject, 'Original')
  assert.equal(detail.webLink, row.source_payload.webLink)
  for (const record of [toEmailImportSummary(row), detail]) {
    for (const field of ['worker_token', 'worker_checkpoint', 'extraction_payload', 'analysis_payload', 'attachment_refs', 'source_payload']) {
      assert.equal(field in record, false)
    }
    assert.doesNotMatch(JSON.stringify(record), /Private body|do-not-retain|private-object/)
  }
})

test('a missing or mismatched detail is an error, and absent source metadata remains absent', async () => {
  for (const data of [null, receipt({ id: 'another-id' })]) {
    await assert.rejects(repositoryFor(async () => ({ data })).detail(id), /not available/)
  }
  assert.equal(toEmailImportDetail(receipt()).webLink, null)
})

test('original email links allow HTTPS only, without credentials; markup is not interpreted as a URL', () => {
  assert.equal(safeEmailWebLink('https://outlook.office.com/mail/id/abc?x=1'), 'https://outlook.office.com/mail/id/abc?x=1')
  for (const value of ['', null, {}, 'javascript:alert(1)', 'data:text/html,test', 'file:///secret',
    'http://outlook.office.com/mail', '//outlook.office.com/mail', 'https://user:pass@outlook.office.com', '<a href="x">email</a>']) {
    assert.equal(safeEmailWebLink(value), null)
  }
})

test('dates use the California operating timezone and unknown error codes have a safe fallback', () => {
  assert.equal(formatEmailImportDate(null), 'Not available')
  assert.equal(formatEmailImportDate('invalid'), 'Not available')
  assert.match(formatEmailImportDate('2026-10-23T01:00:00Z'), /Oct 22, 2026/)
  assert.match(emailImportProblemTitle('ATTACHMENT_SIZE'), /file size/)
  assert.match(emailImportProblemTitle('ANALYSIS_INCOMPLETE'), /Required details/)
  assert.equal(emailImportProblemTitle('toString'), 'The import needs attention')
  assert.equal(emailImportProblemTitle('FUTURE_CODE'), 'The import needs attention')
})
