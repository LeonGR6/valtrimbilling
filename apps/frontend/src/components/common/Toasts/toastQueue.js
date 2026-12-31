// Which notices are on screen. Pure (tests/toast-queue.test.mjs).

/** How long one stays, counted from the moment it is on screen. */
export const TOAST_MS = 7000
/** One with a button needs time to read it and to press it. */
export const TOAST_WITH_BUTTON_MS = 12000
/** How many fit at once. The others wait for their turn: none is dropped. */
export const TOASTS_AT_ONCE = 5

/**
 * A notice from what a page says: a text, or { message, severity, persist, action: { label, onClick } }. Null when there
 * is nothing to say.
 */
export function toToast(value, severity = 'success') {
  const { message, ...more } = value !== null && typeof value === 'object' ? value : { message: value }
  return message ? { severity, ...more, text: String(message) } : null
}

/** What asks for something stays until a person closes it, so it never takes the place of the others. */
export const staysOpen = (toast) => toast.persist ?? (toast.severity === 'error' || toast.severity === 'warning')

export const durationOf = (toast) => (toast.action ? TOAST_WITH_BUTTON_MS : TOAST_MS)

/** One that stays and comes again takes the place of the first: trying three times does not leave three. */
export function addToast(toasts, toast) {
  const kept = staysOpen(toast) ? toasts.filter((other) => !(staysOpen(other) && other.text === toast.text)) : toasts
  return [...kept, toast]
}

/** { shown, waiting }: the first ones to come are the first ones seen. */
export function splitToasts(toasts, limit = TOASTS_AT_ONCE) {
  const shown = []
  let waiting = 0
  let timed = 0
  for (const toast of toasts) {
    if (staysOpen(toast)) shown.push(toast)
    else if (timed < limit) {
      shown.push(toast)
      timed += 1
    } else waiting += 1
  }
  return { shown, waiting }
}
