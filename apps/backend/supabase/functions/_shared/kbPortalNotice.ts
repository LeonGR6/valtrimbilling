// KB Orders by email (migration 20270108136900): what the email says, and sending it.
//
// The database decides what is new and who receives it (valtrim.begin_kb_portal_notice). This writes the words and
// sends one email from the company Microsoft 365 mailbox. There is no retry here: the database releases what a
// failed email carried, and it goes with the next read. Every text that came from KB Home is escaped.

import { companyMailbox, sendFromCompanyMailbox } from './companyMailbox.ts'
import { MicrosoftMailError } from './microsoftMail.ts'
import { inboxUrlFrom } from './spconnectNotice.ts'
import { escapeHtml } from './purchasingReportEmail.ts'

export interface NoticeProblem {
  division?: string
  community?: string
  code: string
  error: string | null
  /** The schedule does not read this division again until a person does. */
  stopped: boolean
}

export interface NoticeOrder {
  orderNumber: string
  division: string
  communityId: string
  community: string
  jobCode: string | null
  lotKey: string
  description: string
  type: string
  amount: number
  dateSent: string | null
  attention: 'NEW' | 'CHANGED' | 'GONE'
  reviewedAt: string | null
  notes: string[]
  changes: Array<{ kind: 'CHANGED' | 'GONE' | 'BACK'; at: string; fields: Record<string, { from: unknown; to: unknown }> }>
}

export interface NoticeLot {
  division: string
  communityId: string
  community: string
  jobCode: string | null
  lotKey: string
  /** OPTIONS: the amount of its orders is right, and the Options inside are not. */
  status: string
  difference: number | null
  /** By the PDF of the order: the base ("Base house") and the Options that are not the same. */
  moneyDifferences?: { code: string; name?: string; kb: number | null; valtrim: number | null; state: string }[]
}

export interface NoticeContent {
  counts: { problems: number; orders: number; lots: number }
  problems: NoticeProblem[]
  orders: NoticeOrder[]
  lots: NoticeLot[]
}

const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const signed = (value: number) => (value > 0 ? `+${money(value)}` : money(value))
const day = (value: unknown) => {
  const [, year, month, date] = String(value ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/u) ?? []
  return year ? `${month}/${date}/${year}` : '—'
}
const many = (count: number, one: string, several = `${one}s`) => `${count} ${count === 1 ? one : several}`

const WHAT = { NEW: 'New', CHANGED: 'Changed', GONE: 'Gone' }
const FIELDS: Record<string, string> = {
  lot: 'Lot', address: 'Address', description: 'Description', type: 'Type', amount: 'Amount', dateSent: 'Date sent', paySequence: 'Pay Seq',
}
const LOT_PROBLEM: Record<string, string> = {
  UNKNOWN_ORDER: 'It has a Work Order that is none of the known Draws',
  SEVERAL_LOTS: 'The Job has this Lot number more than once',
  NO_PRICE: 'Valtrim has no price to compare with',
  OPTIONS: 'The total matches, its Options do not',
}

function fieldValue(name: string, value: unknown) {
  if (value === null || value === undefined || value === '') return 'none'
  if (name === 'amount') return money(Number(value))
  return name === 'dateSent' ? day(value) : String(value)
}

/** "Option 2000001: KB Home $90.00, Valtrim $100.00" */
export function moneyDifference({ code, kb, valtrim, state }: NonNullable<NoticeLot['moneyDifferences']>[number]) {
  const what = code === 'Base house' ? code : `Option ${code}`
  const amount = (value: number | null) => (value === null ? 'none' : money(value))
  if (state === 'ONLY_KB') return `${what}: KB Home ${amount(kb)}, not in the Lot`
  if (state === 'ONLY_VALTRIM') return `${what}: Valtrim ${amount(valtrim)}, not in the KB Home order`
  if (state === 'NO_PRICE') return `${what}: no price in Valtrim${kb === null ? '' : `, KB Home ${money(kb)}`}`
  return `${what}: KB Home ${amount(kb)}, Valtrim ${amount(valtrim)}`
}

/** What happened to an order since somebody last looked at it, the newest first. */
export function orderChanges(order: NoticeOrder): string[] {
  return order.changes
    .filter(({ at }) => !order.reviewedAt || Date.parse(at) > Date.parse(order.reviewedAt))
    .flatMap(({ kind, fields }) => {
      if (kind === 'GONE') return ['No longer in the KB Home list']
      const parts = Object.entries(fields ?? {}).map(([name, { from, to }]) =>
        name === 'community' ? 'Moved to another community' : `${FIELDS[name] ?? name} ${fieldValue(name, from)} → ${fieldValue(name, to)}`
      )
      return kind === 'BACK' ? ['Back in the KB Home list', ...parts] : parts
    })
}

function problemText({ code, error, stopped }: NoticeProblem) {
  const said = error ?? 'KB Home could not be read.'
  if (!stopped) return `${said} It is tried again by itself.`
  const what = {
    LOGIN_FAILED: 'Check the password at KB Home and the one saved in Supabase.',
    PORTAL_CHANGED: 'KB Orders may show “See how to read it”.',
  }[code] ?? ''
  return [said, 'Automatic reads of this division are stopped.', what, 'Then press Read KB Home.'].filter(Boolean).join(' ')
}

export function noticeSubject(content: NoticeContent): string {
  const { counts, problems } = content
  const stopped = problems.filter((problem) => problem.stopped).map((problem) => problem.division)
  const waiting = problems.filter((problem) => problem.division && !problem.stopped).map((problem) => problem.division)
  const parts = [
    counts.orders && `${many(counts.orders, 'order')} to review`,
    counts.lots && `${many(counts.lots, 'Lot')} different from Valtrim`,
    // A division that does not answer, or communities that failed on their own.
    waiting.length && `${waiting.join(' and ')} not read for a while`,
    counts.problems > stopped.length + waiting.length &&
    `${many(counts.problems - stopped.length - waiting.length, 'community', 'communities')} not read`,
  ].filter(Boolean)
  const main = stopped.length
    ? [`${stopped.join(' and ')} ${stopped.length > 1 ? 'are' : 'is'} not being read`, ...parts].join(', ')
    : parts.join(', ') || 'nothing to review'
  return `KB Home: ${main}`
}

// The look of the app's other emails (Sequence Sheet). Tables and inline styles: Outlook knows little else.
const INK = '#1e293b'
const MUTED = '#64748b'
const LINE = '#e2e8f0'
const BLUE = '#2563eb'
const WHAT_COLOR = { NEW: BLUE, CHANGED: '#b45309', GONE: '#b42318' }
const CELL = `padding:10px 12px;border-bottom:1px solid ${LINE};color:${INK};font-size:14px;line-height:1.45;text-align:left;vertical-align:top`

const table = (heads: [name: string, width: string][], rows: string[][]) =>
  `<table width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;border-top:1px solid ${LINE}"><tr bgcolor="#f8fafc">${
    heads.map(([name, width]) => `<th width="${width}" style="${CELL};width:${width};color:${MUTED};font-size:12px;font-weight:700">${name}</th>`).join('')
  }</tr>${rows.map((row) => `<tr>${row.map((cell) => `<td style="${CELL}">${cell}</td>`).join('')}</tr>`).join('')}</table>`
const small = (text: string) => `<div style="color:${MUTED};font-size:13px">${text}</div>`
const section = (title: string, body: string) =>
  `<tr><td style="padding:22px 24px 0"><h2 style="margin:0 0 10px;color:${INK};font-size:17px;line-height:1.3">${title}</h2>${body}</td></tr>`

/** The items of each group, in the order the groups first appear. */
function groupBy<T>(items: T[], key: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>()
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item])
  return [...groups.values()]
}

function lotAmount({ status, difference }: NoticeLot, each: boolean) {
  if (status !== 'DIFFERENT' || difference === null) return escapeHtml(LOT_PROBLEM[status] ?? 'It cannot be compared')
  if (difference === 0) return 'The Draws differ, the total does not'
  return `<strong style="color:${difference < 0 ? '#b42318' : '#15803d'};white-space:nowrap">${signed(difference)}</strong>${each ? ' each' : ''}${small(difference < 0 ? 'KB Home pays less' : 'KB Home pays more')}`
}

const lotReasons = ({ moneyDifferences = [], status }: NoticeLot) =>
  moneyDifferences.map((item) =>
    `<div style="margin:0 0 4px">${escapeHtml(moneyDifference(item))}${item.name ? small(escapeHtml(item.name)) : ''}</div>`
  ).join('') || (status === 'DIFFERENT' ? 'The amounts of its Draws' : '—')

/** `appUrl`: the address of the app, or null to leave the links out. */
export function buildKbNotice(content: NoticeContent, { appUrl = null }: { appUrl?: string | null } = {}) {
  const base = inboxUrlFrom(appUrl ?? undefined)?.replace(/\/hyphen-orders$/u, '/kb-orders') ?? null
  const link = (text: string, query = '') => (base ? `<a href="${escapeHtml(base + query)}" style="color:${BLUE}">${text}</a>` : text)
  const lotLink = (item: NoticeOrder | NoticeLot, text: string) =>
    link(text, `?view=lots&lot=${[item.division, item.communityId, item.lotKey].map(encodeURIComponent).join('_')}`)
  const community = (item: NoticeOrder | NoticeLot) =>
    `<strong>${escapeHtml(item.community)}</strong>${item.jobCode ? ` <span style="color:${MUTED}">Job ${escapeHtml(item.jobCode)}</span>` : ''}`
  const rest = (total: number, shown: number, query = '') =>
    total > shown ? `<p style="margin:12px 0 0;font-size:14px">${link(`And ${total - shown} more in KB Orders.`, query)}</p>` : ''
  // One table per community, so its name is not repeated in every row.
  const perCommunity = <T extends NoticeOrder | NoticeLot>(items: T[], body: (group: T[]) => string) =>
    groupBy(items, (item) => `${item.division}/${item.communityId}`)
      .map((group) => `<p style="margin:14px 0 8px;color:${INK};font-size:14px">${community(group[0])}</p>${body(group)}`).join('')
  const { counts, problems, orders, lots } = content

  const sections = [
    problems.length && section(
      'Not being read',
      problems.map((problem) =>
        `<table width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:0 0 8px"><tr><td bgcolor="#fff7ed" style="padding:12px 14px;border:1px solid #fed7aa;color:${INK};font-size:14px;line-height:1.5"><strong>${
          escapeHtml(problem.division ?? problem.community)
        }</strong><br>${escapeHtml(problemText(problem))}</td></tr></table>`
      ).join('') + rest(counts.problems, problems.length, '?view=communities'),
    ),
    orders.length && section(
      `${many(counts.orders, 'order')} to review`,
      perCommunity(orders, (group) =>
        table(
          [['Lot', '14%'], ['What happened', '34%'], ['Order', '34%'], ['Amount', '18%']],
          group.map((order) => [
            order.lotKey ? lotLink(order, escapeHtml(order.lotKey)) : 'No Lot',
            `<strong style="color:${WHAT_COLOR[order.attention]}">${WHAT[order.attention]}</strong>${
              [...orderChanges(order), ...order.notes.map((note) => `Note: ${note}`)].map((text) => small(escapeHtml(text))).join('')
            }`,
            `${escapeHtml(order.description)}${small(`${escapeHtml(order.type)} ${escapeHtml(order.orderNumber)}`)}`,
            `<strong>${money(order.amount)}</strong>${order.dateSent ? small(`Sent ${day(order.dateSent)}`) : ''}`,
          ]),
        )) + rest(counts.orders, orders.length),
    ),
    lots.length && section(
      `${many(counts.lots, 'Lot')} different from Valtrim`,
      `<p style="margin:0;color:${MUTED};font-size:13px;line-height:1.5">The difference adds all the Draws of the Lot. “Base house” is the Plan price inside the Draw with the Options.</p>${
        perCommunity(lots, (group) =>
          table(
            [['Lot', '22%'], ['Difference', '32%'], ['What is not the same', '46%']],
            // Lots with the very same difference share a row.
            groupBy(group, (lot) => JSON.stringify([lot.status, lot.difference, lotReasons(lot)])).map((same) => [
              same.map((lot) => lotLink(lot, escapeHtml(lot.lotKey))).join(', '), lotAmount(same[0], same.length > 1), lotReasons(same[0]),
            ]),
          ))
      }${rest(counts.lots, lots.length, '?view=lots')}`,
    ),
  ].filter(Boolean)

  const subject = noticeSubject(content)
  const html = `<div style="margin:0;padding:24px 12px;background-color:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:100%;max-width:760px;margin:0 auto;border:1px solid ${LINE}">
<tr><td bgcolor="${BLUE}" style="padding:20px 24px"><div style="color:#dbeafe;font-size:13px">ValtrimBilling</div><h1 style="margin:4px 0 0;color:#ffffff;font-size:21px;line-height:1.35">${escapeHtml(subject)}</h1></td></tr>
${sections.join('\n') || section('Nothing to review', `<p style="margin:0;font-size:14px">There is nothing to review right now.</p>`)}
<tr><td style="padding:22px 24px">${
    base
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${BLUE}" style="border-radius:6px"><a href="${escapeHtml(base)}" style="display:inline-block;padding:11px 20px;color:#ffffff;font-size:14px;font-weight:700;text-decoration:none">Open KB Orders</a></td></tr></table>`
      : '<p style="margin:0;font-size:14px">Open KB Orders in Valtrim Billing</p>'
  }</td></tr>
<tr><td style="padding:14px 24px;border-top:1px solid ${LINE};color:${MUTED};font-size:12px;line-height:1.5">Sent by Valtrim Billing after reading the KB Home portal. Nothing was changed at KB Home or billed.</td></tr>
</table>
</div>`
  return { subject, html }
}

export interface BegunNotice {
  noticeId: number
  recipients: string[]
  content: NoticeContent
}

type RpcClient = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string } | null }>
}

export interface NoticeDeps {
  /** With the service role: it records how the email ended. */
  client: RpcClient
  send?: (email: { to: string[]; subject: string; html: string; reference: string }) => Promise<string>
  appUrl?: string | null
}

const fromCompany: NonNullable<NoticeDeps['send']> = (email) =>
  sendFromCompanyMailbox({ mailbox: companyMailbox('KB_PORTAL_NOTICE_MAILBOX'), ...email })

export const noticeAppUrl = () => Deno.env.get('KB_PORTAL_APP_URL') ?? Deno.env.get('FOLLOW_UP_PUBLIC_APP_URL') ?? null

/** Sends an email the database already opened, and records how it ended. */
export async function sendKbNotice(begun: BegunNotice, deps: NoticeDeps) {
  const { subject, html } = buildKbNotice(begun.content, { appUrl: deps.appUrl })
  let status: 'SENT' | 'FAILED' | 'UNCERTAIN' = 'SENT'
  let message: string | null = null
  let providerId: string | null = null
  try {
    providerId = await (deps.send ?? fromCompany)({ to: begun.recipients, subject, html, reference: `kb-notice-${begun.noticeId}` })
  } catch (error) {
    status = error instanceof MicrosoftMailError && error.mayHaveBeenSent ? 'UNCERTAIN' : 'FAILED'
    message = error instanceof Error ? error.message : 'The email could not be sent.'
  }
  const { error } = await deps.client.rpc('finish_kb_portal_notice', {
    p_notice_id: begun.noticeId, p_status: status, p_subject: subject, p_error: message, p_provider_id: providerId,
  })
  if (error) console.error('kb-portal notice finish failed:', error.code ?? 'unknown')
  return { status, recipients: begun.recipients, error: message }
}

/** After a scheduled read: sends what is new, if there is something and the emails are on. */
export async function noticeAfterRead(runId: number, deps: NoticeDeps) {
  const { data, error } = await deps.client.rpc('begin_kb_portal_notice', { p_run_id: runId })
  if (error) {
    console.error('kb-portal notice begin failed:', error.code ?? 'unknown')
    return null
  }
  if (!data) return null
  const outcome = await sendKbNotice(data as BegunNotice, deps)
  // Neither the recipients nor the message are logged: they can name people.
  if (outcome.status !== 'SENT') console.error('kb-portal notice ended as', outcome.status)
  return outcome
}
