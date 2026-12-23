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

export function noticeSubject(content: NoticeContent, test = false): string {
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
  return `${test ? '[TEST] ' : ''}KB Home: ${main}`
}

const CELL = 'padding:6px 10px;border:1px solid #d0d7de;text-align:left;vertical-align:top'
const table = (heads: string[], rows: string[][]) =>
  `<table style="border-collapse:collapse;font-size:13px"><tr>${
    heads.map((head) => `<th style="${CELL};background:#f3f4f6">${head}</th>`).join('')
  }</tr>${rows.map((row) => `<tr>${row.map((cell) => `<td style="${CELL}">${cell}</td>`).join('')}</tr>`).join('')}</table>`
const small = (text: string) => `<br><span style="color:#5f6b7a">${text}</span>`

/** `appUrl`: the address of the app, or null to leave the links out. */
export function buildKbNotice(content: NoticeContent, { appUrl = null, test = false }: { appUrl?: string | null; test?: boolean } = {}) {
  const base = inboxUrlFrom(appUrl ?? undefined)?.replace(/\/hyphen-orders$/u, '/kb-orders') ?? null
  const link = (text: string, query = '') => (base ? `<a href="${escapeHtml(base + query)}" style="color:#1a56db">${text}</a>` : text)
  const place = (item: NoticeOrder | NoticeLot) =>
    `${
      link(
        `${escapeHtml(item.community)} · ${item.lotKey ? `Lot ${escapeHtml(item.lotKey)}` : 'no Lot'}`,
        item.lotKey ? `?view=lots&lot=${[item.division, item.communityId, item.lotKey].map(encodeURIComponent).join('_')}` : '',
      )
    }${item.jobCode ? small(`Job ${escapeHtml(item.jobCode)}`) : ''}`
  const rest = (total: number, shown: number) => (total > shown ? `<p>And ${total - shown} more in KB Orders.</p>` : '')
  const { counts, problems, orders, lots } = content

  const sections = [
    problems.length && `<h3>Not being read</h3><ul>${
      problems.map((problem) =>
        `<li><strong>${escapeHtml(problem.division ?? problem.community)}</strong>: ${escapeHtml(problemText(problem))}</li>`
      ).join('')
    }</ul>${rest(counts.problems, problems.length)}`,
    orders.length && `<h3>Orders to review (${counts.orders})</h3>${
      table(
        ['What happened', 'Community · Lot', 'Order', 'Amount', 'Sent'],
        orders.map((order) => [
          `<strong>${WHAT[order.attention]}</strong>${[...orderChanges(order), ...order.notes.map((note) => `Note: ${note}`)].map((text) => small(escapeHtml(text))).join('')}`,
          place(order),
          `${escapeHtml(order.description)}${small(`${escapeHtml(order.type)} ${escapeHtml(order.orderNumber)}`)}`,
          money(order.amount),
          day(order.dateSent),
        ]),
      )
    }${rest(counts.orders, orders.length)}`,
    lots.length && `<h3>Lots different from Valtrim (${counts.lots})</h3>${
      table(
        ['Community · Lot', 'Difference'],
        lots.map((lot) => [
          place(lot),
          (lot.status === 'DIFFERENT' && lot.difference !== null
            ? `${signed(lot.difference)}${small(lot.difference < 0 ? 'KB Home pays less than Valtrim expects' : lot.difference > 0 ? 'KB Home pays more than Valtrim expects' : 'The Draws differ, the total does not')}`
            : escapeHtml(LOT_PROBLEM[lot.status] ?? 'It cannot be compared')) +
          (lot.moneyDifferences ?? []).map((item) => small(escapeHtml(moneyDifference(item)))).join(''),
        ]),
      )
    }${rest(counts.lots, lots.length)}`,
  ].filter(Boolean)

  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2933">
${test ? '<p><strong>Test copy.</strong> It shows everything open now. The real email only brings what is new since the last one.</p>' : ''}
${sections.join('\n') || '<p>There is nothing to review right now.</p>'}
<p>${base ? link('Open KB Orders') : 'Open KB Orders in Valtrim Billing'}</p>
<p style="color:#5f6b7a;font-size:12px">Sent by Valtrim Billing after reading the KB Home portal. Nothing was changed at KB Home or billed.</p>
</div>`
  return { subject: noticeSubject(content, test), html }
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
export async function sendKbNotice(begun: BegunNotice, deps: NoticeDeps, test = false) {
  const { subject, html } = buildKbNotice(begun.content, { appUrl: deps.appUrl, test })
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
