// Leaving a Customer Service page with something not saved (browser Back, or a link). The router
// allows one blocker, so the proposal being prepared and the request form share it (16 Dec 2026).

export function blocksLeaving({ draftDirty, formUnsaved, currentLocation, nextLocation }) {
  return Boolean(draftDirty || formUnsaved) && (currentLocation.pathname !== nextLocation.pathname
    || currentLocation.search !== nextLocation.search)
}

// Which question shows. The form is over the proposal, so it asks first; if the person discards it
// and there was also a proposal without saving behind it, that one asks next.
export function leaveQuestion({ blocked, formUnsaved, draftNavigationPending }) {
  if (blocked && formUnsaved) return 'FORM'
  return blocked || draftNavigationPending ? 'DRAFT' : null
}
