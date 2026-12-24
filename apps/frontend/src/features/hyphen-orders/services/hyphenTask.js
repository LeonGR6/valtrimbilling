// What a Hyphen task ("Finish Carpentry [account _ PO _ cost code]") is on our side.

/** The event a Hyphen task is: EXT, DM, HW, or null when its name does not say it. */
export function eventOfTask(taskName) {
  const task = String(taskName ?? '').split(' [')[0]
  // First: "Finish Carpentry - Set Ext Door Jambs" is the exterior doors, not the finish carpentry.
  if (/\bext(erior)?\b.*\b(doors?|jambs?|trim)\b/iu.test(task)) return 'EXT'
  if (/\b(hardware|hdw|millwork)\b/iu.test(task)) return 'HW'
  if (/\bfinish\s+carpentry\b/iu.test(task)) return 'DM'
  return null
}
