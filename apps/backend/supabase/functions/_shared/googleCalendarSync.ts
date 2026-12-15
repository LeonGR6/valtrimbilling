const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const GOOGLE_CALENDAR_API_URL = 'https://www.googleapis.com/calendar/v3'
const VALTRIM_SOURCE = 'ValtrimBilling'

// A local copy may send the Google calls to a stand-in server instead (GOOGLE_API_LOCAL_URL, for tests in
// Docker). Only a plain-http address on this machine is taken (localhost, 127.0.0.1, host.docker.internal);
// anything else is ignored, so a deployed function always talks to Google.
const LOCAL_GOOGLE_HOSTS = new Set(['localhost', '127.0.0.1', 'host.docker.internal'])

export function localGoogleApiBase(value: string | undefined | null): string | null {
  if (!value?.trim()) return null
  try {
    const url = new URL(value.trim())
    return url.protocol === 'http:' && LOCAL_GOOGLE_HOSTS.has(url.hostname) ? url.origin : null
  } catch {
    return null
  }
}

function localGoogleBase() {
  try {
    return localGoogleApiBase(Deno.env.get('GOOGLE_API_LOCAL_URL'))
  } catch {
    return null
  }
}

function googleTokenUrl() {
  const base = localGoogleBase()
  return base ? `${base}/token` : GOOGLE_TOKEN_URL
}

function googleCalendarApiUrl() {
  const base = localGoogleBase()
  return base ? `${base}/calendar/v3` : GOOGLE_CALENDAR_API_URL
}

// The colors of the company ValTrim calendar: EXT Grape, EXT with Order material yellow
// (Banana, the yellow the Google API offers), DM Tomato, Tentative DM Tangerine, HW Peacock.
// `false`: EXT events are purple (Grape), and yellow (Banana) only with Order material. `true`
// makes every EXT event yellow. The app has its own switch with the same name in calendarEvents.js: change
// both together.
export const EXT_ALWAYS_YELLOW = false

const GOOGLE_EVENT_COLOR_IDS = {
  EXT: '3',
  EXT_ORDER_MATERIAL: '5',
  DM: '11',
  DM_TENTATIVE: '6',
  HW: '7',
} as const

type Fetcher = typeof fetch

export interface GoogleCalendarSchedule {
  scheduleId: string
  activityId: string
  stageType: 'EXT' | 'SHUTTER' | 'DM' | 'HW'
  variant: 'BASE' | 'DIVISION' | 'INSTALL_ONLY' | 'BASEBOARD_INSTALL' | 'LOCK_UP' | 'WEATHERSTRIPPING'
  scheduledDate: string
  dateOwner: 'SUPERVISOR' | 'JOBSITE_SUPERINTENDENT' | 'TENTATIVE'
  // A confirmed event has "* " before its name, like in the app. Older payloads may not carry it.
  confirmed?: boolean
  scheduleNote: string
  activityNotes: string
  orderMaterial: boolean
  jobCode: string
  community: string
  builderName: string
  phaseCode: string
  building: string
  supervisorName: string
  superintendentName: string
  lotNumbers: string[]
  // The purchasing lines the app writes under the details (PO Check, once it owns that section). Absent or
  // null: the section added in Google is kept as it is. An empty list writes no section.
  purchasingLines?: string[] | null
}

export interface GoogleCalendarLink {
  scheduleId: string
  googleEventId: string | null
  payloadHash: string | null
  status: 'SYNCED' | 'DELETED' | 'ERROR'
}

export interface GoogleCalendarSyncSnapshot {
  calendarId: string
  refreshToken: string
  schedules: GoogleCalendarSchedule[]
  links: GoogleCalendarLink[]
}

interface GoogleEventPayload {
  summary: string
  description: string
  location: string
  colorId?: string
  start: { date: string }
  end: { date: string }
  status: 'confirmed' | 'tentative'
  extendedProperties: {
    private: Record<string, string>
  }
}

interface GoogleEventResource {
  id?: string
  etag?: string
  summary?: string
  description?: string
  location?: string
  colorId?: string
  start?: { date?: string }
  end?: { date?: string }
  status?: string
  extendedProperties?: {
    private?: Record<string, string>
  }
}

interface ManagedGoogleEvent {
  id: string
  scheduleId: string
  resource: GoogleEventResource
}

export interface GoogleCalendarSyncResult {
  scheduleId: string
  googleEventId: string | null
  payloadHash: string | null
  status: 'SYNCED' | 'DELETED' | 'ERROR'
  lastError: string | null
}

export interface GoogleCalendarSyncOutcome {
  created: number
  updated: number
  unchanged: number
  deleted: number
  failed: number
  /** Google operations left for the next call because the time budget ran out. */
  remaining: number
  lastError: string | null
  results: GoogleCalendarSyncResult[]
}

export interface GoogleCalendarSyncOptions {
  /** Google writes in flight at once. */
  concurrency?: number
  /**
   * Epoch milliseconds. Once reached, no new Google write starts; the rest is
   * counted in `remaining` and picked up by the next call.
   */
  deadline?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export class GoogleCalendarRequestError extends Error {
  readonly operation: string
  readonly status: number
  readonly code: string | null
  readonly reason: string | null

  constructor(
    operation: string,
    status: number,
    message: string,
    code: string | null = null,
    reason: string | null = null,
  ) {
    super(`${operation} failed: ${message}`)
    this.name = 'GoogleCalendarRequestError'
    this.operation = operation
    this.status = status
    this.code = code
    this.reason = reason
  }
}

async function responsePayload(response: Response) {
  return await response.json().catch(() => null) as Record<string, unknown> | null
}

function googleErrorDetails(
  response: Response,
  payload: Record<string, unknown> | null,
) {
  const rawError = payload?.error
  if (typeof rawError === 'string') {
    return {
      code: rawError,
      reason: rawError,
      message: typeof payload?.error_description === 'string'
        ? payload.error_description
        : rawError,
    }
  }

  if (rawError && typeof rawError === 'object') {
    const error = rawError as Record<string, unknown>
    const errors = Array.isArray(error.errors) ? error.errors : []
    const first = errors[0]
    const reason = first && typeof first === 'object'
      && typeof (first as Record<string, unknown>).reason === 'string'
      ? (first as Record<string, unknown>).reason as string
      : null
    return {
      code: typeof error.code === 'string' ? error.code : null,
      reason,
      message: typeof error.message === 'string'
        ? error.message
        : `HTTP ${response.status}`,
    }
  }

  return {
    code: null,
    reason: null,
    message: `HTTP ${response.status}`,
  }
}

async function googleRequestError(
  operation: string,
  response: Response,
  suppliedPayload?: Record<string, unknown> | null,
) {
  const payload = suppliedPayload === undefined
    ? await responsePayload(response)
    : suppliedPayload
  const details = googleErrorDetails(response, payload)
  return new GoogleCalendarRequestError(
    operation,
    response.status,
    details.message,
    details.code,
    details.reason,
  )
}

export function requiresGoogleReconnect(error: unknown) {
  if (!(error instanceof GoogleCalendarRequestError)) return false
  return error.status === 401
    || error.code === 'invalid_grant'
    || error.code === 'invalid_client'
    || error.reason === 'authError'
    || error.reason === 'insufficientPermissions'
    || (error.operation === 'Listing ValtrimBilling Google events' && error.status === 404)
}

export async function refreshGoogleAccessToken(
  clientId: string,
  clientSecret: string,
  refreshToken: string,
  fetcher: Fetcher = fetch,
) {
  const response = await fetcher(googleTokenUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  })
  const payload = await responsePayload(response)
  if (!response.ok) {
    throw await googleRequestError('Google OAuth refresh', response, payload)
  }

  const accessToken = payload?.access_token
  if (typeof accessToken !== 'string' || !accessToken) {
    throw new Error('Google OAuth refresh returned an invalid access token.')
  }
  return accessToken
}

function addOneDay(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date)) {
    throw new Error(`Invalid Production schedule date: ${date}.`)
  }
  const [year, month, day] = date.split('-').map(Number)
  const next = new Date(Date.UTC(year, month - 1, day + 1))
  return next.toISOString().slice(0, 10)
}

function labeledValue(prefix: string, value: string) {
  if (!value) return ''
  return value.toLowerCase().startsWith(prefix.toLowerCase())
    ? value
    : `${prefix} ${value}`
}

function lotLabel(lotNumbers: string[]) {
  const numericLots = [...new Set(lotNumbers.map(Number).filter(Number.isFinite))]
    .sort((left, right) => left - right)

  if (numericLots.length === lotNumbers.length && numericLots.length > 0) {
    const ranges: string[] = []
    let start = numericLots[0]
    let end = numericLots[0]
    for (const lot of numericLots.slice(1)) {
      // Only whole Lots run together: 12, 12.1 and 13 are three Lots, not "12–13".
      if (Number.isInteger(lot) && Number.isInteger(end) && lot === end + 1) {
        end = lot
      } else {
        ranges.push(start === end ? `${start}` : `${start}–${end}`)
        start = lot
        end = lot
      }
    }
    ranges.push(start === end ? `${start}` : `${start}–${end}`)
    return `${numericLots.length === 1 ? 'Lot' : 'Lots'} ${ranges.join(', ')}`
  }

  const labels = lotNumbers.map(String).filter(Boolean)
  return `${labels.length === 1 ? 'Lot' : 'Lots'} ${labels.join(', ')}`
}

// The short names the Month view of the app uses.
function stageLabel(stageType: GoogleCalendarSchedule['stageType']) {
  return {
    EXT: 'EXT',
    SHUTTER: 'SHUTTER',
    DM: 'DM',
    HW: 'HW',
  }[stageType]
}

// "Phase 1" -> "P1", "Building 2" -> "B2", like the Month view. "Building B" stays "B".
function shortPhaseOrBuilding(prefix: string, value: string) {
  const text = String(value ?? '').trim().replace(/^(phase|building)\s*/iu, '')
  if (!text) return ''
  return text.toLowerCase().startsWith(prefix.toLowerCase()) ? text : `${prefix}${text}`
}

/**
 * The name of the event, the same line the Month view of the app shows:
 * "* Community · P1 B2 · (Lots) · Event". "* " only when it is confirmed.
 */
export function googleEventSummary(schedule: GoogleCalendarSchedule) {
  const phaseBuilding = [
    shortPhaseOrBuilding('P', schedule.phaseCode),
    shortPhaseOrBuilding('B', schedule.building),
  ].filter(Boolean).join(' ')
  const lots = schedule.lotNumbers.length
    ? lotLabel(schedule.lotNumbers).replace(/^Lots?\s+/u, '')
    : ''
  return (schedule.confirmed ? '* ' : '') + [
    schedule.community,
    phaseBuilding,
    lots ? `(${lots})` : '',
    `${stageLabel(schedule.stageType)}${variantSuffix(schedule.variant)}`,
  ].filter(Boolean).join(' · ')
}

function variantSuffix(variant: GoogleCalendarSchedule['variant']) {
  return {
    BASE: '',
    DIVISION: '',
    INSTALL_ONLY: ' INSTALL ONLY',
    BASEBOARD_INSTALL: ' BASEBOARD INSTALL',
    LOCK_UP: ' LOCK UP',
    WEATHERSTRIPPING: ' WEATHERSTRIPPING',
  }[variant]
}

function dateOwnerLabel(owner: GoogleCalendarSchedule['dateOwner']) {
  return {
    SUPERVISOR: 'Supervisor',
    JOBSITE_SUPERINTENDENT: 'Jobsite Superintendent',
    TENTATIVE: 'Tentative',
  }[owner]
}

export function googleEventColorId(
  schedule: Pick<GoogleCalendarSchedule, 'stageType' | 'orderMaterial'> &
    Partial<Pick<GoogleCalendarSchedule, 'dateOwner' | 'variant'>>,
) {
  if (schedule.stageType === 'EXT') {
    return EXT_ALWAYS_YELLOW || schedule.orderMaterial
      ? GOOGLE_EVENT_COLOR_IDS.EXT_ORDER_MATERIAL
      : GOOGLE_EVENT_COLOR_IDS.EXT
  }
  if (schedule.stageType === 'DM') {
    // A DM whose date is still Tentative is orange (Tangerine), like in the app.
    // The Baseboard install keeps its own color there, so it is left out here too.
    if (schedule.dateOwner === 'TENTATIVE' && schedule.variant !== 'BASEBOARD_INSTALL') {
      return GOOGLE_EVENT_COLOR_IDS.DM_TENTATIVE
    }
    return GOOGLE_EVENT_COLOR_IDS.DM
  }
  if (schedule.stageType === 'HW') return GOOGLE_EVENT_COLOR_IDS.HW
  return undefined
}

// What others write in Google under the ValtrimBilling details is kept: the PO Check automation
// adds its Purchasing Log at the bottom of the description, after a few blank lines, and updates it
// every day. The kept part starts at the first two blank lines in a row (three line breaks; Google
// may give them as <br>). The ValtrimBilling details never hold two blank lines in a row (see
// `descriptionNote`), so that part is always what was added in Google.
//
// A line that looks blank in Google is not always empty: the automation writes each separator line
// as an invisible left-to-right mark (U+200E) and two spaces. So a blank line is one with nothing but
// spaces, invisible format marks or &nbsp;.
const BLANK_FILLER = String.raw`(?:[^\S\r\n]|[​-‏‪-‮⁠-⁤﻿]|&nbsp;)`
const LINE_BREAK = String.raw`(?:\r?\n|<br\s*\/?>)`
const KEPT_SECTION_START = new RegExp(`(?:${LINE_BREAK}${BLANK_FILLER}*){3,}`, 'iu')
const BLANK_TEXT = new RegExp(`(?:${LINE_BREAK}|${BLANK_FILLER}|\\s)+`, 'giu')

/** The part of a Google description that was added under the ValtrimBilling details; '' if none. */
export function keptGoogleDescription(description: string | undefined | null) {
  const text = description ?? ''
  const match = KEPT_SECTION_START.exec(text)
  if (!match) return ''
  // Only a section with something in it is kept: blank lines alone at the end are not.
  const kept = text.slice(match.index)
  return kept.replace(BLANK_TEXT, '') ? kept : ''
}

/** The event to write: the ValtrimBilling details, followed by what was added in Google. */
export function withKeptGoogleDescription(
  desired: GoogleEventPayload,
  existingDescription: string | undefined | null,
): GoogleEventPayload {
  const kept = keptGoogleDescription(existingDescription)
  return kept ? { ...desired, description: desired.description + kept } : desired
}

// The purchasing section the app writes, laid out like the outside PO Check automation does: five
// separator lines (an invisible left-to-right mark and two spaces each), then one line per PO.
export const PURCHASING_SEPARATOR_LINE = '\u200e  '
const PURCHASING_SEPARATOR_COUNT = 5

export function purchasingSection(lines: readonly string[]) {
  const written = lines.map((line) => line.trim()).filter(Boolean)
  if (written.length === 0) return ''
  return '\n' + Array(PURCHASING_SEPARATOR_COUNT).fill(PURCHASING_SEPARATOR_LINE).join('\n') + '\n'
    + written.join('\n')
}

/** The event with the app's own purchasing section under the details. */
export function withPurchasingSection(
  details: GoogleEventPayload,
  lines: readonly string[],
): GoogleEventPayload {
  const section = purchasingSection(lines)
  return section ? { ...details, description: details.description + section } : details
}

const HTML_ENTITIES: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
}

/**
 * The purchasing lines a Google description shows today, under the ValtrimBilling details: one entry per
 * line with text, whatever wrote them (the outside automation or the app). Google may give the description
 * as HTML (<p>, <br />), which is read as plain lines. null when there is no such section.
 */
export function googlePurchasingLines(description: string | undefined | null): string[] | null {
  const kept = keptGoogleDescription(description)
  if (!kept) return null
  const text = kept
    .replace(/<br\s*\/?>/giu, '\n')
    .replace(/<\/p>\s*<p[^>]*>/giu, '\n')
    .replace(/<[^>]+>/gu, '')
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/gu, (entity) => HTML_ENTITIES[entity] ?? entity)
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.replace(new RegExp(`${BLANK_FILLER}+`, 'gu'), ' ').trim())
    .filter(Boolean)
  return lines.length > 0 ? lines : null
}

// A note is written as the person wrote it, but with at most one blank line in a row, so it never
// looks like the start of the section added in Google.
function descriptionNote(value: string) {
  return value
    .replace(/\r\n?/gu, '\n')
    .replace(new RegExp(`(?:\\n${BLANK_FILLER}*){2,}`, 'gu'), '\n\n')
    .trim()
}

export function buildGoogleCalendarEvent(
  schedule: GoogleCalendarSchedule,
): GoogleEventPayload {
  const lots = lotLabel(schedule.lotNumbers)
  const phase = labeledValue('Phase', schedule.phaseCode)
  const building = labeledValue('Building', schedule.building)
  const description = [
    'Managed by ValtrimBilling. Changes made in Google are overwritten by Sync now.',
    '',
    `Builder: ${schedule.builderName}`,
    `Job: ${schedule.jobCode}`,
    `Community: ${schedule.community}`,
    `Phase: ${phase}`,
    ...(building ? [`Building: ${building}`] : []),
    `Lots: ${lots}`,
    `Supervisor: ${schedule.supervisorName}`,
    `Jobsite Superintendent: ${schedule.superintendentName}`,
    `Date owner: ${dateOwnerLabel(schedule.dateOwner)}`,
    ...(schedule.orderMaterial ? ['Order material: Yes'] : []),
    ...(descriptionNote(schedule.scheduleNote ?? '')
      ? [`Schedule note: ${descriptionNote(schedule.scheduleNote)}`]
      : []),
    ...(descriptionNote(schedule.activityNotes ?? '')
      ? [`Activity notes: ${descriptionNote(schedule.activityNotes)}`]
      : []),
  ].join('\n')
  const colorId = googleEventColorId(schedule)

  return {
    summary: googleEventSummary(schedule),
    description,
    location: `${schedule.builderName} — ${schedule.community}`,
    ...(colorId ? { colorId } : {}),
    start: { date: schedule.scheduledDate },
    end: { date: addOneDay(schedule.scheduledDate) },
    status: schedule.dateOwner === 'TENTATIVE' ? 'tentative' : 'confirmed',
    extendedProperties: {
      private: {
        valtrimSource: VALTRIM_SOURCE,
        valtrimSchemaVersion: '1',
        valtrimScheduleId: schedule.scheduleId,
        valtrimActivityId: schedule.activityId,
        // No "last updated" time here: it would rewrite every event of a Job,
        // Phase or Builder each time one is saved, with nothing new to show.
      },
    },
  }
}

export async function hashGoogleCalendarEvent(payload: GoogleEventPayload) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify(payload)),
  )
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

function comparableEvent(
  resource: GoogleEventResource,
  desired: GoogleEventPayload,
) {
  const privateProperties = resource.extendedProperties?.private ?? {}
  return {
    summary: resource.summary ?? '',
    description: resource.description ?? '',
    location: resource.location ?? '',
    ...(desired.colorId ? { colorId: resource.colorId ?? '' } : {}),
    start: { date: resource.start?.date ?? '' },
    end: { date: resource.end?.date ?? '' },
    status: resource.status ?? '',
    extendedProperties: {
      private: Object.fromEntries(Object.keys(desired.extendedProperties.private).map((key) => [
        key,
        privateProperties[key] ?? '',
      ])),
    },
  }
}

export function googleEventMatches(
  resource: GoogleEventResource,
  desired: GoogleEventPayload,
) {
  return JSON.stringify(comparableEvent(resource, desired)) === JSON.stringify(desired)
}

export async function listManagedGoogleEvents(
  accessToken: string,
  calendarId: string,
  fetcher: Fetcher = fetch,
) {
  const managed: ManagedGoogleEvent[] = []
  let pageToken: string | null = null

  do {
    const url = new URL(
      `${googleCalendarApiUrl()}/calendars/${encodeURIComponent(calendarId)}/events`,
    )
    url.searchParams.set('privateExtendedProperty', `valtrimSource=${VALTRIM_SOURCE}`)
    url.searchParams.set('showDeleted', 'false')
    url.searchParams.set('maxResults', '2500')
    if (pageToken) url.searchParams.set('pageToken', pageToken)

    const response = await fetcher(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    const payload = await responsePayload(response)
    if (!response.ok) {
      throw await googleRequestError(
        'Listing ValtrimBilling Google events',
        response,
        payload,
      )
    }

    const items = Array.isArray(payload?.items) ? payload.items : []
    for (const item of items) {
      if (!item || typeof item !== 'object') continue
      const resource = item as GoogleEventResource
      const scheduleId = resource.extendedProperties?.private?.valtrimScheduleId
      if (typeof resource.id === 'string' && /^\d+$/u.test(scheduleId ?? '')) {
        managed.push({ id: resource.id, scheduleId: scheduleId!, resource })
      }
    }
    pageToken = typeof payload?.nextPageToken === 'string'
      ? payload.nextPageToken
      : null
  } while (pageToken)

  return managed
}

async function upsertGoogleEvent(
  accessToken: string,
  calendarId: string,
  desired: GoogleEventPayload,
  existingEventId: string | null,
  fetcher: Fetcher,
) {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  }
  const collectionUrl =
    `${googleCalendarApiUrl()}/calendars/${encodeURIComponent(calendarId)}/events`

  if (existingEventId) {
    const updateResponse = await fetcher(
      `${collectionUrl}/${encodeURIComponent(existingEventId)}?sendUpdates=none`,
      { method: 'PUT', headers, body: JSON.stringify(desired) },
    )
    if (updateResponse.ok) {
      const payload = await responsePayload(updateResponse)
      const id = payload?.id
      if (typeof id !== 'string' || !id) {
        throw new Error('Google Calendar returned an invalid updated event.')
      }
      return { id, action: 'updated' as const }
    }
    if (![404, 410].includes(updateResponse.status)) {
      throw await googleRequestError('Updating a Google event', updateResponse)
    }
  }

  const createResponse = await fetcher(`${collectionUrl}?sendUpdates=none`, {
    method: 'POST',
    headers,
    body: JSON.stringify(desired),
  })
  if (!createResponse.ok) {
    throw await googleRequestError('Creating a Google event', createResponse)
  }
  const payload = await responsePayload(createResponse)
  const id = payload?.id
  if (typeof id !== 'string' || !id) {
    throw new Error('Google Calendar returned an invalid created event.')
  }
  return { id, action: 'created' as const }
}

async function deleteGoogleEvent(
  accessToken: string,
  calendarId: string,
  eventId: string,
  fetcher: Fetcher,
) {
  const response = await fetcher(
    `${googleCalendarApiUrl()}/calendars/${encodeURIComponent(calendarId)}`
      + `/events/${encodeURIComponent(eventId)}?sendUpdates=none`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  )
  if (response.ok) return true
  if ([404, 410].includes(response.status)) return false
  throw await googleRequestError('Deleting a Google event', response)
}

function shortError(error: unknown) {
  const message = error instanceof Error ? error.message : 'Unknown Google Calendar error.'
  return message.slice(0, 1000)
}

// Google asks clients that hit its per-user rate limit to back off and retry.
// Only answers that guarantee the request was not applied are retried, so a
// create is never repeated after Google may already have stored it.
const GOOGLE_RETRY_DELAYS_MS = [500, 1500, 3500]
const GOOGLE_RATE_LIMIT_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded'])
const DEFAULT_GOOGLE_WRITE_CONCURRENCY = 3

async function isTransientGoogleFailure(response: Response) {
  if (response.ok) return false
  if (response.status === 429 || response.status === 503) return true
  if (response.status !== 403) return false

  const payload = await responsePayload(response.clone())
  return GOOGLE_RATE_LIMIT_REASONS.has(googleErrorDetails(response, payload).reason ?? '')
}

function retryingFetcher(
  fetcher: Fetcher,
  sleep: (ms: number) => Promise<void>,
): Fetcher {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    for (let attempt = 0; ; attempt += 1) {
      const response = await fetcher(input, init)
      if (
        attempt >= GOOGLE_RETRY_DELAYS_MS.length
        || !(await isTransientGoogleFailure(response))
      ) return response

      await response.body?.cancel().catch(() => {})
      await sleep(GOOGLE_RETRY_DELAYS_MS[attempt] * (0.75 + Math.random() * 0.5))
    }
  }) as Fetcher
}

/**
 * Runs `handler` over `items` with a bounded number in flight. No new item
 * starts once `shouldStop()` is true; the number of items that never started
 * is returned. An error thrown by a handler stops the pool and propagates.
 */
async function runPool<T>(
  items: T[],
  concurrency: number,
  shouldStop: () => boolean,
  handler: (item: T) => Promise<void>,
) {
  let next = 0
  let aborted = false

  const worker = async () => {
    while (!aborted && next < items.length && !shouldStop()) {
      const item = items[next]
      next += 1
      try {
        await handler(item)
      } catch (error) {
        aborted = true
        throw error
      }
    }
  }

  const workers = Math.min(Math.max(1, Math.floor(concurrency)), items.length)
  await Promise.all(Array.from({ length: workers }, worker))
  return items.length - next
}

interface PendingUpsert {
  schedule: GoogleCalendarSchedule
  desired: GoogleEventPayload
  payloadHash: string
  remote: ManagedGoogleEvent | undefined
  linkedId: string | null
}

export async function synchronizeGoogleCalendar(
  snapshot: GoogleCalendarSyncSnapshot,
  accessToken: string,
  baseFetcher: Fetcher = fetch,
  options: GoogleCalendarSyncOptions = {},
): Promise<GoogleCalendarSyncOutcome> {
  const now = options.now ?? Date.now
  const sleep = options.sleep
    ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const concurrency = options.concurrency ?? DEFAULT_GOOGLE_WRITE_CONCURRENCY
  const shouldStop = () => options.deadline !== undefined && now() >= options.deadline
  const fetcher = retryingFetcher(baseFetcher, sleep)

  const remoteEvents = await listManagedGoogleEvents(
    accessToken,
    snapshot.calendarId,
    fetcher,
  )
  const activeScheduleIds = new Set(snapshot.schedules.map(({ scheduleId }) => scheduleId))
  const links = new Map(snapshot.links.map((link) => [link.scheduleId, link]))
  const remoteBySchedule = new Map<string, ManagedGoogleEvent>()
  const remoteToDelete: ManagedGoogleEvent[] = []
  const results = new Map<string, GoogleCalendarSyncResult>()
  const deletedEventIds = new Set<string>()
  const errors: string[] = []
  let created = 0
  let updated = 0
  let unchanged = 0
  let deleted = 0
  let failed = 0

  for (const remote of remoteEvents) {
    if (!activeScheduleIds.has(remote.scheduleId) || remoteBySchedule.has(remote.scheduleId)) {
      remoteToDelete.push(remote)
    } else {
      remoteBySchedule.set(remote.scheduleId, remote)
    }
  }

  // Events that already match cost no Google call, so only the rest is queued.
  const pendingUpserts: PendingUpsert[] = []
  for (const schedule of snapshot.schedules) {
    const details = buildGoogleCalendarEvent(schedule)
    const remote = remoteBySchedule.get(schedule.scheduleId)
    // Once the app writes the purchasing section, the event is the details and the app's lines, and
    // what Google had there is replaced. Until then the section added in Google is kept, and the hash
    // is of the ValtrimBilling details only: that section changes every day and is not what this link
    // records.
    const ownsPurchasing = Array.isArray(schedule.purchasingLines)
    const written = ownsPurchasing
      ? withPurchasingSection(details, schedule.purchasingLines ?? [])
      : details
    const payloadHash = await hashGoogleCalendarEvent(written)
    const desired = ownsPurchasing
      ? written
      : withKeptGoogleDescription(details, remote?.resource.description)

    if (remote && googleEventMatches(remote.resource, desired)) {
      unchanged += 1
      // Only a link that says something else is saved again: this runs after
      // every calendar change, and a change touches few events.
      const link = links.get(schedule.scheduleId)
      if (
        link?.status !== 'SYNCED'
        || link.googleEventId !== remote.id
        || link.payloadHash !== payloadHash
      ) {
        results.set(schedule.scheduleId, {
          scheduleId: schedule.scheduleId,
          googleEventId: remote.id,
          payloadHash,
          status: 'SYNCED',
          lastError: null,
        })
      }
      continue
    }

    pendingUpserts.push({
      schedule,
      desired,
      payloadHash,
      remote,
      linkedId: links.get(schedule.scheduleId)?.googleEventId ?? null,
    })
  }

  const upsert = async ({ schedule, desired, payloadHash, remote, linkedId }: PendingUpsert) => {
    try {
      const saved = await upsertGoogleEvent(
        accessToken,
        snapshot.calendarId,
        desired,
        remote?.id ?? linkedId,
        fetcher,
      )
      if (saved.action === 'created') created += 1
      else updated += 1
      results.set(schedule.scheduleId, {
        scheduleId: schedule.scheduleId,
        googleEventId: saved.id,
        payloadHash,
        status: 'SYNCED',
        lastError: null,
      })
    } catch (error) {
      if (requiresGoogleReconnect(error)) throw error
      failed += 1
      const message = shortError(error)
      errors.push(message)
      results.set(schedule.scheduleId, {
        scheduleId: schedule.scheduleId,
        googleEventId: remote?.id ?? linkedId,
        payloadHash: null,
        status: 'ERROR',
        lastError: message,
      })
    }
  }

  const removeRemote = async (remote: ManagedGoogleEvent) => {
    try {
      if (await deleteGoogleEvent(
        accessToken,
        snapshot.calendarId,
        remote.id,
        fetcher,
      )) deleted += 1
      deletedEventIds.add(remote.id)

      if (!activeScheduleIds.has(remote.scheduleId) && links.has(remote.scheduleId)) {
        results.set(remote.scheduleId, {
          scheduleId: remote.scheduleId,
          googleEventId: remote.id,
          payloadHash: null,
          status: 'DELETED',
          lastError: null,
        })
      }
    } catch (error) {
      if (requiresGoogleReconnect(error)) throw error
      failed += 1
      const message = shortError(error)
      errors.push(message)
      if (!activeScheduleIds.has(remote.scheduleId) && links.has(remote.scheduleId)) {
        results.set(remote.scheduleId, {
          scheduleId: remote.scheduleId,
          googleEventId: remote.id,
          payloadHash: null,
          status: 'ERROR',
          lastError: message,
        })
      }
    }
  }

  const removeLink = async (link: GoogleCalendarLink) => {
    try {
      if (link.googleEventId && !deletedEventIds.has(link.googleEventId)) {
        if (await deleteGoogleEvent(
          accessToken,
          snapshot.calendarId,
          link.googleEventId,
          fetcher,
        )) deleted += 1
      }
      results.set(link.scheduleId, {
        scheduleId: link.scheduleId,
        googleEventId: link.googleEventId,
        payloadHash: null,
        status: 'DELETED',
        lastError: null,
      })
    } catch (error) {
      if (requiresGoogleReconnect(error)) throw error
      failed += 1
      const message = shortError(error)
      errors.push(message)
      results.set(link.scheduleId, {
        scheduleId: link.scheduleId,
        googleEventId: link.googleEventId,
        payloadHash: null,
        status: 'ERROR',
        lastError: message,
      })
    }
  }

  const orphanLinks = () => snapshot.links.filter((link) =>
    !activeScheduleIds.has(link.scheduleId)
    && link.status !== 'DELETED'
    && !results.has(link.scheduleId)
  )

  // Creates and updates first, then deletions; each phase only starts once the
  // previous one finished, and a phase that runs out of time hands the rest
  // (and every later phase) to the next call.
  let remaining = await runPool(pendingUpserts, concurrency, shouldStop, upsert)
  if (remaining > 0) {
    remaining += remoteToDelete.length + orphanLinks().length
  } else {
    remaining = await runPool(remoteToDelete, concurrency, shouldStop, removeRemote)
    if (remaining > 0) {
      remaining += orphanLinks().length
    } else {
      remaining = await runPool(orphanLinks(), concurrency, shouldStop, removeLink)
    }
  }

  return {
    created,
    updated,
    unchanged,
    deleted,
    failed,
    remaining,
    lastError: failed > 0
      ? `${failed} Google Calendar operation${failed === 1 ? '' : 's'} failed. ${errors[0]}`
        .slice(0, 1000)
      : remaining > 0
      ? `${remaining} Google Calendar operation${remaining === 1 ? '' : 's'} still pending. Run Sync now again.`
      : null,
    results: [...results.values()],
  }
}
