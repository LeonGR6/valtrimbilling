// The rules of the price list import screen: which files can be read, how a read is shown, which
// rows can be applied. The reading and the checks run in the price-list-read Edge Function; the
// comparison with the catalog and the save, in valtrim.apply_price_list_import.

export const PRICE_LIST_MAX_FILES = 20
export const PRICE_LIST_MAX_FILE_BYTES = 25 * 1024 * 1024

const CONTENT_TYPES = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
  csv: 'text/csv',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
}

/** The file picker's accept list. */
export const PRICE_LIST_ACCEPT = Object.keys(CONTENT_TYPES).map((extension) => `.${extension}`).join(',')

function extensionOf(name) {
  const match = /\.([a-z0-9]+)$/i.exec(String(name ?? ''))
  return match ? match[1].toLowerCase() : ''
}

export function priceListContentType(name) {
  return CONTENT_TYPES[extensionOf(name)] ?? null
}

/** Why a file cannot be read, or null. */
export function priceListFileProblem(file) {
  const extension = extensionOf(file?.name)
  if (extension === 'xls') return 'This is an old .xls file: open it in Excel and save it as .xlsx.'
  if (!CONTENT_TYPES[extension]) return 'Use PDF, Excel (.xlsx), CSV or image files.'
  if (!file.size) return 'The file is empty.'
  if (file.size > PRICE_LIST_MAX_FILE_BYTES) return 'The file is over 25 MB.'
  return null
}

/** A Storage key for a file: its name with only safe characters, numbered so two never collide. */
export function priceListStorageName(name, index) {
  const extension = extensionOf(name)
  const base = String(name ?? 'file').replace(/\.[a-z0-9]+$/i, '')
  const safe = base.normalize('NFKD').replace(/[^A-Za-z0-9._ -]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || 'file'
  return `${String(index + 1).padStart(2, '0')}-${safe}${extension ? `.${extension}` : ''}`
}

const METHOD_LABELS = {
  code: 'Read by code',
  ai: 'Read with AI',
  code_and_ai: 'Code + AI',
  pasted: 'Pasted JSON',
}

const STATUS_LABELS = {
  reading: 'Reading',
  needs_review: 'To review',
  failed: 'Failed',
  applied: 'Applied',
  discarded: 'Set aside',
}

export function methodLabel(method) {
  return METHOD_LABELS[method] ?? 'Not read'
}

export function statusLabel(status) {
  return STATUS_LABELS[status] ?? status
}

/** A row of valtrim.price_list_imports, as the screen uses it. */
export function toPriceListImport(row) {
  const result = row?.result ?? null
  return {
    id: row.id,
    jobId: row.job_id,
    status: row.status,
    method: row.method ?? null,
    model: row.model ?? null,
    error: row.error ?? null,
    files: Array.isArray(row.files) ? row.files : [],
    checks: Array.isArray(row.checks) ? row.checks : [],
    rows: Array.isArray(result?.rows) ? result.rows : [],
    jobFacts: Array.isArray(result?.job_facts) ? result.job_facts : [],
    removed: Array.isArray(result?.removed) ? result.removed : [],
    readFiles: Array.isArray(result?.files) ? result.files : [],
    billingTerms: result?.billing_terms ?? {},
    findings: Array.isArray(result?.findings) ? result.findings : [],
    questions: Array.isArray(result?.questions) ? result.questions : [],
    createdAt: row.created_at,
    appliedAt: row.applied_at ?? null,
    appliedSummary: row.applied_summary ?? null,
  }
}

/** A row the code checks marked as an error cannot be applied as it is. */
export function rowIsBlocked(row) {
  return (row?.flags ?? []).some((flag) => flag.level === 'error')
}

/**
 * A row a person has to look at: an error or a warning of the code checks, or a doubt the reader
 * wrote on it ("Proposal was $X"). Informative notes do not count.
 */
export function rowNeedsReview(row) {
  return (row?.flags ?? []).some((flag) => flag.level !== 'info') || String(row?.check ?? '').trim() !== ''
}

/** The rows left out until the person decides otherwise: the ones with errors. */
export function defaultExcluded(rows) {
  return rows.flatMap((row, index) => (rowIsBlocked(row) ? [index] : []))
}

/**
 * The read's rows next to what the catalog has (the dry run of apply_price_list_import): one entry
 * per row with its action (new, price_change, same), current prices and notes.
 */
export function reviewRows(rows, preview) {
  const compared = new Map((preview?.rows ?? []).map((entry) => [Number(entry.index), entry]))
  return rows.map((row, index) => {
    const entry = compared.get(index) ?? null
    return {
      index,
      kind: row.kind,
      plan: row.plan ?? '',
      option: row.option ?? '',
      description: row.description ?? '',
      planName: row.plan_name ?? '',
      price: row.price ?? null,
      hardwarePrice: row.hardware_price ?? null,
      check: row.check ?? '',
      source: row.source ?? '',
      flags: Array.isArray(row.flags) ? row.flags : [],
      blocked: rowIsBlocked(row),
      action: entry?.action ?? null,
      currentPrice: entry?.current_price ?? null,
      currentHardwarePrice: entry?.current_hardware_price ?? null,
      currentNotApplicable: Boolean(entry?.current_not_applicable),
      rename: Boolean(entry?.rename),
      note: entry?.note ?? null,
    }
  })
}

/**
 * What the Job has and the documents do not mention. The comparison counts a Plan as mentioned only
 * by its Plan line; in a list that only brings Options, its Options mention it too.
 */
export function notInDocuments(rows, preview) {
  const lines = new Set(rows.filter((row) => row.kind !== 'option').map((row) => row.plan.toUpperCase()))
  const withOptions = new Set(rows.filter((row) => row.kind === 'option').map((row) => row.plan.toUpperCase()))
  return {
    missing: (preview?.not_in_documents ?? []).filter((entry) =>
      entry.kind !== 'plan' || !withOptions.has(String(entry.plan ?? '').toUpperCase())),
    onlyOptions: [...withOptions].some((plan) => !lines.has(plan)),
  }
}

/** The worst level among a row's flags: error, warning, info or null. */
export function worstFlag(flags) {
  if (flags.some((flag) => flag.level === 'error')) return 'error'
  if (flags.some((flag) => flag.level === 'warning')) return 'warning'
  if (flags.some((flag) => flag.level === 'info')) return 'info'
  return null
}

function plural(count, one, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`
}

/** "2 new Plans, 14 new Options, 3 price changes" from the dry run's counts. */
export function describeImportCounts(counts) {
  if (!counts) return ''
  const parts = []
  if (counts.plans_new) parts.push(plural(counts.plans_new, 'new Plan'))
  if (counts.options_new) parts.push(plural(counts.options_new, 'new Option'))
  const changed = Number(counts.plans_changed ?? 0) + Number(counts.options_changed ?? 0)
  if (changed) parts.push(plural(changed, 'price change'))
  if (counts.plans_renamed) parts.push(plural(counts.plans_renamed, 'Plan name filled in', 'Plan names filled in'))
  const same = Number(counts.plans_same ?? 0) + Number(counts.options_same ?? 0)
  if (same) parts.push(`${same} unchanged`)
  return parts.length > 0 ? parts.join(', ') : 'Nothing changes'
}

/** Whether applying would change anything. */
export function importChangesSomething(counts) {
  if (!counts) return false
  return ['plans_new', 'plans_changed', 'plans_renamed', 'options_new', 'options_changed']
    .some((key) => Number(counts[key] ?? 0) > 0)
}

/** Plan renames as the settings form edits them: blank rows dropped, codes trimmed. */
export function cleanPlanRenames(renames) {
  return (renames ?? [])
    .map((rename) => ({ from: String(rename.from ?? '').trim(), to: String(rename.to ?? '').trim() }))
    .filter((rename) => rename.from || rename.to)
}

/** Why the settings cannot be saved, or null. */
export function planRenamesProblem(renames) {
  const clean = cleanPlanRenames(renames)
  if (clean.some((rename) => !rename.from || !rename.to)) return 'Each rename needs the Plan and its new code.'
  if (clean.some((rename) => rename.from.length > 40 || rename.to.length > 40)) return 'Plan codes have 40 characters or fewer.'
  const seen = new Set()
  for (const rename of clean) {
    const key = rename.from.toUpperCase()
    if (seen.has(key)) return `Plan ${rename.from} is renamed twice.`
    seen.add(key)
  }
  return null
}

const BILLING_TERM_LABELS = [
  ['retention', 'Retention'],
  ['wrap', 'Wrap / OCIP'],
  ['draws', 'Draws'],
  ['cutoff', 'Invoice cut-off'],
  ['payment_terms', 'Payment terms'],
  ['documents', 'Required documents'],
]

export function billingTermEntries(terms) {
  return BILLING_TERM_LABELS.map(([key, label]) => ({ key, label, value: String(terms?.[key] ?? '').trim() }))
}
