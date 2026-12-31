// Filling the form of a new Job with what its documents say (a price list read made before the Job
// exists, see price-list-read). What is printed in the documents is filled in; what can only be
// inferred from the catalog is suggested and says so; the rest is listed as missing. Pure.

import { rowNeedsReview } from '../../plan-pricing/utils/priceListImport.js'

const GENERIC_WORDS = new Set([
  'the', 'at', 'of', 'and', 'llc', 'inc', 'lp', 'co', 'corp', 'company', 'ltd',
  'home', 'homes', 'residential', 'housing', 'builders', 'builder', 'community', 'project',
])
const MIN_CODE_LENGTH = 6
const MIN_CODE_MATCHES = 3

function wordsOf(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/['’]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

function nameKey(text) {
  const words = wordsOf(text)
  const own = words.filter((word) => !GENERIC_WORDS.has(word))
  return own.length > 0 ? own : words
}

/** Whether one name is the other, or the other with more words: "Linden" and "Sample Landing - Linden". */
export function namesMatch(left, right) {
  const a = nameKey(left)
  const b = nameKey(right)
  if (a.length === 0 || b.length === 0) return false
  const [short, long] = a.length <= b.length ? [a, new Set(b)] : [b, new Set(a)]
  return short.every((word) => long.has(word))
}

function factsOf(item, key) {
  return (item?.jobFacts ?? []).filter((fact) => fact.key === key)
}

// A value the files do not print is not used to fill anything.
function printedFact(item, key) {
  return factsOf(item, key).find((fact) => fact.printed !== false) ?? null
}

/**
 * The Builder whose Jobs already use the OPT #s of the documents, when it is clearly one: at least
 * three long codes in common, and twice as many as any other Builder.
 */
export function builderByOptionCodes(rows, jobs) {
  const codes = new Set((rows ?? [])
    .filter((row) => row.kind === 'option')
    .map((row) => String(row.option ?? '').trim().toUpperCase())
    .filter((code) => code.length >= MIN_CODE_LENGTH))
  if (codes.size === 0) return null

  const byBuilder = new Map()
  for (const job of jobs ?? []) {
    for (const plan of job.sequenceSheet?.plans ?? []) {
      for (const option of plan.options ?? []) {
        const code = String(option.code ?? '').trim().toUpperCase()
        if (!codes.has(code)) continue
        const entry = byBuilder.get(job.builderId) ?? { builderId: job.builderId, codes: new Set(), jobCodes: new Set() }
        entry.codes.add(code)
        entry.jobCodes.add(job.code)
        byBuilder.set(job.builderId, entry)
      }
    }
  }
  const ranked = [...byBuilder.values()].sort((a, b) => b.codes.size - a.codes.size)
  const [best, second] = ranked
  if (!best || best.codes.size < MIN_CODE_MATCHES || best.codes.size < 2 * (second?.codes.size ?? 0)) return null
  return {
    builderId: best.builderId,
    matched: best.codes.size,
    total: codes.size,
    jobCodes: [...best.jobCodes].sort(),
  }
}

/** Active Jobs whose community looks like the one in the documents (of that Builder, when known). */
export function similarJobs(community, jobs, builderId = null) {
  if (!String(community ?? '').trim()) return []
  return (jobs ?? []).filter((job) => job.isActive
    && (builderId == null || String(job.builderId) === String(builderId))
    && namesMatch(community, job.community))
}

const plural = (count, one) => `${count} ${one}${count === 1 ? '' : 's'}`

/**
 * The draft of a new Job: `values` for the form, `notes` (where each filled field comes from:
 * { source: 'documents' | 'suggested' | 'page', text }), `missing` hints by field, `details` the
 * form has no field for, and `summary` of the price list.
 */
export function jobDraftFromDocuments(item, { builders = [], contacts = [], jobs = [], pageBuilder = null } = {}) {
  const values = { code: '', builder: '', community: '', superintendentId: null }
  const notes = {}
  const hints = {}

  // Builder: printed in the documents, then the page it was opened from, then its OPT #s.
  const activeBuilders = builders.filter((builder) => builder.isActive)
  const printedBuilder = printedFact(item, 'builder')
  const namedBuilders = printedBuilder
    ? activeBuilders.filter((builder) => namesMatch(printedBuilder.value, builder.name))
    : []
  const inferred = builderByOptionCodes(item?.rows, jobs)
  const inferredBuilder = inferred
    ? activeBuilders.find((builder) => String(builder.id) === String(inferred.builderId)) ?? null
    : null
  const inferredText = inferred
    ? `${inferred.matched} of the ${inferred.total} OPT #s are already in its ${inferred.jobCodes.length === 1 ? 'Job' : 'Jobs'} ${inferred.jobCodes.join(', ')}`
    : ''
  let builder = null
  if (namedBuilders.length === 1) {
    builder = namedBuilders[0]
    notes.builder = { source: 'documents', text: printedBuilder.source }
  } else if (pageBuilder) {
    builder = pageBuilder
    notes.builder = { source: 'page', text: 'The Builder of this page. The documents do not name one in the catalog.' }
  } else if (inferredBuilder) {
    builder = inferredBuilder
    notes.builder = { source: 'suggested', text: `The documents do not name the Builder. Suggested because ${inferredText}.` }
  }
  if (builder) values.builder = builder.name
  if (printedBuilder && namedBuilders.length !== 1) {
    hints.builder = `The documents say “${printedBuilder.value}”, which does not match one Builder of the catalog.`
  }
  const otherBuilder = [namedBuilders.length === 1 ? null : inferredBuilder, pageBuilder]
    .find((candidate) => candidate && builder && String(candidate.id) !== String(builder.id)) ?? null
  const builderWarning = otherBuilder
    ? otherBuilder === pageBuilder
      ? `The documents name ${builder.name}, not ${pageBuilder.name}.`
      : `These documents look like ${otherBuilder.name}: ${inferredText}.`
    : null

  const community = printedFact(item, 'community')
  if (community) {
    values.community = community.value.slice(0, 100)
    notes.community = { source: 'documents', text: community.source }
  }
  const otherNames = factsOf(item, 'community').filter((fact) => fact !== community && fact.printed !== false)
  if (otherNames.length > 0) {
    hints.community = `The files do not agree: also ${otherNames.map((fact) => `“${fact.value}”`).join(', ')}.`
  }

  const superintendent = printedFact(item, 'superintendent')
  if (superintendent) {
    const email = printedFact(item, 'superintendent_email')?.value.toLowerCase()
    const matches = contacts.filter((contact) => contact.isActive
      && contact.type === 'JOBSITE_SUPERINTENDENT'
      && (!builder || String(contact.builderId) === String(builder.id))
      && (namesMatch(superintendent.value, contact.name) || (email && contact.email?.toLowerCase() === email)))
    if (matches.length === 1 && builder) {
      values.superintendentId = matches[0].id
      notes.superintendentId = { source: 'documents', text: superintendent.source }
    } else {
      const reach = [printedFact(item, 'superintendent_phone')?.value, printedFact(item, 'superintendent_email')?.value]
        .filter(Boolean).join(' · ')
      hints.superintendentId = `The documents name ${superintendent.value}${reach ? ` (${reach})` : ''}, who is not in this Builder’s contacts: add them here.`
    }
  }

  const detail = (key, label) => factsOf(item, key).map((fact) => ({
    key: `${key}:${fact.value}`, label, value: fact.value, source: fact.source, printed: fact.printed,
  }))
  const details = [
    ...detail('project_number', 'Builder’s project #'),
    ...detail('contract_number', 'Contract #'),
    ...detail('effective_date', 'Effective'),
    ...detail('expiry_date', 'Expires'),
    ...detail('address', 'Jobsite address'),
  ]

  const rows = item?.rows ?? []
  const planCount = rows.filter((row) => row.kind === 'plan').length
  const utilityCount = rows.filter((row) => row.kind === 'utility').length
  const optionCount = rows.filter((row) => row.kind === 'option').length
  const flagged = rows.filter(rowNeedsReview).length
  return {
    values,
    notes,
    hints,
    details,
    builderWarning,
    summary: {
      planCodes: rows.filter((row) => row.kind !== 'option').map((row) => row.plan),
      text: [
        plural(planCount, 'Plan'),
        utilityCount > 0 && plural(utilityCount, 'Utility building'),
        plural(optionCount, 'Option price'),
      ].filter(Boolean).join(', '),
      flagged,
      questions: item?.questions?.length ?? 0,
    },
  }
}

const REQUIRED_FIELDS = [
  ['code', 'Job#', 'Valtrim’s own number: builders’ documents do not have it.'],
  ['builder', 'Builder / Client', 'The documents do not name it.'],
  ['community', 'Community', 'The documents do not name it.'],
  ['supervisorId', 'Supervisor', 'Valtrim assigns it.'],
  ['superintendentId', 'Jobsite Superintendent', 'The documents do not name one.'],
]

/** What the form still needs, with why; it shrinks as the person fills it. */
export function missingJobFields(values, hints = {}) {
  return REQUIRED_FIELDS
    .filter(([field]) => {
      const value = values?.[field]
      return value === null || value === undefined || String(value).trim() === ''
    })
    .map(([field, label, why]) => ({ field, label, why: hints[field] ?? why }))
}

/** The billing terms the documents state, and the names of the ones they do not mention. */
export function statedBillingTerms(entries) {
  const stated = entries.filter((term) => term.value && !/^not (in the documents|read by code)\.?$/i.test(term.value))
  return { stated, unstated: entries.filter((term) => !stated.includes(term)).map((term) => term.label) }
}

function percentagesIn(text) {
  return [...String(text ?? '').matchAll(/(\d{1,3}(?:\.\d+)?)\s*%/g)].map((match) => Number(match[1]))
}

/** The Draw percentages the documents state, when they add up to 100%; otherwise none. */
function documentDraws(terms) {
  const draws = percentagesIn(terms?.draws)
  return Math.abs(draws.reduce((sum, value) => sum + value, 0) - 100) < 0.01 ? draws : []
}

/**
 * What the documents state that the setup does not have, for the setup editor: `values` to fill in
 * (only figures the documents print) and `lines` that say them. Null when there is nothing to add.
 * `setup` is null for a Builder that has none yet.
 */
export function setupSuggestion(item, setup) {
  if (!item) return null
  const terms = item.billingTerms ?? {}
  const values = {}
  const lines = []

  const draws = documentDraws(terms)
  const current = (setup?.draws ?? []).map((draw) => Number(draw.percentage) || 0)
  if (draws.length > 0 && draws.join('/') !== current.join('/')) {
    values.drawPercentages = draws
    lines.push(`Draws: ${draws.join('% / ')}%`)
  }

  const retention = percentagesIn(terms.retention)
  const currentRetention = setup?.retentionEnabled ? Number(setup.retentionPercentage) || 0 : 0
  if (retention.length === 1 && retention[0] > 0 && retention[0] !== currentRetention) {
    values.retentionPercentage = retention[0]
    lines.push(`Retention: ${retention[0]}%`)
  }

  const pricedApart = (item.rows ?? []).some((row) => row.kind === 'plan' && row.hardware_price != null)
  if (pricedApart && !setup?.separateHardwarePrice) {
    values.separateHardwarePrice = true
    lines.push('Hardware: priced apart from the Plan')
  }
  return lines.length > 0 ? { lines, values } : null
}

/**
 * Where the documents and the Builder's billing setup do not agree. Only figures the documents
 * state are compared; a term they do not mention is not a difference.
 */
export function setupDifferences(item, setup) {
  if (!item || !setup) return []
  const differences = []
  const terms = item.billingTerms ?? {}

  const draws = documentDraws(terms)
  const setupDraws = (setup.draws ?? []).map((draw) => Number(draw.percentage) || 0)
  if (draws.length > 0 && draws.join('/') !== setupDraws.join('/')) {
    differences.push(`Draws: the documents say ${draws.join('% / ')}%; the setup bills ${setupDraws.join('% / ')}%.`)
  }

  const retention = percentagesIn(terms.retention)
  if (retention.length === 1) {
    const current = setup.retentionEnabled ? Number(setup.retentionPercentage) || 0 : 0
    if (retention[0] !== current) {
      differences.push(`Retention: the documents say ${retention[0]}%; the setup has ${current > 0 ? `${current}%` : 'none'}.`)
    }
  }

  const planRows = (item.rows ?? []).filter((row) => row.kind === 'plan')
  const withHardware = planRows.filter((row) => row.hardware_price != null).length
  if (withHardware > 0 && !setup.separateHardwarePrice) {
    differences.push('Hardware: the documents price it apart from the Plan; the setup includes it in the Plan price.')
  } else if (planRows.length > 0 && withHardware === 0 && setup.separateHardwarePrice) {
    differences.push('Hardware: the setup bills it as a separate price; the documents have no hardware price for the Plans.')
  }
  return differences
}
