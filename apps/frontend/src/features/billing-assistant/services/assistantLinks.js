// What the assistant's answer may point at. The answer is written by a model that reads data other people wrote
// (Hyphen orders, PO PDFs, notes), so text in that data can tell it to put a link or an image in the answer. An
// image to another site would load on its own and carry whatever the model put in its address out of the app; a
// link would do the same on a click. So images are never shown, and only links inside the app itself are kept.

/**
 * The address to use for a link of the answer, or null when it leaves the app. Kept: a path of the app ("/jobs/12")
 * and a full address on the app's own origin. Everything else (other sites, mailto:, javascript:, "//host") is null.
 */
export function assistantLinkHref(href, appOrigin) {
  const value = typeof href === 'string' ? href.trim() : ''
  if (!value) return null
  if (value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\')) return value

  if (!appOrigin) return null
  let url
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  return url.origin === appOrigin ? `${url.pathname}${url.search}${url.hash}` : null
}
