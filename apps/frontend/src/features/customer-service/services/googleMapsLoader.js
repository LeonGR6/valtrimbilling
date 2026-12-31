// Google Maps JavaScript API for the Calendar's Day view map (11 Dec 2026, plan B1). The key is
// a browser key: it ships to every browser, so in Google Cloud it is limited to this app's
// domains and to the Maps JavaScript API. The Routes API key stays in the Edge Functions.
// The script loads once, the first time a map is shown.
const key = import.meta.env.VITE_GOOGLE_MAPS_BROWSER_KEY?.trim() ?? ''

// Pins need a Map ID; Google's demo one works until the app's own is set.
export const googleMapsMapId = import.meta.env.VITE_GOOGLE_MAPS_MAP_ID?.trim() || 'DEMO_MAP_ID'
export const isGoogleMapsConfigured = Boolean(key)

let loading = null
let authFailed = false
const authListeners = new Set()

// Google calls this when it refuses the key (wrong key, domain not allowed, API not enabled).
function listenForAuthFailure() {
  window.gm_authFailure = () => {
    authFailed = true
    for (const listener of authListeners) listener()
  }
}

// Calls listener when Google refuses the key; returns how to stop listening.
export function onGoogleMapsAuthFailure(listener) {
  if (authFailed) listener()
  authListeners.add(listener)
  return () => authListeners.delete(listener)
}

export function loadGoogleMaps() {
  if (!key) return Promise.reject(new Error('The map has no Google Maps key.'))
  if (window.google?.maps?.importLibrary) return Promise.resolve(window.google.maps)
  loading ??= new Promise((resolve, reject) => {
    const callback = '__valtrimGoogleMapsReady'
    listenForAuthFailure()
    window[callback] = () => {
      delete window[callback]
      resolve(window.google.maps)
    }
    const script = document.createElement('script')
    script.src = `https://maps.googleapis.com/maps/api/js?${new URLSearchParams({
      // The app is in English, whatever the browser's language.
      key, v: 'weekly', loading: 'async', callback, libraries: 'marker', language: 'en', region: 'US',
    })}`
    script.async = true
    script.onerror = () => {
      loading = null
      script.remove()
      reject(new Error('Google Maps could not load.'))
    }
    document.head.append(script)
  })
  return loading
}
