import { requireSupabase } from '../../../services/api.js'
import { functionErrorMessage } from '../../../services/functionErrors.js'

// KB Orders: what the kb-portal-read Edge Function read from the KB Home portal, through the Admin functions of
// migration 20270108136700 (the tables themselves are closed).

async function call(name, args, fallback) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc(name, args)
  // 57014: the database stopped it for taking too long. Its own words say nothing to a person.
  if (error) throw new Error(error.code === '57014' ? `${fallback} It took too long: reload the page to try again.` : error.message || fallback)
  return data
}

/** The switch of the scheduled reads, the divisions with their last read, and the communities. */
export const getKbOverview = () => call('kb_portal_overview', {}, 'KB Orders could not be loaded.')

/** `view`: REVIEW (nobody looked at them yet) or ALL. Answers { total, orders }, 500 orders at most. */
export const listKbOrders = ({ view, search }) => call(
  'kb_portal_order_list',
  { p_view: view, p_search: search || null },
  'The KB Home orders could not be loaded.',
)

/** Every Lot of the communities with a Job, KB Home against Valtrim. */
export const listKbLots = () => call('kb_portal_lot_list', {}, 'The Lots could not be compared.')

/** The orders of one Lot and its Valtrim Options. */
export const getKbLot = ({ division, communityId, lotKey }) => call(
  'kb_portal_lot',
  { p_division: division, p_community_id: communityId, p_lot_key: lotKey },
  'The Lot could not be loaded.',
)

export const reviewKbOrders = (orderNumbers) => call(
  'review_kb_portal_orders',
  { p_order_numbers: orderNumbers },
  'The review could not be saved.',
)

export const checkKbLot = ({ division, communityId, lotKey }, { checked, note }) => call(
  'check_kb_portal_lot',
  { p_division: division, p_community_id: communityId, p_lot_key: lotKey, p_checked: checked, p_note: note || null },
  'The check could not be saved.',
)

/** The Valtrim Job of a KB Home community (null = it has none). */
export const setKbCommunityJob = ({ division, id }, jobId) => call(
  'set_kb_portal_community_job',
  { p_division: division, p_community_id: id, p_job_id: jobId },
  'The Job could not be saved.',
)

export const setKbSchedule = (enabled) => call(
  'set_kb_portal_schedule',
  { p_enabled: enabled },
  'The automatic reads could not be changed.',
)

// The AI (kb-portal-ai Edge Function) only proposes; what it proposes is saved here, by the person, and the database
// checks it again.
async function askAi(body) {
  const client = await requireSupabase()
  const { data, error } = await client.functions.invoke('kb-portal-ai', { body })
  if (error || data?.error) {
    throw new Error(await functionErrorMessage(error, data, 'The AI could not answer. Try again.'))
  }
  return data
}

/** Answers { explanation, certainty: SURE | LIKELY | UNKNOWN, check: [text] }. */
export const explainKbLot = ({ division, communityId, lotKey }, question) => askAi({ action: 'explain', division, communityId, lotKey, question })

/** Answers { proposals: [{ rule, count, examples }], reply }. Nothing is saved. */
export const proposeKbRules = (instruction) => askAi({ action: 'rule', instruction })

/** Answers { sampleId, fields, summary, check: { ok, problems, compared } }. Nothing is saved. */
export const proposeKbLayout = () => askAi({ action: 'layout' })

export const listKbRules = () => call('kb_portal_rule_list', {}, 'The rules could not be loaded.')

export const saveKbRule = (instruction, rule) => call(
  'save_kb_portal_rule',
  { p_instruction: instruction, p_rule: rule },
  'The rule could not be saved.',
)

export const stopKbRule = (id) => call('stop_kb_portal_rule', { p_id: id }, 'The rule could not be stopped.')

/** The list of orders KB Home changed, waiting to be solved: { id, columns, rows, takenAt }, or null. */
export const getKbChangedPage = () => call('kb_portal_changed_page', {}, 'The changed list could not be loaded.')

export const saveKbLayout = (sampleId, fields) => call(
  'save_kb_portal_layout',
  { p_sample_id: sampleId, p_fields: fields },
  'The new columns could not be saved.',
)

/** The emails with what is new: { enabled, recipients, emails: the last 30 sent }. */
export const getKbNoticeSettings = () => call('kb_portal_notice_settings', {}, 'The emails could not be loaded.')

export const setKbNotices = (enabled, recipients) => call(
  'set_kb_portal_notices',
  { p_enabled: enabled, p_recipients: recipients },
  'The emails could not be changed.',
)

/** Answers { subject, html } with everything open now. Sends nothing. */
export async function previewKbNotice() {
  const client = await requireSupabase()
  const { data, error } = await client.functions.invoke('kb-portal-notice', { body: { action: 'preview' } })
  if (error || data?.error) throw new Error(await functionErrorMessage(error, data, 'The email could not be prepared. Try again.'))
  return data
}

/** Starts one part of a read by hand. Answers { runId, since } while it goes on in the background. */
export async function startKbRead({ division, community = null, since = null }) {
  const client = await requireSupabase()
  const { data, error } = await client.functions.invoke('kb-portal-read', { body: { division, community, since } })
  if (error || data?.error) {
    throw new Error(await functionErrorMessage(error, data, 'KB Home could not be read. Try again.'))
  }
  return data
}

// The PDFs of the orders (migration 20270108137200). They are saved in Valtrim, so KB Home is asked once.

/** One order with its PDF, or null. `file` is null while it was never downloaded. */
export const getKbOrderFile = (orderNumber) => call(
  'kb_portal_order_file',
  { p_order_number: orderNumber },
  'The KB Home order could not be loaded.',
)

/** What the PDFs say of every Lot: { automatic, waiting: { division: count }, problems, lots }. */
export const getKbHouses = () => call('kb_portal_lot_details', {}, 'The houses could not be loaded.')

/** `items`: [{ division, communityId, lotKey, address, elevation }]. Answers { addresses, elevations, skipped }. */
export const fillKbHouses = (items) => call('fill_kb_portal_lot_details', { p_items: items }, 'The Lots could not be filled.')

/** Changes the `field` (address or elevation) of a Lot for the one of KB Home. `value`: what the person saw of both. */
export const takeKbHouseValue = ({ division, communityId, lotKey }, field, { valtrim, kb }) => call(
  'use_kb_portal_lot_value',
  { p_division: division, p_community_id: communityId, p_lot_key: lotKey, p_field: field, p_from: valtrim, p_to: kb },
  'The value could not be changed.',
)

export const setKbFilesSchedule = (enabled) => call(
  'set_kb_portal_files_schedule',
  { p_enabled: enabled },
  'The automatic downloads could not be changed.',
)

/** Downloads the PDF of { orderNumber }, or the next ones of { division }. Answers { saved, failed, more }. */
export async function downloadKbFiles(body) {
  const client = await requireSupabase()
  const { data, error } = await client.functions.invoke('kb-portal-file', { body })
  if (error || data?.error) {
    throw new Error(await functionErrorMessage(error, data, 'The PDF could not be downloaded from KB Home. Try again.'))
  }
  return data
}

/** Reads again the saved PDFs that could not be read well, without asking KB Home. Answers how many can be used now. */
export async function rereadKbFiles() {
  let read = 0
  let after = 0
  for (let more = true; more;) {
    const part = await downloadKbFiles({ reread: true, after })
    read += part.read
    after = part.last
    more = part.more
  }
  return read
}

/** The PDF itself, to show it inside the page. */
export async function loadKbPdf(path) {
  const client = await requireSupabase()
  const { data, error } = await client.storage.from('kb-portal-orders').download(path)
  if (error || !data) throw new Error('The PDF could not be loaded.')
  return data.type === 'application/pdf' ? data : new Blob([data], { type: 'application/pdf' })
}

// The Options of KB Home for the page Options (migration 20270108137610).

/** One entry per Lot: { division, communityId, lotKey, lotId, state, options, before, billed, optionsPackage, seen }. */
export const getKbOptionReview = () => call('kb_portal_option_review', {}, 'The KB Home Options could not be loaded.')

/** Leaves these as they are, or asks for them again. `items`: [{ division, communityId, lotKey, code, said }]. */
export const setKbOptionsSeen = (items, seen = true) => call(
  'set_kb_portal_options_seen',
  { p_items: items, p_seen: seen },
  'The decision could not be saved.',
)
