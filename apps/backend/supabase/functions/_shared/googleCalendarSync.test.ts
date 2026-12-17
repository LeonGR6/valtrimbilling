import { assert, assertEquals, assertMatch } from '@std/assert'
import {
  buildGoogleCalendarEvent,
  EXT_ALWAYS_YELLOW,
  googleEventColorId,
  googlePurchasingLines,
  hashGoogleCalendarEvent,
  keptGoogleDescription,
  localGoogleApiBase,
  purchasingSection,
  refreshGoogleAccessToken,
  requiresGoogleReconnect,
  synchronizeGoogleCalendar,
  type GoogleCalendarSchedule,
  type GoogleCalendarSyncSnapshot,
} from './googleCalendarSync.ts'

const schedule: GoogleCalendarSchedule = {
  scheduleId: '101',
  activityId: '22',
  stageType: 'EXT',
  variant: 'BASE',
  scheduledDate: '2026-09-14',
  dateOwner: 'TENTATIVE',
  scheduleNote: 'Confirm delivery.',
  activityNotes: 'Use north entrance.',
  orderMaterial: true,
  jobCode: 'JOB-01',
  community: 'River Walk',
  builderName: 'Acme Builder',
  phaseCode: '3',
  building: 'B',
  supervisorName: 'Sam Supervisor',
  superintendentName: 'Jamie Superintendent',
  lotNumbers: ['1', '2', '3', '5'],
}

function snapshot(
  schedules: GoogleCalendarSchedule[] = [schedule],
  links: GoogleCalendarSyncSnapshot['links'] = [],
): GoogleCalendarSyncSnapshot {
  return {
    calendarId: 'calendar@group.calendar.google.com',
    refreshToken: 'refresh-token',
    schedules,
    links,
  }
}

Deno.test('refreshes a Google access token without exposing the refresh token', async () => {
  const calls: Array<{ url: string; body: string }> = []
  const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), body: String(init?.body) })
    return Promise.resolve(Response.json({
      access_token: 'new-access-token',
      expires_in: 3600,
    }))
  }) as typeof fetch

  const accessToken = await refreshGoogleAccessToken(
    'client-id',
    'client-secret',
    'refresh-token',
    fetcher,
  )

  assertEquals(accessToken, 'new-access-token')
  assertEquals(calls.length, 1)
  assert(calls[0].body.includes('grant_type=refresh_token'))
  assert(calls[0].body.includes('refresh_token=refresh-token'))
})

Deno.test('builds a complete all-day Google event from persisted Production data', async () => {
  const event = buildGoogleCalendarEvent(schedule)

  assertEquals(event.summary, 'River Walk · P3 B · (1–3, 5) · EXT')
  assertEquals(event.start.date, '2026-09-14')
  assertEquals(event.end.date, '2026-09-15')
  assertEquals(event.status, 'tentative')
  assertEquals(event.colorId, '5')
  assertEquals(event.extendedProperties.private.valtrimScheduleId, '101')
  assertMatch(event.description, /Changes made in Google are overwritten/u)
  assertMatch(await hashGoogleCalendarEvent(event), /^[0-9a-f]{64}$/u)
})

Deno.test('maps ValtrimBilling Production tones to Google event colors', () => {
  assertEquals(googleEventColorId({ stageType: 'EXT', orderMaterial: false }), EXT_ALWAYS_YELLOW ? '5' : '3')
  assertEquals(googleEventColorId({ stageType: 'EXT', orderMaterial: true }), '5')
  assertEquals(googleEventColorId({ stageType: 'DM', orderMaterial: false }), '11')
  assertEquals(googleEventColorId({ stageType: 'HW', orderMaterial: false }), '7')
  assertEquals(
    googleEventColorId({ stageType: 'DM', orderMaterial: false, dateOwner: 'TENTATIVE', variant: 'BASE' }),
    '6',
  )
  assertEquals(
    googleEventColorId({ stageType: 'DM', orderMaterial: false, dateOwner: 'SUPERVISOR', variant: 'BASE' }),
    '11',
  )
  assertEquals(
    googleEventColorId({ stageType: 'DM', orderMaterial: false, dateOwner: 'TENTATIVE', variant: 'BASEBOARD_INSTALL' }),
    '11',
  )
  assertEquals(
    googleEventColorId({ stageType: 'HW', orderMaterial: false, dateOwner: 'TENTATIVE', variant: 'BASE' }),
    '7',
  )
  assertEquals(googleEventColorId({ stageType: 'SHUTTER', orderMaterial: false }), undefined)
})

Deno.test('creates a missing Google event and returns a durable mapping', async () => {
  const calls: Array<{ url: string; method: string }> = []
  const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET' })
    if (!init?.method) return Promise.resolve(Response.json({ items: [] }))
    return Promise.resolve(Response.json({ id: 'google-event-101' }))
  }) as typeof fetch

  const outcome = await synchronizeGoogleCalendar(snapshot(), 'access-token', fetcher)

  assertEquals(outcome.created, 1)
  assertEquals(outcome.failed, 0)
  assertEquals(outcome.results[0].googleEventId, 'google-event-101')
  assertEquals(outcome.results[0].status, 'SYNCED')
  assertEquals(calls.map(({ method }) => method), ['GET', 'POST'])
})

Deno.test('leaves matching local events unchanged and deletes inactive linked events', async () => {
  const desired = buildGoogleCalendarEvent(schedule)
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    if (!init?.method) {
      return Promise.resolve(Response.json({
        items: [
          { id: 'google-event-101', ...desired },
          {
            id: 'google-event-202',
            extendedProperties: {
              private: { valtrimSource: 'ValtrimBilling', valtrimScheduleId: '202' },
            },
          },
        ],
      }))
    }
    assertEquals(init.method, 'DELETE')
    return Promise.resolve(new Response(null, { status: 204 }))
  }) as typeof fetch

  const outcome = await synchronizeGoogleCalendar(snapshot([schedule], [{
    scheduleId: '202',
    googleEventId: 'google-event-202',
    payloadHash: 'a'.repeat(64),
    status: 'SYNCED',
  }]), 'access-token', fetcher)

  assertEquals(outcome.unchanged, 1)
  assertEquals(outcome.deleted, 1)
  assertEquals(outcome.results.find(({ scheduleId }) => scheduleId === '202')?.status, 'DELETED')
})

Deno.test('saving a Job, Phase or Builder without a visible change rewrites nothing', async () => {
  // The database still sends when the sources were last saved, and events
  // already in Google still carry the time of the sync that wrote them.
  const saved = { ...schedule, sourceUpdatedAt: '2026-11-30 16:41:00+00' }
  const desired = buildGoogleCalendarEvent(saved)
  assertEquals('valtrimSourceUpdatedAt' in desired.extendedProperties.private, false)

  const methods: string[] = []
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    methods.push(init?.method ?? 'GET')
    return Promise.resolve(Response.json({
      items: [{
        id: 'google-event-101',
        ...desired,
        extendedProperties: {
          private: {
            ...desired.extendedProperties.private,
            valtrimSourceUpdatedAt: '2026-09-14 20:00:00+00',
          },
        },
      }],
    }))
  }) as typeof fetch

  const outcome = await synchronizeGoogleCalendar(snapshot([saved]), 'access-token', fetcher)

  assertEquals(methods, ['GET'])
  assertEquals(outcome.unchanged, 1)
  assertEquals(outcome.updated, 0)
})

Deno.test('an unchanged event is saved again only when its link says something else', async () => {
  const desired = buildGoogleCalendarEvent(schedule)
  const link = {
    scheduleId: '101',
    googleEventId: 'google-event-101',
    payloadHash: await hashGoogleCalendarEvent(desired),
    status: 'SYNCED' as const,
  }
  const fetcher = (() => Promise.resolve(Response.json({
    items: [{ id: 'google-event-101', ...desired }],
  }))) as typeof fetch
  const resultsFor = async (links: GoogleCalendarSyncSnapshot['links']) => {
    const outcome = await synchronizeGoogleCalendar(
      snapshot([schedule], links),
      'access-token',
      fetcher,
    )
    assertEquals(outcome.unchanged, 1)
    return outcome.results.map(({ status }) => status)
  }

  assertEquals(await resultsFor([link]), [])
  assertEquals(await resultsFor([]), ['SYNCED'])
  assertEquals(await resultsFor([{ ...link, status: 'ERROR' }]), ['SYNCED'])
  assertEquals(await resultsFor([{ ...link, googleEventId: 'another-event' }]), ['SYNCED'])
  assertEquals(await resultsFor([{ ...link, payloadHash: 'd'.repeat(64) }]), ['SYNCED'])
})

Deno.test('updates an existing Google event when its color differs from ValtrimBilling', async () => {
  const desired = buildGoogleCalendarEvent(schedule)
  const methods: string[] = []
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    methods.push(method)
    if (method === 'GET') {
      return Promise.resolve(Response.json({
        items: [{ id: 'google-event-101', ...desired, colorId: '1' }],
      }))
    }
    assertEquals(method, 'PUT')
    assertEquals(JSON.parse(String(init?.body)).colorId, '5')
    return Promise.resolve(Response.json({ id: 'google-event-101' }))
  }) as typeof fetch

  const outcome = await synchronizeGoogleCalendar(snapshot(), 'access-token', fetcher)

  assertEquals(methods, ['GET', 'PUT'])
  assertEquals(outcome.updated, 1)
  assertEquals(outcome.created, 0)
  assertEquals(outcome.failed, 0)
})

Deno.test('recreates an event when its previous Google ID no longer exists', async () => {
  const methods: string[] = []
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    methods.push(method)
    if (method === 'GET') return Promise.resolve(Response.json({ items: [] }))
    if (method === 'PUT') {
      return Promise.resolve(Response.json(
        { error: { message: 'Not found' } },
        { status: 404 },
      ))
    }
    return Promise.resolve(Response.json({ id: 'replacement-google-event' }))
  }) as typeof fetch

  const outcome = await synchronizeGoogleCalendar(snapshot([schedule], [{
    scheduleId: '101',
    googleEventId: 'deleted-google-event',
    payloadHash: 'b'.repeat(64),
    status: 'SYNCED',
  }]), 'access-token', fetcher)

  assertEquals(methods, ['GET', 'PUT', 'POST'])
  assertEquals(outcome.created, 1)
  assertEquals(outcome.results[0].googleEventId, 'replacement-google-event')
})

function manySchedules(count: number): GoogleCalendarSchedule[] {
  return Array.from({ length: count }, (_, index) => ({
    ...schedule,
    scheduleId: String(1000 + index),
    activityId: String(2000 + index),
    lotNumbers: [String(index + 1)],
  }))
}

const noSleep = () => Promise.resolve()

Deno.test('creates many events with a bounded number of Google writes in flight', async () => {
  let inFlight = 0
  let maxInFlight = 0
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    if (!init?.method) return Response.json({ items: [] })
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    await new Promise((resolve) => setTimeout(resolve, 2))
    inFlight -= 1
    return Response.json({ id: `event-${crypto.randomUUID()}` })
  }) as typeof fetch

  const outcome = await synchronizeGoogleCalendar(
    snapshot(manySchedules(25)),
    'access-token',
    fetcher,
    { concurrency: 4, sleep: noSleep },
  )

  assertEquals(outcome.created, 25)
  assertEquals(outcome.failed, 0)
  assertEquals(outcome.remaining, 0)
  assertEquals(outcome.results.length, 25)
  assertEquals(maxInFlight, 4)
})

Deno.test('stops starting Google writes at the deadline and reports what is left', async () => {
  const methods: string[] = []
  let clock = 0
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    methods.push(method)
    if (method === 'GET') return Promise.resolve(Response.json({ items: [] }))
    clock += 10
    return Promise.resolve(Response.json({ id: `event-${methods.length}` }))
  }) as typeof fetch

  const outcome = await synchronizeGoogleCalendar(
    snapshot(manySchedules(10), [{
      scheduleId: '77',
      googleEventId: 'google-event-77',
      payloadHash: 'c'.repeat(64),
      status: 'SYNCED',
    }]),
    'access-token',
    fetcher,
    { concurrency: 1, deadline: 30, now: () => clock, sleep: noSleep },
  )

  // Three creates reach the deadline; the 7 left and the pending deletion wait.
  assertEquals(outcome.created, 3)
  assertEquals(outcome.remaining, 8)
  assertEquals(outcome.results.length, 3)
  assertEquals(methods, ['GET', 'POST', 'POST', 'POST'])
  assertMatch(outcome.lastError ?? '', /8 Google Calendar operations still pending/u)
})

Deno.test('a second call resumes from what Google already holds without repeating creates', async () => {
  const stored = new Map<string, Record<string, unknown>>()
  let clock = 0
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    if (!init?.method) {
      return Promise.resolve(Response.json({ items: [...stored.values()] }))
    }
    clock += 10
    const body = JSON.parse(String(init.body))
    const id = `event-${body.extendedProperties.private.valtrimScheduleId}`
    stored.set(id, { id, ...body })
    return Promise.resolve(Response.json({ id }))
  }) as typeof fetch
  const schedules = manySchedules(6)

  const first = await synchronizeGoogleCalendar(
    snapshot(schedules),
    'access-token',
    fetcher,
    { concurrency: 1, deadline: 40, now: () => clock, sleep: noSleep },
  )
  const second = await synchronizeGoogleCalendar(
    snapshot(schedules),
    'access-token',
    fetcher,
    { concurrency: 1, sleep: noSleep },
  )

  assertEquals(first.created, 4)
  assertEquals(first.remaining, 2)
  assertEquals(second.created, 2)
  assertEquals(second.unchanged, 4)
  assertEquals(second.remaining, 0)
  assertEquals(stored.size, 6)
})

Deno.test('retries a Google rate limit with a pause and then succeeds', async () => {
  const sleeps: number[] = []
  let posts = 0
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    if (!init?.method) return Promise.resolve(Response.json({ items: [] }))
    posts += 1
    if (posts < 3) {
      return Promise.resolve(Response.json(
        { error: { code: 403, message: 'Rate Limit Exceeded', errors: [{ reason: 'rateLimitExceeded' }] } },
        { status: 403 },
      ))
    }
    return Promise.resolve(Response.json({ id: 'google-event-101' }))
  }) as typeof fetch

  const outcome = await synchronizeGoogleCalendar(
    snapshot(),
    'access-token',
    fetcher,
    { sleep: (ms) => { sleeps.push(ms); return Promise.resolve() } },
  )

  assertEquals(posts, 3)
  assertEquals(sleeps.length, 2)
  assert(sleeps[1] > sleeps[0])
  assertEquals(outcome.created, 1)
  assertEquals(outcome.failed, 0)
})

Deno.test('gives up on a persistent 429 and records the event as failed', async () => {
  let posts = 0
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    if (!init?.method) return Promise.resolve(Response.json({ items: [] }))
    posts += 1
    return Promise.resolve(Response.json(
      { error: { code: 429, message: 'Too Many Requests' } },
      { status: 429 },
    ))
  }) as typeof fetch

  const outcome = await synchronizeGoogleCalendar(
    snapshot(),
    'access-token',
    fetcher,
    { sleep: noSleep },
  )

  assertEquals(posts, 4)
  assertEquals(outcome.created, 0)
  assertEquals(outcome.failed, 1)
  assertEquals(outcome.results[0].status, 'ERROR')
})

Deno.test('does not retry an error that is not a rate limit', async () => {
  let posts = 0
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    if (!init?.method) return Promise.resolve(Response.json({ items: [] }))
    posts += 1
    return Promise.resolve(Response.json(
      { error: { code: 400, message: 'Invalid value' } },
      { status: 400 },
    ))
  }) as typeof fetch

  const outcome = await synchronizeGoogleCalendar(
    snapshot(),
    'access-token',
    fetcher,
    { sleep: noSleep },
  )

  assertEquals(posts, 1)
  assertEquals(outcome.failed, 1)
})

Deno.test('an expired Google authorization stops the whole sync', async () => {
  let posts = 0
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    if (!init?.method) return Promise.resolve(Response.json({ items: [] }))
    posts += 1
    return Promise.resolve(Response.json(
      { error: { code: 401, message: 'Invalid Credentials' } },
      { status: 401 },
    ))
  }) as typeof fetch

  let rejected = false
  try {
    await synchronizeGoogleCalendar(
      snapshot(manySchedules(20)),
      'access-token',
      fetcher,
      { concurrency: 2, sleep: noSleep },
    )
  } catch (error) {
    rejected = requiresGoogleReconnect(error)
  }

  assert(rejected)
  assert(posts <= 4)
})

Deno.test('a baseboard install is named in its Google Calendar event', () => {
  const event = buildGoogleCalendarEvent({
    ...schedule,
    stageType: 'DM',
    variant: 'BASEBOARD_INSTALL',
    orderMaterial: false,
  })

  assertMatch(event.summary, / · DM BASEBOARD INSTALL$/u)
})

Deno.test('a weatherstripping is named in its Google Calendar event, in the HW color', () => {
  const weatherstripping = {
    ...schedule,
    stageType: 'HW' as const,
    variant: 'WEATHERSTRIPPING' as const,
    orderMaterial: false,
  }
  const event = buildGoogleCalendarEvent(weatherstripping)

  assertMatch(event.summary, / · HW WEATHERSTRIPPING$/u)
  assertEquals(googleEventColorId(weatherstripping), googleEventColorId({ ...weatherstripping, variant: 'BASE' }))
})

Deno.test('a confirmed event has "* " before its name in Google', () => {
  assertMatch(buildGoogleCalendarEvent({ ...schedule, confirmed: true }).summary, /^\* River Walk · /u)
  assertMatch(buildGoogleCalendarEvent({ ...schedule, confirmed: false }).summary, /^River Walk · /u)
})

Deno.test('Lots with a decimal are listed on their own, not joined into a range', () => {
  const event = buildGoogleCalendarEvent({ ...schedule, lotNumbers: ['12', '12.1', '13', '14'] })

  assertEquals(event.summary, 'River Walk · P3 B · (12, 12.1, 13–14) · EXT')
})

Deno.test('the Google name is the line of the Month view: Community · Phase Building · (Lots) · Event', () => {
  const event = buildGoogleCalendarEvent({
    ...schedule,
    stageType: 'HW',
    variant: 'BASE',
    community: 'ANZA',
    phaseCode: 'Phase 2',
    building: '2',
    lotNumbers: ['6', '7', '8', '9', '10', '11'],
  })

  assertEquals(event.summary, 'ANZA · P2 B2 · (6–11) · HW')
  assertEquals(
    buildGoogleCalendarEvent({ ...schedule, building: '', lotNumbers: ['4'] }).summary,
    'River Walk · P3 · (4) · EXT',
  )
})

// What the PO Check automation adds under the ValtrimBilling details: five blank lines, then its log.
const purchasingLog = '\n\n\n\n\n\n'
  + 'River Walk P3 BB (1–3, 5) DM\n'
  + 'December 11, 2026\n'
  + '✓ EXT DOORS - PO# 10001 - VENDOR DATE: 10/5/2026 - REC. DATE: 10/5/2026 - NOTE: C\n'
  + '\n'
  + '✓ INT DOORS - PO# 10002 - VENDOR DATE: 10/1/2026 - REC. DATE: 10/1/2026 - NOTE: C 10/15/2026'

Deno.test('a Purchasing Log added in Google alone rewrites nothing', async () => {
  const desired = buildGoogleCalendarEvent(schedule)
  const methods: string[] = []
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    methods.push(init?.method ?? 'GET')
    return Promise.resolve(Response.json({
      items: [{ id: 'google-event-101', ...desired, description: desired.description + purchasingLog }],
    }))
  }) as typeof fetch

  const outcome = await synchronizeGoogleCalendar(snapshot(), 'access-token', fetcher)

  assertEquals(methods, ['GET'])
  assertEquals(outcome.unchanged, 1)
  // The link keeps the hash of the ValtrimBilling details, whatever the log says.
  assertEquals(outcome.results[0].payloadHash, await hashGoogleCalendarEvent(desired))
})

Deno.test('an event that changes keeps the Purchasing Log under its new details', async () => {
  const before = buildGoogleCalendarEvent(schedule)
  const moved = { ...schedule, scheduledDate: '2026-09-21', dateOwner: 'SUPERVISOR' as const }
  const after = buildGoogleCalendarEvent(moved)
  const bodies: Array<Record<string, unknown>> = []
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    if (!init?.method) {
      return Promise.resolve(Response.json({
        items: [{ id: 'google-event-101', ...before, description: before.description + purchasingLog }],
      }))
    }
    assertEquals(init.method, 'PUT')
    bodies.push(JSON.parse(String(init.body)))
    return Promise.resolve(Response.json({ id: 'google-event-101' }))
  }) as typeof fetch

  const outcome = await synchronizeGoogleCalendar(snapshot([moved]), 'access-token', fetcher)

  assertEquals(outcome.updated, 1)
  assertEquals(bodies[0].description, after.description + purchasingLog)
  assertEquals((bodies[0].start as { date: string }).date, '2026-09-21')
  assertEquals(bodies[0].colorId, after.colorId)
  assertEquals(outcome.results[0].payloadHash, await hashGoogleCalendarEvent(after))
})

Deno.test('the section added in Google starts at two blank lines in a row, also as <br>', () => {
  const details = buildGoogleCalendarEvent(schedule).description
  assertEquals(keptGoogleDescription(details), '')
  assertEquals(keptGoogleDescription(details + purchasingLog), purchasingLog)
  assertEquals(keptGoogleDescription(undefined), '')
  // Blank lines alone at the end are not a section.
  assertEquals(keptGoogleDescription(details + '\n\n\n\n'), '')
  const html = 'Managed by ValtrimBilling.<br><br>Job: JOB-01<br><br><br><br>✓ HW - PO# 10003'
  assertEquals(keptGoogleDescription(html), '<br><br><br><br>✓ HW - PO# 10003')
})

Deno.test('notes with several blank lines are never taken for the section added in Google', () => {
  const noisy = { ...schedule, activityNotes: 'Gate code 1234\r\n\r\n\r\n\r\nCall first  ' }
  const description = buildGoogleCalendarEvent(noisy).description
  assertMatch(description, /Activity notes: Gate code 1234\n\nCall first$/u)
  assertEquals(keptGoogleDescription(description), '')
})

// How the PO Check automation really writes it: each separator line is an invisible left-to-right
// mark (U+200E) and two spaces, so the lines look blank in Google but are not empty.
const markedSeparator = '\n\u200e  '.repeat(5)
const markedLog = markedSeparator
  + '\n✓ HW - PO# 10010 - VENDOR DATE: 11/30/2026 - REC. DATE: 11/30/2026 - NOTE: C'
  + '\n✓ HW - PO# 10011 - VENDOR DATE: 11/30/2026 - REC. DATE: 11/30/2026 - NOTE: C'

Deno.test('separator lines with an invisible mark and spaces still start the kept section', () => {
  const details = buildGoogleCalendarEvent(schedule).description
  assertEquals(keptGoogleDescription(details + markedLog), markedLog)
  assertEquals(keptGoogleDescription(details + '\n\u00a0\n&nbsp;\n\u200b✓ HW - PO# 10012'), '\n\u00a0\n&nbsp;\n\u200b✓ HW - PO# 10012')
  // Invisible marks alone are not a section.
  assertEquals(keptGoogleDescription(details + markedSeparator), '')
})

Deno.test('a Sync now after the automation wrote its log keeps it, also when the event changes', async () => {
  const before = buildGoogleCalendarEvent(schedule)
  const moved = { ...schedule, dateOwner: 'SUPERVISOR' as const }
  const after = buildGoogleCalendarEvent(moved)
  const bodies: Array<Record<string, unknown>> = []
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    if (!init?.method) {
      return Promise.resolve(Response.json({
        items: [{ id: 'google-event-101', ...before, description: before.description + markedLog }],
      }))
    }
    bodies.push(JSON.parse(String(init.body)))
    return Promise.resolve(Response.json({ id: 'google-event-101' }))
  }) as typeof fetch

  const unchanged = await synchronizeGoogleCalendar(snapshot(), 'access-token', fetcher)
  assertEquals(unchanged.unchanged, 1)
  assertEquals(bodies.length, 0)

  const outcome = await synchronizeGoogleCalendar(snapshot([moved]), 'access-token', fetcher)
  assertEquals(outcome.updated, 1)
  assertEquals(bodies[0].description, after.description + markedLog)
})

Deno.test('a note with blank lines made of invisible marks is never taken for the kept section', () => {
  const noisy = { ...schedule, scheduleNote: 'On 10/1 to 11/19\n\u200e  \n\u200e  \n\u200e  \nOn 12/9 to 12/29' }
  const description = buildGoogleCalendarEvent(noisy).description
  assertEquals(keptGoogleDescription(description), '')
})

// Stage 2 of the PO Check: once the app owns the purchasing section, it writes its own lines there.
const appLines = [
  '✓ HW - PO# 10010 - VENDOR DATE: 11/30/2026 - REC. DATE: 11/30/2026 - NOTE: C',
  'BATH ACC - PO# 10013 - VENDOR DATE: 12/22/2026 - REC. DATE: — - NOTE: —',
]

Deno.test('the app writes its purchasing section like the automation: five marked separators, then the lines', () => {
  const section = purchasingSection(appLines)
  assertEquals(section, markedSeparator + '\n' + appLines.join('\n'))
  const details = buildGoogleCalendarEvent(schedule).description
  // Read back, it is the section added under the details, with the same lines.
  assertEquals(keptGoogleDescription(details + section), section)
  assertEquals(googlePurchasingLines(details + section), appLines)
  assertEquals(purchasingSection([]), '')
  assertEquals(purchasingSection(['  ', '']), '')
})

Deno.test('without purchasingLines the section added in Google is kept, as before', async () => {
  const desired = buildGoogleCalendarEvent(schedule)
  const methods: string[] = []
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    methods.push(init?.method ?? 'GET')
    return Promise.resolve(Response.json({
      items: [{ id: 'google-event-101', ...desired, description: desired.description + markedLog }],
    }))
  }) as typeof fetch

  const outcome = await synchronizeGoogleCalendar(
    snapshot([{ ...schedule, purchasingLines: null }]),
    'access-token',
    fetcher,
  )
  assertEquals(methods, ['GET'])
  assertEquals(outcome.unchanged, 1)
})

Deno.test('with purchasingLines the app replaces what Google had there with its own lines', async () => {
  const details = buildGoogleCalendarEvent(schedule)
  const bodies: Array<Record<string, unknown>> = []
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    if (!init?.method) {
      return Promise.resolve(Response.json({
        items: [{ id: 'google-event-101', ...details, description: details.description + markedLog }],
      }))
    }
    assertEquals(init.method, 'PUT')
    bodies.push(JSON.parse(String(init.body)))
    return Promise.resolve(Response.json({ id: 'google-event-101' }))
  }) as typeof fetch

  const owned = { ...schedule, purchasingLines: appLines }
  const outcome = await synchronizeGoogleCalendar(snapshot([owned]), 'access-token', fetcher)

  assertEquals(outcome.updated, 1)
  const written = details.description + purchasingSection(appLines)
  assertEquals(bodies[0].description, written)
  // The link records the event as written, lines included.
  assertEquals(
    outcome.results[0].payloadHash,
    await hashGoogleCalendarEvent({ ...details, description: written }),
  )
})

Deno.test('an event that already shows the app lines costs no Google write', async () => {
  const details = buildGoogleCalendarEvent(schedule)
  const methods: string[] = []
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    methods.push(init?.method ?? 'GET')
    return Promise.resolve(Response.json({
      items: [{
        id: 'google-event-101',
        ...details,
        description: details.description + purchasingSection(appLines),
      }],
    }))
  }) as typeof fetch

  const outcome = await synchronizeGoogleCalendar(
    snapshot([{ ...schedule, purchasingLines: appLines }]),
    'access-token',
    fetcher,
  )
  assertEquals(methods, ['GET'])
  assertEquals(outcome.unchanged, 1)
})

Deno.test('an empty list removes the purchasing section the event had', async () => {
  const details = buildGoogleCalendarEvent(schedule)
  const bodies: Array<Record<string, unknown>> = []
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    if (!init?.method) {
      return Promise.resolve(Response.json({
        items: [{ id: 'google-event-101', ...details, description: details.description + markedLog }],
      }))
    }
    bodies.push(JSON.parse(String(init.body)))
    return Promise.resolve(Response.json({ id: 'google-event-101' }))
  }) as typeof fetch

  await synchronizeGoogleCalendar(
    snapshot([{ ...schedule, purchasingLines: [] }]),
    'access-token',
    fetcher,
  )
  assertEquals(bodies[0].description, details.description)
})

Deno.test('purchasing lines are read from a description Google gives as HTML', () => {
  const html = '<p>Per Juan on 10/21 to 10/27</p><p>‎<br />‎<br />‎<br />‎<br />‎<br />'
    + '✓ INT DOORS - PO# 10020 - VENDOR DATE: 3/3/2026 - REC. DATE: 3/3/2026 - NOTE: C 3/11/2026</p>'
  assertEquals(googlePurchasingLines(html), [
    '✓ INT DOORS - PO# 10020 - VENDOR DATE: 3/3/2026 - REC. DATE: 3/3/2026 - NOTE: C 3/11/2026',
  ])
  assertEquals(googlePurchasingLines(buildGoogleCalendarEvent(schedule).description), null)
  assertEquals(googlePurchasingLines('A &amp; B<br><br><br>HW - PO# 10021 - NOTE: A&amp;B'), ['HW - PO# 10021 - NOTE: A&B'])
})

Deno.test('only a plain-http address on this machine replaces the Google address', () => {
  assertEquals(localGoogleApiBase('http://host.docker.internal:8788'), 'http://host.docker.internal:8788')
  assertEquals(localGoogleApiBase('http://127.0.0.1:8788/x'), 'http://127.0.0.1:8788')
  assertEquals(localGoogleApiBase('http://localhost:8788'), 'http://localhost:8788')
  assertEquals(localGoogleApiBase('https://www.googleapis.com'), null)
  assertEquals(localGoogleApiBase('http://example.com:8788'), null)
  assertEquals(localGoogleApiBase('https://localhost:8788'), null)
  assertEquals(localGoogleApiBase(''), null)
  assertEquals(localGoogleApiBase(undefined), null)
})
