// A page split into its own file fails to load when a new version was published after the
// browser opened the site: the old file names no longer exist (finding H-20a, 14 Dec 2026).
// Chrome, Firefox and Safari word it differently.
const staleBuildPattern = /dynamically imported module|Importing a module script failed/i

export function isStaleBuildError(error) {
  return staleBuildPattern.test(String(error?.message ?? error ?? ''))
}

const reloadKey = 'valtrim:new-version-reload'
const reloadPause = 60_000

// Whether to reload once to get the new version, noting the time when it does. A second
// failure within a minute shows the error page instead of reloading again and again, and so
// does a browser that blocks storage.
export function claimReloadForNewVersion(error, { storage, now = Date.now() } = {}) {
  if (!isStaleBuildError(error)) return false
  try {
    // Reading sessionStorage itself throws in a browser that blocks it.
    const store = storage ?? globalThis.sessionStorage
    if (!store || now - (Number(store.getItem(reloadKey)) || 0) < reloadPause) return false
    store.setItem(reloadKey, String(now))
    return true
  } catch {
    return false
  }
}
