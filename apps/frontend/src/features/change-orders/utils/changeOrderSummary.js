// What the summary card of the Extra / CO form shows, worked out from what the form already knows.

import { EVENT_STATUS, PAST_LOT_EVENT } from './calendarEvents.js'

/** How each way of covering the Job reads in the summary. */
export const COVERAGE_LABELS = {
  lots: 'Specific lots',
  phase: 'Phases / Buildings',
  job: 'Entire Job',
  plans: 'Specific plan types',
}

/**
 * How many Lots go with each Calendar choice (`evaluations` as `evaluateLots` gives them), in the order EXT,
 * DM, HW, own event. Choices nobody uses are left out. `needOwn` counts the ones that will need an event of
 * their own whatever was chosen (the event is too close, passed or not on the Calendar). The lines without a
 * Lot count too when their evaluations are given (`placeEvaluations`, as `evaluatePlaces` gives them):
 * `otherLines` says how many of the total they are. One kept with EXT, DM or HW is not counted in `needOwn`: it
 * goes with that event of the Lot it names.
 */
export function eventBreakdown(evaluations = [], placeEvaluations = []) {
  const order = ['EXT', 'DM', 'HW', 'NONE', PAST_LOT_EVENT]
  const labels = { EXT: 'EXT', DM: 'DM', HW: 'HW', NONE: 'Own event', [PAST_LOT_EVENT]: 'Past Lot' }
  const counts = new Map(order.map((key) => [key, 0]))
  const settled = [EVENT_STATUS.AVAILABLE, EVENT_STATUS.OWN, EVENT_STATUS.SAVED, EVENT_STATUS.PAST_LOT]
  let needOwn = 0
  for (const evaluation of [...evaluations, ...placeEvaluations]) {
    counts.set(evaluation.event, (counts.get(evaluation.event) ?? 0) + 1)
    if (!settled.includes(evaluation.status) && !evaluation.kept) needOwn += 1
  }
  return {
    parts: order.filter((key) => counts.get(key) > 0).map((key) => ({ key, label: labels[key], count: counts.get(key) })),
    needOwn,
    total: evaluations.length + placeEvaluations.length,
    otherLines: placeEvaluations.length,
  }
}

/**
 * The four steps of the form for the checklist: where each one is on the page (`id`), whether it is complete
 * and, when the person tried to save, which ones need attention.
 */
export function formSteps({ requestDone, whereDone, eventDone, chargedDone, attempted, oneStep = false }) {
  const steps = [
    { id: 'co-step-request', label: 'Request', done: requestDone },
    { id: 'co-step-where', label: 'Where the work is', done: whereDone },
    ...(oneStep
      ? [{ id: 'co-step-charged', label: 'Event and charge', done: eventDone && chargedDone }]
      : [
        { id: 'co-step-event', label: 'Calendar event', done: eventDone },
        { id: 'co-step-charged', label: 'What is charged', done: chargedDone },
      ]),
  ]
  return steps.map((step) => ({ ...step, attention: attempted && !step.done }))
}
