// Purchasing Control (PO Check), stage 2: the app's purchasing lines next to what Google shows today.
//
// The PO Check reads the Google events (never writes them) and, for each event of its window, says whether
// the lines the app would write are the ones the event already shows. Before the cut-over the lines in
// Google are the outside automation's, so this is how both are compared side by side.

import type { PurchasingCheckResult } from './purchasingCheck.ts'

export type GoogleComparison =
  | 'SAME'
  | 'DIFFERENT'
  | 'APP_ONLY'
  | 'GOOGLE_ONLY'
  | 'NONE'
  | 'NOT_IN_GOOGLE'

export interface EventGoogleSection {
  comparison: GoogleComparison
  /** The lines the event shows in Google today; [] when it shows none, null when the event is not in Google. */
  googleLines: string[] | null
  /** App lines Google does not show. */
  missingInGoogle: string[]
  /** Lines Google shows that the app would not write. */
  onlyInGoogle: string[]
}

export interface GoogleSectionSummary {
  status: 'READ' | 'NOT_CONNECTED' | 'UNAVAILABLE'
  /** Whether the app already writes the section (cut-over done). */
  writesEnabled: boolean
  error?: string
  counts: Record<GoogleComparison, number>
}

/** The same line, whatever spacing it was written with. */
export function comparableLine(line: string) {
  return line.replace(/\s+/gu, ' ').trim()
}

function multisetDifference(from: string[], remove: string[]) {
  const left = new Map<string, number>()
  for (const line of remove) left.set(line, (left.get(line) ?? 0) + 1)
  const rest: string[] = []
  for (const line of from) {
    const count = left.get(line) ?? 0
    if (count > 0) left.set(line, count - 1)
    else rest.push(line)
  }
  return rest
}

/** How the app lines compare with Google's; the order of the lines does not count. */
export function compareSections(appLines: readonly string[], googleLines: readonly string[] | null): EventGoogleSection {
  if (googleLines === null) {
    return { comparison: 'NOT_IN_GOOGLE', googleLines: null, missingInGoogle: [], onlyInGoogle: [] }
  }
  const app = appLines.map(comparableLine).filter(Boolean)
  const google = googleLines.map(comparableLine).filter(Boolean)
  const missingInGoogle = multisetDifference(app, google)
  const onlyInGoogle = multisetDifference(google, app)
  let comparison: GoogleComparison
  if (app.length === 0 && google.length === 0) comparison = 'NONE'
  else if (missingInGoogle.length === 0 && onlyInGoogle.length === 0) comparison = 'SAME'
  else if (google.length === 0) comparison = 'APP_ONLY'
  else if (app.length === 0) comparison = 'GOOGLE_ONLY'
  else comparison = 'DIFFERENT'
  return { comparison, googleLines: google, missingInGoogle, onlyInGoogle }
}

export function emptyComparisonCounts(): Record<GoogleComparison, number> {
  return { SAME: 0, DIFFERENT: 0, APP_ONLY: 0, GOOGLE_ONLY: 0, NONE: 0, NOT_IN_GOOGLE: 0 }
}

/**
 * The result with, on each event of the window, how its lines compare with Google.
 * `googleLinesBySchedule` holds every ValtrimBilling event found in Google: its lines, or [] when it shows none.
 */
export function withGoogleComparison<T extends PurchasingCheckResult>(
  result: T,
  googleLinesBySchedule: ReadonlyMap<string, string[]>,
  writesEnabled: boolean,
): T & { google: GoogleSectionSummary } {
  const counts = emptyComparisonCounts()
  const events = result.events.map((event) => {
    if (!event.inWindow) return event
    const section = compareSections(
      event.lines.map((line) => line.text),
      googleLinesBySchedule.get(event.scheduleId) ?? null,
    )
    counts[section.comparison] += 1
    return { ...event, google: section }
  })
  return { ...result, events, google: { status: 'READ', writesEnabled, counts } }
}

/** The result when Google could not be read: the lines are still there, without a comparison. */
export function withoutGoogleComparison<T extends PurchasingCheckResult>(
  result: T,
  status: 'NOT_CONNECTED' | 'UNAVAILABLE',
  writesEnabled: boolean,
  error?: string,
): T & { google: GoogleSectionSummary } {
  return {
    ...result,
    google: { status, writesEnabled, ...(error ? { error } : {}), counts: emptyComparisonCounts() },
  }
}
