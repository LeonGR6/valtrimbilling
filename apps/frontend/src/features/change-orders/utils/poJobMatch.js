// Working out the Job of a builder's Purchase Order from what was read in it. A PO rarely prints the Job
// number ValTrim uses; it prints the builder's own name for the project, which sometimes is the community
// ("Rialto - Althea JV", "Pickwick Lane") and sometimes is not ("Glendora 3 - FILM" is Heritage Walk). So
// several signs are weighed: the community printed on the PO, a PO of the same project already filed under
// a Job, the community in the file name, the builder, and the Lots. Only a clear winner is taken without
// asking; anything less is offered as a suggestion for the person to confirm.

// Words that say nothing about which builder it is.
const GENERIC_WORDS = new Set([
  'A', 'AND', 'AT', 'BUILDERS', 'CAL', 'CALIFORNIA', 'CO', 'COMPANY', 'CONSTRUCTION', 'CORP', 'DIVISION',
  'EMPIRE', 'GROUP', 'HOME', 'HOMES', 'HOUSING', 'IE', 'INC', 'INLAND', 'L', 'LIABILITY', 'LIMITED', 'LLC',
  'LOS', 'ANGELES', 'LP', 'OF', 'P', 'PD', 'RESIDENTIAL', 'SO', 'SOCAL', 'THE', 'URBAN', 'VENTURA',
])

/** Upper-case words of letters and digits: "Smith's Landing" -> SMITHS LANDING, "DeAnza" -> DEANZA. */
export function wordsOf(text) {
  return String(text ?? '')
    .toUpperCase()
    .replace(/['’]/gu, '')
    .replace(/[^A-Z0-9]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
}

const compact = (text) => wordsOf(text).join('')

/**
 * Whether `name` is in `text` as whole words. Words may be split differently on each side: "De Anza" is
 * found in "Riverside - DeAnza", and "DeAnza" in "DE ANZA B1".
 */
export function namesIt(text, name) {
  const textWords = Array.isArray(text) ? text : wordsOf(text)
  const target = compact(name)
  if (!target) return false
  for (let start = 0; start < textWords.length; start += 1) {
    let joined = ''
    for (let end = start; end < textWords.length && joined.length < target.length; end += 1) {
      joined += textWords[end]
      if (joined === target) return true
    }
  }
  return false
}

const distinctive = (text) => wordsOf(text).filter((word) => !GENERIC_WORDS.has(word) && !/^\d+$/u.test(word))

/** Whether two builder names share a word that tells builders apart ("KB Home" and "KB HOMES INLAND EMPIRE"). */
export function sameBuilder(left, right) {
  const words = new Set(distinctive(left))
  return distinctive(right).some((word) => words.has(word))
}

const lotKey = (value) => String(value ?? '').toUpperCase().replace(/[^A-Z0-9.]/gu, '').replace(/^0+(?=\d)/u, '')

function jobLotKeys(job) {
  const keys = new Set()
  for (const phase of job?.sequenceSheet?.phases ?? []) {
    for (const lot of phase.lots ?? []) {
      if (!lot.isUtilityBuilding) keys.add(lotKey(lot.lotNumber))
    }
  }
  return keys
}

// How much each sign weighs. A sign alone is enough to take the Job only from 4 up.
const POINTS = { printed: 4, learned: 4, fileName: 3, description: 2, partial: 1, builder: 1, lots: 1 }
const TAKE_FROM = 4
const LEAD = 2

const reasonOf = (signs, job, projectText) => {
  if (signs.printed) return `"${job.community}" is printed on the PO`
  if (signs.learned) return `the last PO of "${projectText}" was filed under this Job`
  if (signs.fileName) return `the file name says ${job.community}`
  if (signs.description) return `the PO mentions ${job.community}`
  if (signs.partial) return `the name is close to ${job.community}`
  if (signs.builder) return 'the builder matches'
  return ''
}

/**
 * The Job a PDF is for. `orders` are the orders read from it (`toPoOrder`), `fileName` its name, `jobs`
 * the Jobs of the app and `history` what the POs already filed under a Job print as their project
 * (`listPoJobHints`). Returns `{ jobId, confidence, reason, suggestions }`:
 *   confidence 'high'    one Job clearly: `jobId` can be taken without asking;
 *              'medium'  a likely Job (`jobId`) the person should confirm;
 *              'none'    no idea: `jobId` is null.
 * `suggestions` are the best candidates, best first, as `{ jobId, reason, points }`.
 */
export function matchPoJob({ orders = [], fileName = '' }, jobs = [], history = []) {
  const active = jobs.filter((job) => job.isActive !== false)
  const projectWords = wordsOf(orders.flatMap((order) => [order.project, order.community]).join(' | '))
  const descriptionWords = wordsOf(
    orders.flatMap((order) => [order.description, ...(order.lines ?? []).map((line) => line.description)]).join(' | '),
  )
  const fileWords = wordsOf(String(fileName).replace(/\.pdf$/iu, ''))
  const builderText = orders.map((order) => order.builder).join(' | ')
  const poLots = new Set(orders.flatMap((order) => (order.lines ?? []).flatMap((line) => line.lots ?? [])).map(lotKey))

  // The projects this PDF prints, and the Jobs the same projects were filed under before.
  const projects = [...new Set(orders.flatMap((order) => [order.project, order.community]).map(compact))]
    .filter((key) => key.length >= 4)
  const learnedJobs = new Set(
    history
      .filter((row) => [row.project, row.community].map(compact).some((key) => projects.includes(key)))
      .map((row) => String(row.jobId)),
  )
  const projectText = orders.map((order) => order.project).find(Boolean) ?? ''

  // The first word of a community of several words, when no other Job starts with it ("Descanso" of Descanso Walk).
  const firstWords = new Map()
  for (const job of active) {
    const [first, ...rest] = wordsOf(job.community).filter((word) => word !== 'THE')
    if (first && rest.length > 0 && first.length >= 5) firstWords.set(first, (firstWords.get(first) ?? 0) + 1)
  }

  const candidates = active.map((job) => {
    const name = wordsOf(job.community)
    const signs = {}
    if (name.length > 0) {
      if (namesIt(projectWords, job.community)) signs.printed = true
      else if (namesIt(descriptionWords, job.community)) signs.description = true
      if (namesIt(fileWords, job.community)) signs.fileName = true
      if (!signs.printed && !signs.fileName) {
        const first = name.find((word) => word !== 'THE')
        if (first && firstWords.get(first) === 1 && (projectWords.includes(first) || fileWords.includes(first))) {
          signs.partial = true
        }
      }
    }
    if (learnedJobs.has(String(job.id))) signs.learned = true
    if (builderText.trim() && sameBuilder(builderText, job.builder)) signs.builder = true
    // The Lots only add to another sign: most Jobs have a Lot 1.
    if (poLots.size > 0 && (signs.printed || signs.learned || signs.fileName || signs.description || signs.partial)) {
      const keys = jobLotKeys(job)
      if ([...poLots].every((lot) => keys.has(lot))) signs.lots = true
    }
    const points = Object.keys(signs).reduce((sum, sign) => sum + POINTS[sign], 0)
    return { job, signs, points }
  })
    // The builder alone says nothing about which of its Jobs it is.
    .filter((candidate) => candidate.points > POINTS.builder)
    .sort((left, right) => right.points - left.points
      || String(left.job.code).localeCompare(String(right.job.code), 'en', { numeric: true }))

  const suggestions = candidates.slice(0, 3).map((candidate) => ({
    jobId: candidate.job.id,
    reason: reasonOf(candidate.signs, candidate.job, projectText),
    points: candidate.points,
  }))
  const [best, second] = candidates
  if (!best) return { jobId: null, confidence: 'none', reason: '', suggestions }

  // A short one-word name ("Sky", "Elm", "Haven") is easy to meet by chance: it needs a second sign.
  const shortName = wordsOf(best.job.community).length === 1 && compact(best.job.community).length <= 5
  const clear = best.points >= TAKE_FROM + (shortName ? 1 : 0)
    && best.points - (second?.points ?? 0) >= LEAD
  return {
    jobId: best.job.id,
    confidence: clear ? 'high' : 'medium',
    reason: suggestions[0].reason,
    suggestions,
  }
}

/**
 * The Jobs to choose from when the Job was not worked out, best first: the suggestions, then the Jobs of
 * a builder that matches the PO, then the rest by number. Each is `{ job, group }` with `group`
 * 'Suggested', 'Same builder' or 'Other Jobs'.
 */
export function jobsToAssign({ orders = [] }, jobs = [], match = { suggestions: [] }) {
  const builderText = orders.map((order) => order.builder).join(' | ')
  const suggested = new Map((match.suggestions ?? []).map((item, index) => [String(item.jobId), index]))
  const byCode = (left, right) => String(left.code).localeCompare(String(right.code), 'en', { numeric: true })
  const rank = (job) => (suggested.has(String(job.id)) ? 0 : builderText.trim() && sameBuilder(builderText, job.builder) ? 1 : 2)
  return jobs
    .filter((job) => job.isActive !== false)
    .map((job) => ({ job, rank: rank(job) }))
    .sort((left, right) => left.rank - right.rank
      || (left.rank === 0 ? suggested.get(String(left.job.id)) - suggested.get(String(right.job.id)) : byCode(left.job, right.job)))
    .map(({ job, rank: place }) => ({ job, group: ['Suggested', 'Same builder', 'Other Jobs'][place] }))
}
