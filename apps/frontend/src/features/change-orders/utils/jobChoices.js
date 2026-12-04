/**
 * The Jobs an Extra / CO can be for once its Builder is chosen: every Job of that Builder, in the order
 * the Jobs come. Without a Builder there is nothing to choose from.
 */
export function jobsOfBuilder(jobs, builderId) {
  if (!builderId) return []
  return jobs.filter((job) => String(job.builderId) === String(builderId))
}

/** How a Job reads in the list: its number and its Community, e.g. "#1247 · Rancho Madrina". */
export function jobChoiceLabel(job) {
  return job.community ? `#${job.code} · ${job.community}` : `#${job.code}`
}

/** How a Job reads in the one list of the form: "#1247 · Olson Homes · Rancho Madrina". */
export function jobFullLabel(job) {
  return [`#${job.code}`, job.builder, job.community].filter(Boolean).join(' · ')
}

/**
 * Every Job an Extra / CO can be for, of any Builder, by number: the active ones, plus the one already
 * chosen even if it is no longer active (an Extra / CO being edited keeps its Job).
 */
export function jobsToChoose(jobs, selectedId = '') {
  return jobs
    .filter((job) => job.isActive !== false || String(job.id) === String(selectedId))
    .sort((left, right) => String(left.code).localeCompare(String(right.code), 'en', { numeric: true }))
}
