import { assertEquals, assertRejects } from '@std/assert'
import { MicrosoftMailError } from './microsoftMail.ts'
import { ReportEmailRefused, sendReportEmail, type RpcClient } from './purchasingReportSend.ts'
import type { PurchasingCheckResult } from './purchasingCheck.ts'

const row = {
  scheduleId: '1',
  calendarDate: '2026-12-18',
  calendarTitle: 'SAMPLE PARK · P4 · (1–3) · DM',
  community: 'SAMPLE PARK',
  phaseBuilding: 'P4',
  lots: '1, 2, 3',
  vendor: 'Woodgrain',
  poNumber: '90001',
  material: 'INT',
  vendorDate: '12/17/2026',
  receivedDate: '',
  note: '',
  row: 12,
  issue: 'POSSIBLE_LATE',
  days: 1,
}

const result = {
  exceptions: {
    dmVendorDateGaps: [],
    missingVendorDates: [],
    activeBackOrders: [],
    possibleLatePos: [row],
    lateMaterial: [],
    missingRecords: [],
  },
} as unknown as PurchasingCheckResult

function fakeClient(begin: { data?: unknown; error?: { code: string; message: string } }) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const client: RpcClient = {
    rpc(name, args) {
      calls.push({ name, args })
      if (name === 'begin_purchasing_report_email') {
        return Promise.resolve({ data: begin.data ?? null, error: begin.error ?? null })
      }
      return Promise.resolve({ data: null, error: null })
    },
  }
  return { client, calls }
}

const sending = { emailId: 'email-1', status: 'SENDING', recipients: ['purchasing@example.com', 'office@example.com'] }
const noSleep = () => Promise.resolve()

Deno.test('a report goes once to every recipient and is recorded as sent', async () => {
  const { client, calls } = fakeClient({ data: sending })
  const sent: Array<{ to: string[]; subject: string }> = []
  const outcome = await sendReportEmail(
    { runId: 'run-1', day: '2026-12-16', result, key: 'possibleLatePos', kind: 'REPORT' },
    { client, send: (email) => (sent.push(email), Promise.resolve('microsoft:email-1')), sleep: noSleep },
  )
  assertEquals(outcome.status, 'SENT')
  assertEquals(sent.length, 1)
  assertEquals(sent[0].to, ['purchasing@example.com', 'office@example.com'])
  assertEquals(sent[0].subject, 'ValTrim Possible Late POs — 12/16/2026')
  assertEquals(calls[0].args.p_row_count, 1)
  assertEquals(calls[1].name, 'finish_purchasing_report_email')
  assertEquals(calls[1].args.p_status, 'SENT')
  assertEquals(calls[1].args.p_attempts, 1)
  assertEquals(calls[1].args.p_provider_id, 'microsoft:email-1')
})

Deno.test('a send Microsoft surely refused is tried again, at most three times, with the same email', async () => {
  const { client, calls } = fakeClient({ data: sending })
  const sent: string[] = []
  let tries = 0
  const outcome = await sendReportEmail(
    { runId: 'run-1', day: '2026-12-16', result, key: 'possibleLatePos', kind: 'REPORT' },
    {
      client,
      send: (email) => {
        tries += 1
        sent.push(email.html)
        return tries < 3 ? Promise.reject(new MicrosoftMailError('Microsoft is busy.')) : Promise.resolve('microsoft:email-1')
      },
      sleep: noSleep,
    },
  )
  assertEquals(outcome.status, 'SENT')
  assertEquals(outcome.attempts, 3)
  assertEquals(new Set(sent).size, 1)
  assertEquals(calls[1].args.p_attempts, 3)

  const failing = fakeClient({ data: sending })
  const failed = await sendReportEmail(
    { runId: 'run-1', day: '2026-12-16', result, key: 'possibleLatePos', kind: 'REPORT' },
    { client: failing.client, send: () => Promise.reject(new MicrosoftMailError('Microsoft is busy.')), sleep: noSleep },
  )
  assertEquals(failed.status, 'FAILED')
  assertEquals(failed.attempts, 3)
  assertEquals(failing.calls[1].args.p_status, 'FAILED')
})

Deno.test('when Microsoft does not confirm, nothing is tried again: it may have gone out', async () => {
  const { client, calls } = fakeClient({ data: sending })
  let tries = 0
  const outcome = await sendReportEmail(
    { runId: 'run-1', day: '2026-12-16', result, key: 'possibleLatePos', kind: 'REPORT' },
    {
      client,
      send: () => {
        tries += 1
        return Promise.reject(new MicrosoftMailError('Microsoft did not confirm the email.', true))
      },
      sleep: noSleep,
    },
  )
  assertEquals(tries, 1)
  assertEquals(outcome.status, 'UNCERTAIN')
  assertEquals(calls[1].args.p_status, 'UNCERTAIN')
})

Deno.test('an empty report or one already sent today sends nothing', async () => {
  for (const status of ['SKIPPED_EMPTY', 'ALREADY_SENT']) {
    const { client, calls } = fakeClient({ data: { ...sending, status } })
    let tries = 0
    const outcome = await sendReportEmail(
      { runId: 'run-1', day: '2026-12-16', result, key: 'possibleLatePos', kind: 'REPORT' },
      { client, send: () => (tries += 1, Promise.resolve('x')), sleep: noSleep },
    )
    assertEquals(outcome.status, status)
    assertEquals(tries, 0)
    assertEquals(calls.length, 1)
  }
})

Deno.test('the database refusing the send (reports off, not an Admin) stops before any email', async () => {
  const { client } = fakeClient({ error: { code: '55000', message: 'Purchasing report emails are off: only a test copy can be sent.' } })
  let tries = 0
  const error = await assertRejects(
    () => sendReportEmail(
      { runId: 'run-1', day: '2026-12-16', result, key: 'possibleLatePos', kind: 'REPORT' },
      { client, send: () => (tries += 1, Promise.resolve('x')), sleep: noSleep },
    ),
    ReportEmailRefused,
  )
  assertEquals(error.code, '55000')
  assertEquals(tries, 0)
})

Deno.test('a test copy goes to the caller with [TEST] and names the real recipients', async () => {
  const { client, calls } = fakeClient({ data: { emailId: 'email-2', status: 'SENDING', recipients: ['admin@example.com'] } })
  const sent: Array<{ to: string[]; subject: string; html: string }> = []
  await sendReportEmail(
    {
      runId: 'run-1',
      day: '2026-12-16',
      result,
      key: 'possibleLatePos',
      kind: 'TEST',
      reportRecipients: ['purchasing@example.com'],
    },
    { client, send: (email) => (sent.push(email), Promise.resolve('microsoft:email-2')), sleep: noSleep },
  )
  assertEquals(calls[0].args.p_kind, 'TEST')
  assertEquals(sent[0].to, ['admin@example.com'])
  assertEquals(sent[0].subject, '[TEST] ValTrim Possible Late POs — 12/16/2026')
  assertEquals(sent[0].html.includes('purchasing@example.com'), true)
})
