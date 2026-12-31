// Purchasing Control (PO Check), stage 4: the Calendar Note Maintenance Exceptions report.
//
// Once the app writes the purchasing lines, an event of the window whose lines the Google sync could not
// write today is reported: Google still shows its previous lines. Only events the app writes are looked at
// (a row in purchasing_event_lines that needs no review); the others keep what Google has on purpose.

import type { EventResult } from './purchasingCheck.ts'
import type { MaintenanceException } from './purchasingReportEmail.ts'

export interface SyncProblem {
  /** valtrim.google_calendar_event_links.last_error */
  error: string | null
  /** valtrim.google_calendar_event_links.last_attempted_at */
  attemptedAt: string | null
}

const PACIFIC = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  month: 'numeric',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

function phaseBuilding(event: Pick<EventResult, 'phaseCode' | 'building'>) {
  return [event.phaseCode ? `P${event.phaseCode}` : '', event.building ? `B${event.building}` : '']
    .filter(Boolean)
    .join(' ')
}

export function maintenanceRows(
  events: readonly EventResult[],
  written: ReadonlySet<string>,
  problems: ReadonlyMap<string, SyncProblem>,
): MaintenanceException[] {
  return events
    .filter((event) => event.inWindow && written.has(event.scheduleId) && problems.has(event.scheduleId))
    .map((event) => {
      const problem = problems.get(event.scheduleId)!
      return {
        scheduleId: event.scheduleId,
        calendarDate: event.date,
        calendarTitle: event.title,
        community: event.community,
        phaseBuilding: phaseBuilding(event),
        lots: (event.lots ?? []).join(', '),
        problem: problem.error?.trim() || 'Google Calendar did not accept the update.',
        lastAttempt: problem.attemptedAt ? `${PACIFIC.format(new Date(problem.attemptedAt))} (California)` : '',
      }
    })
}
