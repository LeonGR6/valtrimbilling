// A save the server refused because what it saves changed after the window opened (another
// coordinator, the customer's page or an automatic email): its RPCs raise 40001 and its Edge
// Functions answer "… changed after you opened it." (finding H-08, 14 Dec 2026).
const conflictPattern = /changed after you opened it\./i

export function isVersionConflict(error) {
  return error?.cause?.code === '40001' || conflictPattern.test(String(error?.message ?? ''))
}

// The server asks to reload; the app has just read everything again, so the message says what to
// do now: "This request changed after you opened it. The latest version is loaded now: check it
// and try again." Any other error is returned as it is.
export function reloadedConflictError(error, next = 'The latest version is loaded now: check it and try again.') {
  if (!isVersionConflict(error)) return error
  const first = String(error.message ?? '').match(/^[^.]*changed after you opened it\./i)?.[0]
    ?? 'It changed after you opened it.'
  return new Error(`${first} ${next}`, { cause: error.cause ?? error })
}
