// Reads a Job's pricing documents into a price list draft (valtrim.price_list_imports) that a person
// reviews and applies with valtrim.apply_price_list_import. Nothing here changes the catalog.
//
// POST body:
//   { action: "read",  job_id, import_id, files: [{ path, name }] }
//       The browser uploaded the files to price-list-documents/{job_id}/{import_id}/ first.
//       Excel files a code reader recognizes are read exactly, without AI. When every file is one of
//       those, the AI is not called. Otherwise every file goes to the AI (it needs all of them to
//       decide which price wins), and what the code read is compared with the AI's rows.
//       An Options Addendum (PDF) is always read by code and never sent: it is the builder's own
//       list, too long for an answer of the AI.
//   { action: "paste", job_id, import_id, answer, files?: [...] }
//       A price list JSON pasted by the person (the AI run by hand). Uploaded files, if any, are
//       still used to look for each price.
//
// job_id may be null: the documents of a Job that does not exist yet, uploaded to new/{import_id}/.
// The read then also returns what the files say about the Job (result.job_facts) to fill its form,
// and attach_price_list_import ties the read to the Job once a person creates it.
//
// Either way the rows go through the code checks (priceListCheck.ts) and each price is looked for
// in the file its row names (priceListSources.ts) before the draft is saved.
//
// The answer is 202 as soon as the read starts (status reading): the work goes on in the background
// and ends with the import row in needs_review, or failed with its error.
//
// Trust boundary: the caller's JWT and roles (Admin, Project Management) are checked first. Only
// then does the function act as the system: it reads the private files and writes the draft with
// the service role. Nothing from the documents is logged; errors are logged by class and code.

import { handlePreflight, json } from '../_shared/cors.ts'
import { hasAnyRole, ROLE_COLUMNS } from '../_shared/appRoles.ts'
import { saveAiUsage, usageCollector } from '../_shared/aiUsage.ts'
import { type AiFile, PriceListAiError, readPriceListWithAi } from '../_shared/priceListAi.ts'
import { checkPriceList, moneyToCents, parseMoney } from '../_shared/priceListCheck.ts'
import { drawsFromSheets, factsFromAnswer, factsFromSheets, mergeFacts } from '../_shared/priceListJobFacts.ts'
import { type Addendum, ADDENDUM_READER, mergeAddenda, readAddendum } from '../_shared/priceListAddendumReader.ts'
import { type CodeRead, mergeCodeLists, readWithCode } from '../_shared/priceListCodeReader.ts'
import { readCsv, readXlsx, type Workbook, workbookText } from '../_shared/priceListExcel.ts'
import { catalogKey, type JobCatalog } from '../_shared/priceListPlans.ts'
import { groundPrices, pdfPages, type SourceFile } from '../_shared/priceListSources.ts'
import {
  EMPTY_SETTINGS,
  type Finding,
  type PriceList,
  PriceListError,
  type PriceListSettings,
} from '../_shared/priceListTypes.ts'
import { serviceClient, userClient } from '../_shared/supabase.ts'

declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void } | undefined

const ALLOWED_ROLES = ['ADMIN', 'PROJECT_MANAGEMENT']
const BUCKET = 'price-list-documents'
const MAX_FILES = 20
const MAX_FILE_BYTES = 25 * 1024 * 1024
const MAX_TOTAL_BYTES = 60 * 1024 * 1024
const MAX_PASTE_CHARS = 3_000_000
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

type AdminClient = ReturnType<typeof serviceClient>

interface RequestFile {
  path: string
  name: string
}

interface LoadedFile {
  name: string
  path: string
  kind: 'excel' | 'pdf' | 'image'
  mimeType: string
  bytes: Uint8Array
  workbook?: Workbook
  pages?: string[]
  reader?: string
  codeRead?: CodeRead
  addendum?: Addendum
}

async function authorizeUser(req: Request) {
  const caller = userClient(req)
  const {
    data: { user },
    error: authError,
  } = await caller.auth.getUser()
  if (authError || !user) return { kind: 'unauthenticated' as const }

  const { data: profile, error: profileError } = await caller
    .from('app_users')
    .select(`${ROLE_COLUMNS}, is_active`)
    .eq('id', user.id)
    .maybeSingle()
  if (profileError) throw profileError
  if (!profile?.is_active || !hasAnyRole(profile, ALLOWED_ROLES)) return { kind: 'forbidden' as const }
  return { kind: 'allowed' as const, userId: user.id, caller }
}

function logFailure(error: unknown) {
  const code = (error as { code?: unknown })?.code
  console.error('price-list-read failed:', `${(error as Error)?.name ?? 'Error'}${typeof code === 'string' ? ` ${code}` : ''}`)
}

function cleanFiles(value: unknown, jobId: number | null, importId: string): RequestFile[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > MAX_FILES) {
    throw new PriceListError(`Upload at most ${MAX_FILES} files at a time.`)
  }
  const prefix = `${jobId ?? 'new'}/${importId}/`
  return value.map((item) => {
    const file = (item ?? {}) as Record<string, unknown>
    const path = typeof file.path === 'string' ? file.path : ''
    const name = typeof file.name === 'string' ? file.name.trim().slice(0, 255) : ''
    if (!path.startsWith(prefix) || path.includes('..') || path.length > 600 || !name) {
      throw new PriceListError('A file is not in this read\'s folder.')
    }
    return { path, name }
  })
}

const EXTENSION_TYPES: Record<string, string> = {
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

async function loadFile(db: AdminClient, file: RequestFile): Promise<LoadedFile> {
  const extension = file.name.toLowerCase().split('.').pop() ?? ''
  if (extension === 'xls') {
    throw new PriceListError(`${file.name} is an old .xls file: open it in Excel and save it as .xlsx.`)
  }
  const mimeType = EXTENSION_TYPES[extension]
  if (!mimeType) throw new PriceListError(`${file.name} is not a PDF, Excel (.xlsx), CSV or image file.`)

  const { data, error } = await db.storage.from(BUCKET).download(file.path)
  if (error || !data) throw new PriceListError(`${file.name} could not be read from private Storage.`)
  const bytes = new Uint8Array(await data.arrayBuffer())
  if (bytes.length === 0 || bytes.length > MAX_FILE_BYTES) {
    throw new PriceListError(`${file.name} is empty or over 25 MB.`)
  }

  const base = { name: file.name, path: file.path, mimeType, bytes }
  if (extension === 'pdf') {
    if (new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-') throw new PriceListError(`${file.name} is not a valid PDF.`)
    const pages = await pdfPages(bytes)
    const addendum = readAddendum(pages, file.name)
    return {
      ...base,
      kind: 'pdf',
      pages: pages.map((page) => page.text),
      ...(addendum ? { addendum, reader: ADDENDUM_READER } : {}),
    }
  }
  if (extension === 'csv') {
    return { ...base, kind: 'excel', workbook: readCsv(new TextDecoder().decode(bytes), file.name) }
  }
  if (extension === 'xlsx' || extension === 'xlsm') {
    return { ...base, kind: 'excel', workbook: await readXlsx(bytes) }
  }
  return { ...base, kind: 'image' }
}

async function loadJob(db: AdminClient, jobId: number) {
  const { data, error } = await db
    .from('jobs')
    .select('id, code, community, is_active, billing_setup_version_id, builders(name)')
    .eq('id', jobId)
    .maybeSingle()
  if (error) throw error
  return data
}

async function loadSettings(db: AdminClient, jobId: number): Promise<PriceListSettings> {
  const { data, error } = await db
    .from('price_list_settings')
    .select('plan_renames, keep_zero_options, notes')
    .eq('job_id', jobId)
    .maybeSingle()
  if (error) throw error
  if (!data) return EMPTY_SETTINGS
  return {
    plan_renames: Array.isArray(data.plan_renames) ? data.plan_renames : [],
    keep_zero_options: Boolean(data.keep_zero_options),
    notes: data.notes ?? null,
  }
}

const CATALOG_PAGE = 1000

/** The Job's active Plans and the price each of their Options has now. */
async function loadCatalog(db: AdminClient, jobId: number): Promise<JobCatalog> {
  const { data: plans, error: plansError } = await db
    .from('plans')
    .select('id, code')
    .eq('job_id', jobId)
    .eq('is_active', true)
    .order('display_order')
    .order('id')
  if (plansError) throw plansError
  const codes = new Map((plans ?? []).map((plan) => [Number(plan.id), String(plan.code)]))
  const options: JobCatalog['options'] = new Map()
  if (codes.size === 0) return { plans: [], options }
  for (let from = 0; ; from += CATALOG_PAGE) {
    const { data, error } = await db
      .from('plan_options')
      .select('id, plan_id, code, option_prices(price, is_not_applicable, effective_from)')
      .in('plan_id', [...codes.keys()])
      .eq('is_active', true)
      .is('option_prices.effective_to', null)
      .order('id')
      .range(from, from + CATALOG_PAGE - 1)
    if (error) throw error
    for (const option of data ?? []) {
      const [price] = [...(option.option_prices ?? [])].sort((a, b) => String(b.effective_from).localeCompare(String(a.effective_from)))
      const cents = price && !price.is_not_applicable && price.price !== null ? Math.round(Number(price.price) * 100) : null
      const key = catalogKey(codes.get(Number(option.plan_id)) ?? '', String(option.code ?? ''))
      // An OPT # can be under a Plan twice, with two descriptions: one that charges is enough.
      if (!options.get(key)) options.set(key, cents)
    }
    if ((data ?? []).length < CATALOG_PAGE) break
  }
  return { plans: [...codes.values()], options }
}

/** Whether the Job's Billing Setup bills hardware apart; null when it has none or it cannot be read. */
async function loadSeparateHardware(db: AdminClient, setupId: number | null): Promise<boolean | null> {
  if (!setupId) return null
  const { data, error } = await db
    .from('billing_setup_versions')
    .select('separate_hardware_price')
    .eq('id', setupId)
    .maybeSingle()
  if (error || !data) return null
  return Boolean(data.separate_hardware_price)
}

/** The rows the code read, against the AI's: a different price is an error on the AI's row. */
function compareWithCode(list: PriceList, code: PriceList): Finding[] {
  const findings: Finding[] = []
  const key = (plan: string, option: string) => `${plan.toUpperCase()}\u0000${option.toUpperCase()}`
  const aiRows = new Map(list.rows.map((row) => [key(row.plan, row.option), row]))
  for (const codeRow of code.rows) {
    const codePrice = parseMoney(codeRow.price).text
    const aiRow = aiRows.get(key(codeRow.plan, codeRow.option))
    const label = codeRow.option ? `Plan ${codeRow.plan}, OPT ${codeRow.option}` : `Plan ${codeRow.plan}`
    if (!aiRow) {
      findings.push({ level: 'warning', where: label, message: `${codeRow.source} has it (${codePrice ?? 'no price'}) but the AI's list does not` })
      continue
    }
    if (moneyToCents(codePrice) !== moneyToCents(aiRow.price)) {
      aiRow.flags.push({
        level: 'warning',
        message: `The code read ${codePrice ?? 'no price'} in ${codeRow.source}; the AI says ${aiRow.price ?? 'nothing'}`,
      })
      findings.push({ level: 'warning', where: label, message: `${codeRow.source} says ${codePrice}; the AI says ${aiRow.price ?? 'nothing'}` })
    }
  }
  return findings
}

async function failImport(db: AdminClient, importId: string, message: string) {
  await db
    .from('price_list_imports')
    .update({ status: 'failed', error: message.slice(0, 1000), updated_at: new Date().toISOString() })
    .eq('id', importId)
    .eq('status', 'reading')
}

interface ReadWork {
  db: AdminClient
  caller: ReturnType<typeof userClient>
  importId: string
  jobId: number | null
  job: Awaited<ReturnType<typeof loadJob>>
  action: 'read' | 'paste'
  files: RequestFile[]
  pasted: unknown
}

/** Reads, checks and saves the draft. The caller records a failure in the import row. */
async function readDocuments({ db, caller, importId, jobId, job, action, files, pasted }: ReadWork) {
  const settings = jobId === null ? EMPTY_SETTINGS : await loadSettings(db, jobId)
  const catalog = jobId === null ? null : await loadCatalog(db, jobId)
  const loaded: LoadedFile[] = []
  let totalBytes = 0
  for (const file of files) {
    const next = await loadFile(db, file)
    totalBytes += next.bytes.length
    if (totalBytes > MAX_TOTAL_BYTES) throw new PriceListError('The documents are over 60 MB together. Read them in smaller groups.')
    if (next.workbook) {
      const code = readWithCode(next.workbook, next.name)
      if (code) {
        next.reader = code.reader
        next.codeRead = code
      }
    }
    loaded.push(next)
  }

  let raw: unknown
  let method: 'code' | 'ai' | 'pasted' | 'code_and_ai'
  let model: string | null = null
  const extra: Finding[] = []
  const codeFiles = loaded.flatMap((file) => file.codeRead ?? [])
  const addenda = loaded.flatMap((file) => file.addendum ?? [])
  const exact = action === 'paste' ? null : mergeAddenda(addenda)

  if (action === 'paste') {
    raw = pasted
    method = 'pasted'
  } else if (codeFiles.length + addenda.length === loaded.length) {
    raw = codeFiles.length > 0 ? mergeCodeLists(codeFiles) : { rows: [], billing_terms: exact?.billing_terms }
    method = 'code'
  } else {
    const apiKey = Deno.env.get('GEMINI_API_KEY')?.trim() ?? ''
    if (!apiKey) {
      throw new PriceListAiError(
        'These documents need the AI, and it is not set up here (GEMINI_API_KEY). Run the instructions by hand and use Paste JSON.',
      )
    }
    const aiFiles: AiFile[] = loaded.filter((file) => !file.addendum).map((file) =>
      file.workbook
        ? { name: file.name, kind: 'sheet', text: workbookText(file.workbook) }
        : { name: file.name, kind: 'document', mimeType: file.mimeType, bytes: file.bytes }
    )
    const usage = usageCollector()
    try {
      const read = await readPriceListWithAi(
        job && {
          code: job.code,
          name: job.community ?? '',
          builder: (job.builders as { name?: string } | null)?.name ?? '',
          plans: catalog?.plans ?? [],
        },
        aiFiles,
        settings,
        {
          apiKey,
          model: Deno.env.get('PRICE_LIST_GEMINI_MODEL') ?? undefined,
          onUsage: usage.sink,
        },
        addenda.map((addendum) => addendum.file),
      )
      raw = read.answer
      model = read.model
    } finally {
      // Saved as the person who asked: record_ai_usage keeps who spent it.
      await saveAiUsage(caller, 'price_list', usage.events)
    }
    method = codeFiles.length + addenda.length > 0 ? 'code_and_ai' : 'ai'
  }

  const checked = checkPriceList(raw, settings, {
    separateHardware: await loadSeparateHardware(db, job?.billing_setup_version_id ?? null),
    catalog,
    exact,
  })
  if (method === 'code_and_ai' && codeFiles.length > 0) extra.push(...compareWithCode(checked.list, mergeCodeLists(codeFiles)))
  const sources: SourceFile[] = loaded.map((file) => ({
    name: file.name,
    kind: file.kind,
    workbook: file.workbook,
    pages: file.pages,
  }))
  extra.push(...groundPrices(checked.list.rows, sources))
  const draws = drawsFromSheets(sources)
  if (draws) {
    const said = checked.list.billing_terms.draws
    const percentages = (text: string) => (text.match(/\d+(?:\.\d+)?(?=\s*%)/g) ?? []).map(Number).join('/')
    if (percentages(said) && percentages(said) !== percentages(draws.text)) {
      extra.push({ level: 'warning', where: 'Draws', message: `The file says ${draws.text} (${draws.source}); the reader says ${said}` })
    }
    checked.list.billing_terms.draws = draws.text
  }
  if (job === null) checked.list.job_facts = mergeFacts(
      [...factsFromSheets(sources), ...addenda.flatMap((addendum) => addendum.facts)],
      factsFromAnswer(raw),
      sources,
    )
  for (const file of loaded) {
    if (file.workbook?.truncated) {
      extra.push({ level: 'warning', where: file.name, message: 'The sheet is very large: only its first cells were read' })
    }
    if (file.kind === 'pdf' && (file.pages ?? []).length === 0) {
      extra.push({ level: 'info', where: file.name, message: 'The PDF text could not be read by code: its prices can only be checked by eye' })
    }
  }

  const { error: saveError } = await db
    .from('price_list_imports')
    .update({
      status: 'needs_review',
      method,
      model,
      result: checked.list,
      checks: [...checked.checks, ...extra],
      files: loaded.map((file) => ({
        name: file.name,
        path: file.path,
        kind: file.kind,
        size: file.bytes.length,
        reader: file.reader ?? null,
      })),
      updated_at: new Date().toISOString(),
    })
    .eq('id', importId)
    .select('*')
    .single()
  if (saveError) throw saveError
}

Deno.serve(async (req) => {
  const preflight = handlePreflight(req)
  if (preflight) return preflight
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)

  const db = serviceClient()
  try {
    const auth = await authorizeUser(req)
    if (auth.kind === 'unauthenticated') return json({ error: 'Sign in again.' }, 401)
    if (auth.kind === 'forbidden') {
      return json({ error: 'Only Admin and Project Management can read price documents.' }, 403)
    }

    const body = await req.json().catch(() => null) as Record<string, unknown> | null
    const action = body?.action === 'paste' ? 'paste' : body?.action === 'read' ? 'read' : null
    const newJob = body?.job_id === null
    const jobId = newJob ? null : Number(body?.job_id)
    const requestedId = typeof body?.import_id === 'string' ? body.import_id : ''
    if (!action || (jobId !== null && (!Number.isSafeInteger(jobId) || jobId <= 0)) || !UUID_PATTERN.test(requestedId)) {
      return json({ error: 'Send action, job_id and import_id.' }, 400)
    }

    const files = cleanFiles(body?.files, jobId, requestedId)
    if (action === 'read' && files.length === 0) return json({ error: 'Upload at least one document.' }, 400)
    let pasted: unknown = null
    if (action === 'paste') {
      pasted = body?.answer
      const size = typeof pasted === 'string' ? pasted.length : JSON.stringify(pasted ?? '').length
      if (!pasted || size > MAX_PASTE_CHARS) return json({ error: 'Paste the price list JSON (at most 3 MB).' }, 400)
    }

    const job = jobId === null ? null : await loadJob(db, jobId)
    if (jobId !== null && !job?.is_active) return json({ error: 'Select an active Job.' }, 404)

    const { error: insertError } = await db.from('price_list_imports').insert({
      id: requestedId,
      job_id: jobId,
      status: 'reading',
      files: files.map((file) => ({ name: file.name, path: file.path })),
      created_by: auth.userId,
    })
    if (insertError) {
      if (insertError.code === '23505') return json({ error: 'This read was already started.' }, 409)
      throw insertError
    }

    // The gateway cuts an answer at 150 seconds and the AI can take longer, so the read goes on
    // after answering and the page follows the import row.
    const importId = requestedId
    const work = readDocuments({ db, caller: auth.caller, importId, jobId, job, action, files, pasted })
      .catch(async (error) => {
        const known = error instanceof PriceListError || error instanceof PriceListAiError
        if (!known) logFailure(error)
        await failImport(db, importId, known ? (error as Error).message : 'The documents could not be read. Try again.')
      })
      .catch(logFailure)
    if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(work)
    else await work
    return json({ import_id: importId, status: 'reading' }, 202)
  } catch (error) {
    if (error instanceof PriceListError) return json({ error: error.message }, 422)
    logFailure(error)
    return json({ error: 'The documents could not be read. Try again.' }, 500)
  }
})
