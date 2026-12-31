// Reading the live Purchasing Log spreadsheet for the PO Check, strictly read-only.
//
// Google: a service account (secret GOOGLE_SERVICE_ACCOUNT_JSON, the key file Google gives) with the scope
// spreadsheets.readonly; the spreadsheet is shared with that account as Viewer. Nothing here can write to it.
// The spreadsheet id is the secret PURCHASING_LOG_SPREADSHEET_ID (kept out of this public repository).
// Local testing: GOOGLE_SHEETS_API_URL may point to a stand-in that answers the same two calls; then no
// Google sign-in is made and the run is marked as a local test.
//
// The run stops when the spreadsheet, a tab or a header is not where it should be: purchasing decisions are
// never made from a different, partial or shifted spreadsheet.

import {
  BACK_ORDER_FIRST_DATA_ROW,
  BACK_ORDER_HEADERS,
  checkHeaders,
  MAIN_FIRST_DATA_ROW,
  MAIN_HEADER_ROW,
  MAIN_HEADERS,
} from './purchasingLog.ts'

export const GOOGLE_SHEETS_API_URL = 'https://sheets.googleapis.com'
export const PURCHASING_LOG_TITLE = 'Purchasing Log'
export const MAIN_TAB = { title: 'Purchasing Log', sheetId: 0 } as const
export const BACK_ORDER_TAB = { title: 'BACK ORDER', sheetId: 939616837 } as const
const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly'
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'

type Fetcher = typeof fetch

export class PurchasingSourceError extends Error {}

export interface PurchasingSheetConfig {
  apiUrl: string
  spreadsheetId: string
  serviceAccountJson: string
}

export function purchasingSheetConfig(env: (name: string) => string | undefined): PurchasingSheetConfig {
  return {
    apiUrl: (env('GOOGLE_SHEETS_API_URL')?.trim() || GOOGLE_SHEETS_API_URL).replace(/\/+$/u, ''),
    spreadsheetId: env('PURCHASING_LOG_SPREADSHEET_ID')?.trim() ?? '',
    serviceAccountJson: env('GOOGLE_SERVICE_ACCOUNT_JSON')?.trim() ?? '',
  }
}

export function isLocalSheetSource(config: PurchasingSheetConfig) {
  return config.apiUrl !== GOOGLE_SHEETS_API_URL
}

function base64Url(bytes: Uint8Array | string) {
  const binary = typeof bytes === 'string' ? bytes : String.fromCharCode(...bytes)
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')
}

function pemToDer(pem: string) {
  const body = pem.replace(/-----[^-]+-----/gu, '').replace(/\s+/gu, '')
  return Uint8Array.from(atob(body), (char) => char.charCodeAt(0))
}

/**
 * An access token for the service account, read-only on spreadsheets. The key is the JSON file Google gives,
 * as it is or base64-encoded (one line without quotes, which survives env files and `supabase secrets set`).
 */
export async function serviceAccountToken(serviceAccountJson: string, fetcher: Fetcher = fetch, now = Date.now()) {
  let account: { client_email?: string; private_key?: string; token_uri?: string }
  try {
    const text = serviceAccountJson.trim()
    account = JSON.parse(text.startsWith('{') ? text : new TextDecoder().decode(Uint8Array.from(atob(text), (char) => char.charCodeAt(0))))
  } catch {
    throw new PurchasingSourceError('The Google service account key is not valid JSON.')
  }
  if (!account.client_email || !account.private_key) {
    throw new PurchasingSourceError('The Google service account key has no client_email or private_key.')
  }
  const issuedAt = Math.floor(now / 1000)
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = base64Url(JSON.stringify({
    iss: account.client_email,
    scope: SHEETS_SCOPE,
    aud: GOOGLE_TOKEN_URL,
    iat: issuedAt,
    exp: issuedAt + 3600,
  }))
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToDer(account.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = new Uint8Array(
    await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${header}.${claims}`)),
  )
  const response = await fetcher(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${claims}.${base64Url(signature)}`,
    }),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok || typeof payload.access_token !== 'string') {
    throw new PurchasingSourceError(`Google refused the service account sign-in (${response.status}).`)
  }
  return payload.access_token as string
}

export interface PurchasingSheet {
  title: string
  source: 'GOOGLE_SHEETS' | 'LOCAL_TEST'
  mainRows: string[][]
  backOrderRows: string[][]
}

function quoteTab(title: string) {
  return `'${title.replace(/'/gu, "''")}'`
}

/** Reads and checks the Purchasing Log: the right spreadsheet, both tabs by id, headers in place. */
export async function readPurchasingSheet(config: PurchasingSheetConfig, fetcher: Fetcher = fetch): Promise<PurchasingSheet> {
  const local = isLocalSheetSource(config)
  if (!config.spreadsheetId) {
    throw new PurchasingSourceError('The Purchasing Log cannot be read: its spreadsheet id is not set up.')
  }
  const headers: Record<string, string> = {}
  if (!local) {
    if (!config.serviceAccountJson) {
      throw new PurchasingSourceError('The Purchasing Log cannot be read: the Google service account key is not set up.')
    }
    headers.Authorization = `Bearer ${await serviceAccountToken(config.serviceAccountJson, fetcher)}`
  }
  const base = `${config.apiUrl}/v4/spreadsheets/${encodeURIComponent(config.spreadsheetId)}`

  const call = async (url: string, what: string) => {
    let response: Response
    try {
      response = await fetcher(url, { headers })
    } catch {
      throw new PurchasingSourceError(`The Purchasing Log could not be reached (${what}).`)
    }
    const payload = await response.json().catch(() => null)
    if (!response.ok || !payload) {
      const reason = response.status === 403 || response.status === 404
        ? 'it is not shared with the service account or does not exist'
        : `Google answered ${response.status}`
      throw new PurchasingSourceError(`The Purchasing Log could not be read (${what}): ${reason}.`)
    }
    return payload
  }

  const metadata = await call(`${base}?fields=${encodeURIComponent('properties.title,sheets.properties(sheetId,title)')}`, 'spreadsheet')
  const title = String(metadata?.properties?.title ?? '')
  if (title.trim().toLowerCase() !== PURCHASING_LOG_TITLE.toLowerCase()) {
    throw new PurchasingSourceError(`The spreadsheet is called "${title}", not "${PURCHASING_LOG_TITLE}". The run stopped.`)
  }
  const tabs: Array<{ sheetId: number; title: string }> = (metadata.sheets ?? []).map(
    (sheet: { properties?: { sheetId?: number; title?: string } }) => ({
      sheetId: Number(sheet.properties?.sheetId),
      title: String(sheet.properties?.title ?? ''),
    }),
  )
  for (const expected of [MAIN_TAB, BACK_ORDER_TAB]) {
    const tab = tabs.find((item) => item.sheetId === expected.sheetId)
    if (!tab || tab.title !== expected.title) {
      throw new PurchasingSourceError(
        `The "${expected.title}" tab (id ${expected.sheetId}) is missing or renamed${tab ? ` to "${tab.title}"` : ''}. The run stopped.`,
      )
    }
  }

  const main = quoteTab(MAIN_TAB.title)
  const backOrder = quoteTab(BACK_ORDER_TAB.title)
  const ranges = [
    `${main}!A${MAIN_HEADER_ROW}:P${MAIN_HEADER_ROW}`,
    `${main}!A${MAIN_FIRST_DATA_ROW}:P`,
    `${backOrder}!A1:K1`,
    `${backOrder}!A${BACK_ORDER_FIRST_DATA_ROW}:K`,
  ]
  const query = new URLSearchParams({ valueRenderOption: 'FORMATTED_VALUE', majorDimension: 'ROWS' })
  for (const range of ranges) query.append('ranges', range)
  const values = await call(`${base}/values:batchGet?${query}`, 'values')
  const valueRanges: Array<{ values?: unknown[][] }> = values?.valueRanges ?? []
  if (valueRanges.length !== ranges.length) {
    throw new PurchasingSourceError('Google returned an incomplete Purchasing Log. The run stopped.')
  }
  const rowsOf = (index: number) => (valueRanges[index].values ?? []).map((row) => row.map((cell) => String(cell ?? '')))

  checkHeaders(rowsOf(0)[0], MAIN_HEADERS, MAIN_TAB.title)
  checkHeaders(rowsOf(2)[0], BACK_ORDER_HEADERS, BACK_ORDER_TAB.title)
  const mainRows = rowsOf(1)
  if (!mainRows.length) throw new PurchasingSourceError('The Purchasing Log tab has no rows. The run stopped.')

  return { title, source: local ? 'LOCAL_TEST' : 'GOOGLE_SHEETS', mainRows, backOrderRows: rowsOf(3) }
}
