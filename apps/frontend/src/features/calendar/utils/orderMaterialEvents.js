// The Calendar events that order material are the EXT events with "Order material" checked,
// whatever their color. The Order materials tab lists the EXT events still missing it, in one
// list from the oldest to the most recent.

export function isOrderMaterialEvent(event) {
  const props = event?.extendedProps ?? {}
  return props.activityType === 'EXT' && Boolean(props.orderMaterial)
}

/** An EXT event without Order material checked yet. */
export function isMissingOrderMaterialEvent(event) {
  const props = event?.extendedProps ?? {}
  return props.activityType === 'EXT' && !props.orderMaterial
}

function eventDate(event) {
  return String(event.start ?? '').slice(0, 10)
}

/** The EXT events still missing Order material, the oldest first (then by Job). */
export function missingOrderMaterialEvents(events) {
  return (events ?? [])
    .filter((event) => isMissingOrderMaterialEvent(event) && eventDate(event))
    .sort((a, b) => eventDate(a).localeCompare(eventDate(b))
      || String(a.extendedProps.jobCode ?? '').localeCompare(String(b.extendedProps.jobCode ?? ''), undefined, { numeric: true }))
}

/** Today as "YYYY-MM-DD" in the local time zone. */
export function localTodayIso(now = new Date()) {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}
