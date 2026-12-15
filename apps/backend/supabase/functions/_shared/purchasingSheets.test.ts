import { assertEquals, assertRejects } from '@std/assert'
import { BACK_ORDER_HEADERS, MAIN_HEADERS, PurchasingLogError } from './purchasingLog.ts'
import {
  GOOGLE_SHEETS_API_URL,
  purchasingSheetConfig,
  PurchasingSourceError,
  readPurchasingSheet,
  serviceAccountToken,
} from './purchasingSheets.ts'

const LOCAL = 'http://host.docker.internal:8787'

function fakeSheets(options: { title?: string; backOrderId?: number; mainHeaders?: string[] } = {}) {
  const calls: string[] = []
  const fetcher = ((input: string | URL | Request) => {
    const url = new URL(String(input))
    calls.push(url.pathname + url.search)
    if (url.pathname.endsWith('/values:batchGet')) {
      const ranges = url.searchParams.getAll('ranges')
      const values: Record<string, string[][]> = {
        "'Purchasing Log'!A3:P3": [options.mainHeaders ?? [...MAIN_HEADERS]],
        "'Purchasing Log'!A4:P": [['SAMPLE HOMES', 'SAMPLE PARK', '9001-1', '1-3', '50001']],
        "'BACK ORDER'!A1:K1": [[...BACK_ORDER_HEADERS]],
        "'BACK ORDER'!A2:K": [],
      }
      return Promise.resolve(Response.json({ valueRanges: ranges.map((range) => ({ range, values: values[range] })) }))
    }
    return Promise.resolve(Response.json({
      properties: { title: options.title ?? 'Purchasing Log' },
      sheets: [
        { properties: { sheetId: 0, title: 'Purchasing Log' } },
        { properties: { sheetId: options.backOrderId ?? 939616837, title: 'BACK ORDER' } },
      ],
    }))
  }) as typeof fetch
  return { fetcher, calls }
}

const SHEET_ID = 'sample-spreadsheet-id'
const localConfig = purchasingSheetConfig((name) => ({
  GOOGLE_SHEETS_API_URL: `${LOCAL}/`,
  PURCHASING_LOG_SPREADSHEET_ID: SHEET_ID,
} as Record<string, string>)[name])

Deno.test('the config defaults to Google and takes the spreadsheet id from the secrets', () => {
  const config = purchasingSheetConfig(() => undefined)
  assertEquals(config.apiUrl, GOOGLE_SHEETS_API_URL)
  assertEquals(config.spreadsheetId, '')
  assertEquals(localConfig.apiUrl, LOCAL)
  assertEquals(localConfig.spreadsheetId, SHEET_ID)
})

Deno.test('stops when the spreadsheet id is not set up', async () => {
  await assertRejects(() => readPurchasingSheet({ ...localConfig, spreadsheetId: '' }, fakeSheets().fetcher), PurchasingSourceError, 'spreadsheet id')
})

Deno.test('reads both tabs with formatted values from a local stand-in', async () => {
  const { fetcher, calls } = fakeSheets()
  const sheet = await readPurchasingSheet(localConfig, fetcher)
  assertEquals(sheet.source, 'LOCAL_TEST')
  assertEquals(sheet.mainRows, [['SAMPLE HOMES', 'SAMPLE PARK', '9001-1', '1-3', '50001']])
  assertEquals(sheet.backOrderRows, [])
  assertEquals(calls[1].includes('valueRenderOption=FORMATTED_VALUE'), true)
})

Deno.test('stops when the spreadsheet or a tab is not the expected one', async () => {
  await assertRejects(() => readPurchasingSheet(localConfig, fakeSheets({ title: 'Copy of Purchasing Log' }).fetcher), PurchasingSourceError, 'not "Purchasing Log"')
  await assertRejects(() => readPurchasingSheet(localConfig, fakeSheets({ backOrderId: 5 }).fetcher), PurchasingSourceError, 'BACK ORDER')
})

Deno.test('stops when a header moved', async () => {
  const headers = [...MAIN_HEADERS]
  headers[13] = 'NOTE'
  await assertRejects(() => readPurchasingSheet(localConfig, fakeSheets({ mainHeaders: headers }).fetcher), PurchasingLogError)
})

Deno.test('Google needs the service account key', async () => {
  const google = purchasingSheetConfig((name) => (name === 'PURCHASING_LOG_SPREADSHEET_ID' ? SHEET_ID : undefined))
  await assertRejects(() => readPurchasingSheet(google, fakeSheets().fetcher), PurchasingSourceError, 'service account key')
})

Deno.test('the service account signs a read-only token request', async () => {
  const keys = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keys.privateKey))
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----\n`
  let body = ''
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    body = String(init?.body)
    return Promise.resolve(Response.json({ access_token: 'token-1' }))
  }) as typeof fetch
  const key = JSON.stringify({ client_email: 'reader@example.com', private_key: pem })
  const token = await serviceAccountToken(key, fetcher)
  assertEquals(token, 'token-1')
  assertEquals(await serviceAccountToken(btoa(key), fetcher), 'token-1')
  await assertRejects(() => serviceAccountToken('not a key', fetcher), PurchasingSourceError, 'not valid JSON')
  const assertion = new URLSearchParams(body).get('assertion') ?? ''
  const claims = JSON.parse(atob(assertion.split('.')[1].replace(/-/gu, '+').replace(/_/gu, '/')))
  assertEquals(claims.scope, 'https://www.googleapis.com/auth/spreadsheets.readonly')
  assertEquals(claims.iss, 'reader@example.com')
})
