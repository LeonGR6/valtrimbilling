// The email with the approved Extras / COs nobody invoiced yet (migrations 20270108137470 and 20270108137475): what it
// says, and sending it, every week or by hand. The database decides what is in it, when it goes and who receives it.

import { companyMailbox, sendFromCompanyMailbox } from './companyMailbox.ts'
import { MicrosoftMailError } from './microsoftMail.ts'
import { formatUsDate } from './purchasingDates.ts'
import { escapeHtml } from './packageSubmissionEmail.ts'

export interface PendingOrder {
  id: number
  number: string
  poCoNumber: string | null
  builder: string
  jobCode: string
  community: string | null
  amount: number
  approvedOn: string
  daysApproved: number
  /** The date of its last line on the Calendar; null while a line has none. */
  workDate: string | null
  state: 'DONE' | 'SCHEDULED' | 'NO_DATE'
  /** Its Package, when it was made but its invoice was not; the database may not say it. */
  packageNumber?: string | null
}

export interface PendingContent {
  count: number
  total: number
  orders: PendingOrder[]
}

const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const many = (count: number, one: string, several: string) => `${count} ${count === 1 ? one : several}`
const sum = (orders: PendingOrder[]) => orders.reduce((cents, { amount }) => cents + Math.round(amount * 100), 0) / 100

/** The origin of the app when it is a safe address for a link, or null. */
export function appOrigin(value: string | null | undefined): string | null {
  try {
    const url = new URL(String(value ?? '').trim())
    return url.protocol === 'https:' || url.hostname === 'localhost' ? url.origin : null
  } catch {
    return null
  }
}

// The look of the app's other emails. Tables and inline styles: Outlook knows little else.
const INK = '#1e293b'
const MUTED = '#64748b'
const LINE = '#e2e8f0'
const BLUE = '#2563eb'
const CELL = `padding:9px 12px;border-bottom:1px solid ${LINE};color:${INK};font-size:14px;line-height:1.45;text-align:left;vertical-align:top`

const GROUPS: { state: PendingOrder['state']; title: string; help: string }[] = [
  { state: 'DONE', title: 'Ready to invoice', help: 'Their work is done by the Calendar.' },
  { state: 'SCHEDULED', title: 'Waiting for the work', help: 'Their date on the Calendar is still to come.' },
  { state: 'NO_DATE', title: 'No date on the Calendar', help: 'Schedule their work, or invoice them if it is already done.' },
]

export function buildPendingEmail(
  content: PendingContent,
  { appUrl = null }: { appUrl?: string | null } = {},
) {
  const origin = appOrigin(appUrl)
  const ready = content.orders.filter(({ state }) => state === 'DONE')
  const main = content.count === 0
    ? 'No Extras / COs to invoice'
    : `${many(content.count, 'Extra / CO', 'Extras / COs')} to invoice: ${money(content.total)}${
      ready.length > 0 && ready.length < content.count ? ` (${ready.length} ready now)` : ''
    }`
  const small = (text: string) => `<div style="color:${MUTED};font-size:13px">${text}</div>`

  const row = (order: PendingOrder) => {
    const name = escapeHtml(order.number)
    const place = [order.jobCode && `Job #${order.jobCode}`, order.community].filter(Boolean).join(' - ')
    return '<tr>'
      + `<td style="${CELL}"><strong>${
        origin ? `<a href="${escapeHtml(`${origin}/change-orders/${Number(order.id)}`)}" style="color:${BLUE}">${name}</a>` : name
      }</strong>${order.poCoNumber ? small(`PO / CO # ${escapeHtml(order.poCoNumber)}`) : ''}${
        order.packageNumber ? small(`Package ${escapeHtml(order.packageNumber)} is a Draft: create its invoice`) : ''
      }</td>`
      + `<td style="${CELL}">${escapeHtml(order.builder)}${small(escapeHtml(place))}</td>`
      + `<td style="${CELL}">${many(order.daysApproved, 'day', 'days')} ago${small(formatUsDate(order.approvedOn))}</td>`
      + `<td style="${CELL}">${order.workDate ? formatUsDate(order.workDate) : '-'}</td>`
      + `<td style="${CELL};text-align:right;white-space:nowrap"><strong>${money(order.amount)}</strong></td></tr>`
  }
  const heads = [['Extra / CO', '24%'], ['Builder', '32%'], ['Approved', '16%'], ['Work date', '13%'], ['Amount', '15%']]
    .map(([name, width], index) =>
      `<th width="${width}" style="${CELL};width:${width};color:${MUTED};font-size:12px${index === 4 ? ';text-align:right' : ''}">${name}</th>`
    ).join('')

  const sections = GROUPS.flatMap(({ state, title, help }) => {
    // The one that has waited the most goes first.
    const orders = content.orders.filter((order) => order.state === state)
      .sort((a, b) => b.daysApproved - a.daysApproved || b.amount - a.amount)
    if (orders.length === 0) return []
    return [
      `<tr><td style="padding:22px 24px 0"><h2 style="margin:0;color:${INK};font-size:17px;line-height:1.3">${title}: ${orders.length} - ${
        money(sum(orders))
      }</h2><p style="margin:4px 0 10px;color:${MUTED};font-size:13px">${help}</p>`
      + `<table width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;border-top:1px solid ${LINE}"><tr bgcolor="#f8fafc">${heads}</tr>${
        orders.map(row).join('')
      }</table></td></tr>`,
    ]
  })

  const html = `<div style="margin:0;padding:24px 12px;background-color:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:100%;max-width:760px;margin:0 auto;border:1px solid ${LINE}">
<tr><td bgcolor="${BLUE}" style="padding:20px 24px"><div style="color:#dbeafe;font-size:13px">ValtrimBilling</div><h1 style="margin:4px 0 0;color:#ffffff;font-size:21px;line-height:1.35">${escapeHtml(main)}</h1></td></tr>
${sections.join('\n') || '<tr><td style="padding:22px 24px 0;font-size:14px">Every approved Extra / CO is invoiced.</td></tr>'}
<tr><td style="padding:22px 24px;color:${MUTED};font-size:12px;line-height:1.5">Approved Extras / COs with no invoice yet, as in Draw &amp; Invoice, Change Orders, To invoice. Credits are left out. Nothing was invoiced by this email.</td></tr>
</table>
</div>`
  return { subject: main, html }
}

export interface BegunEmail {
  emailId: number
  recipients: string[]
  content: PendingContent
}

type RpcClient = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string } | null }>
}

export interface PendingEmailDeps {
  /** With the service role: it records how the email ended. */
  client: RpcClient
  send?: (email: { to: string[]; subject: string; html: string; reference: string }) => Promise<string>
  appUrl?: string | null
}

const fromCompany: NonNullable<PendingEmailDeps['send']> = (email) =>
  sendFromCompanyMailbox({ mailbox: companyMailbox('CHANGE_ORDER_INVOICE_MAILBOX'), ...email })

/** Sends an email the database already opened, once, and records how it ended. */
export async function sendPendingEmail(begun: BegunEmail, deps: PendingEmailDeps) {
  const { subject, html } = buildPendingEmail(begun.content, { appUrl: deps.appUrl })
  let status: 'SENT' | 'FAILED' | 'UNCERTAIN' = 'SENT'
  let message: string | null = null
  let providerId: string | null = null
  try {
    providerId = await (deps.send ?? fromCompany)({
      to: begun.recipients,
      subject,
      html,
      reference: `change-orders-to-invoice-${begun.emailId}`,
    })
  } catch (error) {
    status = error instanceof MicrosoftMailError && error.mayHaveBeenSent ? 'UNCERTAIN' : 'FAILED'
    message = error instanceof Error ? error.message : 'The email could not be sent.'
  }
  const { error } = await deps.client.rpc('finish_change_order_invoice_email', {
    p_email_id: begun.emailId,
    p_status: status,
    p_subject: subject,
    p_error: message,
    p_provider_id: providerId,
  })
  if (error) console.error('The Extras / COs email was not recorded:', error.code ?? 'unknown')
  return { status, recipients: begun.recipients, error: message }
}
