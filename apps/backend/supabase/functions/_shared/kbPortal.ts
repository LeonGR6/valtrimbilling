// Reads the orders of the KB Home trade partner portal (kbtradepartners.com). READ ONLY.
//
// The portal has no API: it is an ASP.NET WebForms site, so every step is a form sent back with the hidden
// fields of the page before it. The pages used are Login, Order Search, the list of results and the PDF viewer.
//
// What it may ask the portal for is a closed list (assertAllowedRequest): sign in, choose the community in the
// search form, search, turn the pages of the results, and see the PDF of ONE order ("View Selected"). Everything
// else is refused before it leaves, above all "Request Change", and "Close Document", which confirms to KB Home that
// the order was readable. KB Home may show the date an order was viewed after its PDF is seen: that is not known yet.
//
// The page must look exactly as expected. When it does not, the read stops with PORTAL_CHANGED instead of
// guessing: an amount read from the wrong column is worse than no amount.
//
// Neither the credentials nor the pages are ever logged or put in an error.

const ORIGIN = 'https://www.kbtradepartners.com'
const LOGIN_PATH = '/Login.aspx'
const SEARCH_PATH = '/OrderSearch.aspx?ID=O'
const RESULTS_PATH = '/OrderDetails.aspx?ID=O'
const DIALOG_PATH = '/DocumentDialog.aspx'
const PDF_PATH = '/PDFViewer.aspx'

const FIELD = 'ctl00$KBTPOContent$'
const USER_FIELD = `${FIELD}loginKBTPO$UserName`
const PASSWORD_FIELD = `${FIELD}loginKBTPO$Password`
const LOGIN_BUTTON = `${FIELD}loginKBTPO$LoginButton`
const COMMUNITY_FIELD = `${FIELD}ddlProjects`
const SEARCH_BUTTON = `${FIELD}btnSearch`
const GRID = `${FIELD}OrderDetailsGrid`
const GRID_ID = 'KBTPOContent_OrderDetailsGrid'
const VIEW_BUTTON = `${FIELD}btnViewSelected`
const ORDER_FROM_FIELD = `${FIELD}txtOrderNoFrom`
const ORDER_TO_FIELD = `${FIELD}txtOrderNoTo`
// The box of one row of the list. The first row is ctl02.
const isRowBox = (name: string) => name.startsWith(`${GRID}$ctl`) && /^\d+\$SelectCheck$/.test(name.slice(`${GRID}$ctl`.length))
const FIRST_ROW_BOX = `${GRID}$ctl02$SelectCheck`

const TYPE_FIELDS = {
  'Work Order': `${FIELD}chkWorkOrder`,
  'Field PO': `${FIELD}chkFieldPurchaseOrder`,
  'Customer Service': `${FIELD}chkCustomerServiceOrder`,
} as const

export type KbOrderType = keyof typeof TYPE_FIELDS

const COLUMNS = [
  'Select', 'Community', 'Lot', 'Tract', 'Address', 'Description', 'Amount', 'Type', 'Order #', 'Date Sent',
  'Date Viewed', 'Cur Seq', 'Pay Seq', '',
]

type KbField = Exclude<keyof KbOrder, 'amountCents'> | 'amount'

/** How a list of orders is read: its headings, exactly, and the position of each field. */
export interface KbLayout {
  columns: string[]
  fields: Partial<Record<KbField, number>>
}

// The way the list has always been. An Admin can approve others when KB Home changes it (kb_portal_layouts).
const KNOWN_LAYOUT: KbLayout = {
  columns: COLUMNS,
  fields: {
    community: 1, lot: 2, tract: 3, address: 4, description: 5, amount: 6, type: 7, orderNumber: 8, dateSent: 9,
    dateViewed: 10, currentSequence: 11, paySequence: 12,
  },
}
const SAMPLE_ROWS = 10

const REQUEST_TIMEOUT_MS = 30_000
const PAUSE_MS = 400
const MAX_PAGES = 100
const MAX_PDF_BYTES = 10 * 1024 * 1024

export interface KbOrder {
  orderNumber: string
  community: string
  lot: string
  tract: string
  address: string
  description: string
  /** In cents; negative when KB Home prints it in parentheses. */
  amountCents: number
  type: string
  /** yyyy-mm-dd, or null when the cell is empty. */
  dateSent: string | null
  dateViewed: string | null
  currentSequence: string
  paySequence: string
}

export interface KbCommunity {
  id: string
  name: string
}

export type KbPortalErrorCode =
  | 'LOGIN_FAILED'
  | 'SESSION_LOST'
  | 'WRONG_DIVISION'
  | 'COMMUNITY_NOT_FOUND'
  | 'ORDER_NOT_FOUND'
  | 'PORTAL_CHANGED'
  | 'PORTAL_UNAVAILABLE'
  | 'NOT_ALLOWED'

/** The headings and first rows of a list with other columns, as text. */
export interface KbPageSample {
  columns: string[]
  rows: string[][]
}

export class KbPortalError extends Error {
  constructor(readonly code: KbPortalErrorCode, message: string, readonly sample?: KbPageSample) {
    super(message)
    this.name = 'KbPortalError'
  }
}

const changed = (what: string) => new KbPortalError('PORTAL_CHANGED', `The KB Home page is not as expected: ${what}.`)

// ---------------------------------------------------------------------------------------------------------
// The closed list of requests

/** Throws unless the request is one of the few this reader is allowed to make. */
export function assertAllowedRequest(method: string, url: string, form?: URLSearchParams) {
  const refuse = (why: string) => new KbPortalError('NOT_ALLOWED', `Refused a request to the KB Home portal: ${why}.`)
  const target = new URL(url)
  if (target.origin !== ORIGIN) throw refuse('another site')
  const path = target.pathname + target.search

  if (method === 'GET') {
    if (path === LOGIN_PATH || path === SEARCH_PATH || path === RESULTS_PATH || path === DIALOG_PATH || path === PDF_PATH) return
    throw refuse('a page it does not read')
  }
  if (method !== 'POST' || !form) throw refuse('not a page or a form')

  // Exactly one thing is pressed per form: either a button, or a link (__EVENTTARGET).
  const event = form.get('__EVENTTARGET') ?? ''
  const argument = form.get('__EVENTARGUMENT') ?? ''
  const viewing = path === RESULTS_PATH && event === VIEW_BUTTON && argument === ''
  let boxes = 0
  for (const name of new Set(form.keys())) {
    if (form.getAll(name).length > 1) throw refuse('a repeated field')
    // Only the answer to "All orders were readable", which nobody gave.
    if (/PDFViewerConfirmation/i.test(name) && !/^(false)?$/i.test(form.get(name)!)) throw refuse('confirming an order to KB Home')
    if (viewing && isRowBox(name)) boxes += 1
    else if (/SelectCheck|RequestChange|LinkButton|btnClear|btnView|btnClose|btnSelect/i.test(name)) throw refuse('a field that acts on orders')
  }
  const pressed = [LOGIN_BUTTON, SEARCH_BUTTON].filter((name) => form.has(name))

  if (path === LOGIN_PATH && event === '' && pressed.length === 1 && pressed[0] === LOGIN_BUTTON) return
  if (path === SEARCH_PATH && event === '' && pressed.length === 1 && pressed[0] === SEARCH_BUTTON) return
  if (path === SEARCH_PATH && event === COMMUNITY_FIELD && argument === '' && pressed.length === 0) return
  if (path === RESULTS_PATH && event === GRID && /^Page\$\d{1,3}$/.test(argument) && pressed.length === 0) return
  if (viewing && boxes === 1 && pressed.length === 0) return
  throw refuse('an action that is not reading the list')
}

// ---------------------------------------------------------------------------------------------------------
// Reading the HTML

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

function decode(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1))
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
    }
    return ENTITIES[name.toLowerCase()] ?? whole
  })
}

const textOf = (html: string) => decode(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()

function attributesOf(tag: string) {
  const attributes: Record<string, string> = {}
  for (const match of tag.replace(/^<\w+/, '').matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    attributes[match[1].toLowerCase()] = decode(match[2] ?? match[3] ?? match[4] ?? '')
  }
  return attributes
}

const withoutScripts = (html: string) => html.replace(/<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>/gi, '')

const TAG = (name: string) => new RegExp(`<${name}\\b(?:"[^"]*"|'[^']*'|[^'">])*>`, 'gi')

interface SelectField {
  value: string
  options: { value: string; text: string }[]
}

function readSelects(html: string) {
  const selects = new Map<string, SelectField>()
  for (const match of html.matchAll(/(<select\b(?:"[^"]*"|'[^']*'|[^'">])*>)([\s\S]*?)<\/select>/gi)) {
    const { name } = attributesOf(match[1])
    if (!name) continue
    let selected: string | undefined
    const options = [...match[2].matchAll(/(<option\b(?:"[^"]*"|'[^']*'|[^'">])*>)([\s\S]*?)<\/option>/gi)].map((option) => {
      const attributes = attributesOf(option[1])
      const text = textOf(option[2])
      const value = attributes.value ?? text
      if ('selected' in attributes) selected = value
      return { value, text }
    })
    selects.set(name, { value: selected ?? options[0]?.value ?? '', options })
  }
  return selects
}

/** The fields the browser would send for the form of the page, without any button. */
export function formFields(page: string) {
  const html = withoutScripts(page)
  const fields = new URLSearchParams()
  for (const [tag] of html.matchAll(TAG('input'))) {
    const { name, type = 'text', value, checked } = attributesOf(tag)
    if (!name || /^(submit|button|image|reset|file)$/i.test(type)) continue
    if (/^(checkbox|radio)$/i.test(type)) {
      if (checked !== undefined) fields.set(name, value ?? 'on')
      continue
    }
    fields.set(name, value ?? '')
  }
  for (const [name, select] of readSelects(html)) {
    if (select.options.length) fields.set(name, select.value)
  }
  if (!fields.get('__VIEWSTATE')) throw changed('the form has no state')
  return fields
}

/** The communities of the search form. */
export function readCommunities(page: string): KbCommunity[] {
  const select = readSelects(withoutScripts(page)).get(COMMUNITY_FIELD)
  if (!select) throw changed('the search form has no Community list')
  return select.options.filter(({ value }) => /^\d+$/.test(value)).map(({ value, text }) => ({ id: value, name: text }))
}

/** The division the account belongs to, "Inland Empire - 3022" → { name, code }. */
export function readDivision(page: string) {
  const label = page.match(/<span\b[^>]*\bid="CompanyLabel"[^>]*>([\s\S]*?)<\/span>/i)
  const parts = label && textOf(label[1]).match(/^(.*\S)\s+-\s+(\d+)$/)
  if (!parts) throw changed('the division is not shown')
  return { name: parts[1], code: parts[2] }
}

export function parseAmountCents(text: string) {
  const match = text.match(/^(\()?(-)?\$?((?:\d{1,3}(?:,\d{3})+|\d+)?)\.(\d{2})(\))?$/)
  if (!match || Boolean(match[1]) !== Boolean(match[5])) throw changed('an amount cannot be read')
  const cents = Number(match[3].replace(/,/g, '') || '0') * 100 + Number(match[4])
  return cents !== 0 && (match[1] || match[2]) ? -cents : cents
}

function parseDate(text: string) {
  if (!text) return null
  const match = text.match(/^(\d{2})\/(\d{2})\/(\d{2})$/)
  if (!match) throw changed('a date cannot be read')
  const iso = `20${match[3]}-${match[1]}-${match[2]}`
  const date = new Date(`${iso}T00:00:00Z`)
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) throw changed('a date cannot be read')
  return iso
}

function gridHtml(html: string) {
  const start = [...html.matchAll(TAG('table'))].find((match) => attributesOf(match[0]).id === GRID_ID)
  if (!start) return null
  let depth = 0
  for (const match of html.slice(start.index).matchAll(/<(\/)?table\b/gi)) {
    depth += match[1] ? -1 : 1
    if (depth === 0) return html.slice(start.index + start[0].length, start.index + match.index)
  }
  throw changed('the list of orders is cut')
}

export interface KbOrdersPage {
  orders: KbOrder[]
  page: number
  /** Whether the pager offers the page after this one. */
  hasNext: boolean
}

/** One page of the list of orders. `layouts`: the other ways to read it an Admin approved. */
export function readOrdersPage(source: string, layouts: KbLayout[] = []): KbOrdersPage {
  const html = withoutScripts(source)
  const grid = gridHtml(html)
  if (grid === null) {
    if (/No Orders found\./i.test(textOf(html))) return { orders: [], page: 1, hasNext: false }
    throw changed('there is no list of orders')
  }

  // The pager is a table inside the last row; without it every row is flat.
  const pager = grid.match(/<table\b[\s\S]*<\/table>/i)?.[0] ?? ''
  const rows = [...grid.replace(pager, '').matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(([, row]) =>
    [...row.matchAll(/<(t[hd])\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((cell) => ({ heading: /th/i.test(cell[1]), text: textOf(cell[2]) }))
  )
  const [header, ...body] = rows
  if (pager) body.pop()
  const columns = header?.map(({ text }) => text) ?? []
  const layout = [KNOWN_LAYOUT, ...layouts].find((known) => known.columns.join('|') === columns.join('|'))
  if (!layout) {
    const error = changed('the columns are different')
    const sample = body.slice(0, SAMPLE_ROWS).map((cells) => cells.map(({ text }) => text))
    // Only a whole table can be read another way.
    const whole = columns.length > 0 && sample.length > 0 && sample.every((cells) => cells.length === columns.length)
    throw new KbPortalError(error.code, error.message, whole ? { columns, rows: sample } : undefined)
  }

  const orders = body.map((cells) => {
    if (cells.length !== layout.columns.length) throw changed('a row has other columns')
    const cell = (field: KbField) => cells[layout.fields[field] ?? -1]?.text ?? ''
    const [community, lot, description, type, orderNumber] = [cell('community'), cell('lot'), cell('description'), cell('type'), cell('orderNumber')]
    // Some orders are of the whole community, with no Lot (the model homes), so only what names an order is a must.
    const without = [!/^\d+$/.test(orderNumber) && 'number', !community && 'community', !type && 'type'].filter(Boolean)
    if (without.length > 0) throw changed(`an order has no ${without.join(' nor ')}`)
    return {
      orderNumber, community, lot, description: description || type,
      tract: cell('tract'),
      address: cell('address'),
      amountCents: parseAmountCents(cell('amount')),
      type,
      dateSent: parseDate(cell('dateSent')),
      dateViewed: parseDate(cell('dateViewed')),
      currentSequence: cell('currentSequence'),
      paySequence: cell('paySequence'),
    }
  })
  if (!orders.length) throw changed('the list of orders is empty')

  const page = pager ? Number(textOf(pager.match(/<span\b[^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? '')) : 1
  if (!Number.isInteger(page) || page < 1) throw changed('the page number is not shown')
  return { orders, page, hasNext: decode(pager).includes(`'Page$${page + 1}'`) }
}

// ---------------------------------------------------------------------------------------------------------
// The session

export interface KbPortalOptions {
  fetch?: typeof fetch
  /** Between requests, so the portal is read at a calm pace. */
  pause?: () => Promise<void>
  /** Other ways to read the list of orders, approved by an Admin. */
  layouts?: KbLayout[]
}

interface Answer {
  html: string
  path: string
}

export class KbPortal {
  #cookies = new Map<string, string>()
  #fetch: typeof fetch
  #pause: () => Promise<void>
  #layouts: KbLayout[]

  constructor(options: KbPortalOptions = {}) {
    this.#fetch = options.fetch ?? fetch
    this.#pause = options.pause ?? (() => new Promise((resolve) => setTimeout(resolve, PAUSE_MS)))
    this.#layouts = options.layouts ?? []
  }

  #keepCookies(response: Response) {
    for (const cookie of response.headers.getSetCookie()) {
      const [pair, ...attributes] = cookie.split(';')
      const at = pair.indexOf('=')
      if (at < 1) continue
      const name = pair.slice(0, at).trim()
      const value = pair.slice(at + 1).trim()
      const expires = attributes.map((part) => part.trim()).find((part) => /^expires=/i.test(part))
      const expired = expires ? new Date(expires.slice(8)).getTime() < Date.now() : false
      if (!value || expired) this.#cookies.delete(name)
      else this.#cookies.set(name, value)
    }
  }

  // Redirects are followed by hand: each stop has to be on the closed list too.
  async #send(method: 'GET' | 'POST', path: string, form?: URLSearchParams): Promise<Response> {
    const url = new URL(path, ORIGIN).href
    assertAllowedRequest(method, url, form)
    const headers: Record<string, string> = { Accept: 'text/html' }
    if (this.#cookies.size) headers.Cookie = [...this.#cookies].map(([name, value]) => `${name}=${value}`).join('; ')
    if (form) headers['Content-Type'] = 'application/x-www-form-urlencoded'
    let response: Response
    try {
      response = await this.#fetch(url, {
        method, headers, body: form?.toString(), redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch {
      throw new KbPortalError('PORTAL_UNAVAILABLE', 'The KB Home portal did not answer.')
    }
    this.#keepCookies(response)
    return response
  }

  async #page(method: 'GET' | 'POST', path: string, form?: URLSearchParams): Promise<Answer> {
    const { response, path: at } = await this.#open(method, path, form)
    return { html: await response.text(), path: at }
  }

  async #open(method: 'GET' | 'POST', path: string, form?: URLSearchParams) {
    let response = await this.#send(method, path, form)
    let at = path
    for (let hops = 0; response.status >= 300 && response.status < 400; hops += 1) {
      await response.body?.cancel()
      const location = response.headers.get('location')
      if (!location || hops >= 3) throw changed('it keeps sending to another page')
      const next = new URL(location, new URL(at, ORIGIN))
      if (next.origin === ORIGIN && next.pathname.toLowerCase() === LOGIN_PATH.toLowerCase()) {
        throw new KbPortalError('SESSION_LOST', 'The KB Home portal asked to sign in again.')
      }
      at = next.origin === ORIGIN ? next.pathname + next.search : next.href
      response = await this.#send('GET', at)
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw new KbPortalError('PORTAL_UNAVAILABLE', `The KB Home portal answered with status ${response.status}.`)
    }
    return { response, path: at }
  }

  /** Signs in ONCE. It never tries again by itself, so a wrong password cannot lock the account. */
  async signIn(vendorId: string, password: string) {
    const login = await this.#page('GET', LOGIN_PATH)
    const form = formFields(login.html)
    if (!form.has(USER_FIELD) || !form.has(PASSWORD_FIELD)) throw changed('the sign-in form is different')
    form.set(USER_FIELD, vendorId)
    form.set(PASSWORD_FIELD, password)
    form.set(LOGIN_BUTTON, 'Logon')
    await this.#pause()
    const response = await this.#send('POST', LOGIN_PATH, form)
    await response.body?.cancel()
    if (response.status >= 500) throw new KbPortalError('PORTAL_UNAVAILABLE', `The KB Home portal answered with status ${response.status}.`)
    // A good sign-in sends the browser on to another page; a refused one shows the form again.
    if (response.status < 300 || response.status >= 400) {
      throw new KbPortalError('LOGIN_FAILED', 'The KB Home portal did not accept the Vendor Id and password.')
    }
  }

  /** The search form: the division signed in to, and its communities. */
  async openSearch() {
    await this.#pause()
    const { html } = await this.#page('GET', SEARCH_PATH)
    return { html, division: readDivision(html), communities: readCommunities(html) }
  }

  /** The first page of a search: the orders of a community, or only the one with that number. */
  async #search(communityId: string, types: readonly KbOrderType[], orderNumber = '') {
    // The portal remembers the last search, so every filter is set, and the ones not used are emptied.
    const filters = (page: string) => {
      const form = formFields(page)
      for (const name of [...form.keys()]) {
        if (/\$chk\w+$/.test(name)) form.delete(name)
        else if (name.startsWith(FIELD) && /\$(txt\w+|OrderIssueDate\w+)$/.test(name)) form.set(name, '')
        else if (name.startsWith(FIELD) && /\$ddl(ConstructionRelease|Tract|Lot)$/.test(name)) form.set(name, '--SELECT--')
      }
      for (const type of types) form.set(TYPE_FIELDS[type], 'on')
      form.set(COMMUNITY_FIELD, communityId)
      if (orderNumber) {
        form.set(ORDER_FROM_FIELD, orderNumber)
        form.set(ORDER_TO_FIELD, orderNumber)
      }
      form.set('__EVENTTARGET', '')
      form.set('__EVENTARGUMENT', '')
      return form
    }

    const search = await this.openSearch()
    if (!search.communities.some(({ id }) => id === communityId)) {
      throw new KbPortalError('COMMUNITY_NOT_FOUND', 'The community is not in this KB Home account.')
    }
    const choose = filters(search.html)
    choose.set('__EVENTTARGET', COMMUNITY_FIELD)
    await this.#pause()
    const chosen = await this.#page('POST', SEARCH_PATH, choose)

    const submit = filters(chosen.html)
    submit.set(SEARCH_BUTTON, 'Search')
    await this.#pause()
    const answer = await this.#page('POST', SEARCH_PATH, submit)
    if (answer.path !== RESULTS_PATH) throw changed('the search did not open the list of orders')
    return answer
  }

  /** Every order of one community, all pages. */
  async orders(communityId: string, types: readonly KbOrderType[]): Promise<{ orders: KbOrder[]; pages: number }> {
    let answer = await this.#search(communityId, types)
    let current = readOrdersPage(answer.html, this.#layouts)
    if (current.page !== 1) throw changed('the list did not start on its first page')
    const orders = [...current.orders]
    while (current.hasNext) {
      const next: number = current.page + 1
      if (next > MAX_PAGES) throw changed('the list has too many pages')
      const form = formFields(answer.html)
      form.set('__EVENTTARGET', GRID)
      form.set('__EVENTARGUMENT', `Page$${next}`)
      await this.#pause()
      answer = await this.#page('POST', RESULTS_PATH, form)
      current = readOrdersPage(answer.html, this.#layouts)
      if (current.page !== next) throw changed('it showed another page of the list')
      orders.push(...current.orders)
    }
    if (new Set(orders.map(({ orderNumber }) => orderNumber)).size !== orders.length) throw changed('an order came twice')
    return { orders, pages: current.page }
  }

  /**
   * The PDF of one order, with the order as the list shows it right now. The portal gives the PDF of the session, not of
   * a number, so the caller still has to check that the file names this order (kbOrderPdf.ts).
   */
  async orderPdf(communityId: string, type: KbOrderType, orderNumber: string): Promise<{ order: KbOrder; pdf: Uint8Array }> {
    const list = await this.#search(communityId, [type], orderNumber)
    const { orders, hasNext } = readOrdersPage(list.html, this.#layouts)
    if (orders.length === 0) throw new KbPortalError('ORDER_NOT_FOUND', 'KB Home no longer lists this order.')
    if (orders.length !== 1 || hasNext || orders[0].orderNumber !== orderNumber) throw changed('the search gave another order')
    const boxes = [...withoutScripts(list.html).matchAll(TAG('input'))].map(([tag]) => attributesOf(tag).name ?? '').filter(isRowBox)
    if (boxes.length !== 1 || boxes[0] !== FIRST_ROW_BOX) throw changed('the order cannot be chosen in the list')

    const form = formFields(list.html)
    form.set(FIRST_ROW_BOX, 'on')
    form.set('__EVENTTARGET', VIEW_BUTTON)
    form.set('__EVENTARGUMENT', '')
    await this.#pause()
    const viewer = await this.#page('POST', RESULTS_PATH, form)
    if (!viewer.html.includes(DIALOG_PATH.slice(1))) throw changed('the PDF of the order did not open')
    await this.#pause()
    await this.#page('GET', DIALOG_PATH)
    await this.#pause()
    const { response } = await this.#open('GET', PDF_PATH)
    const pdf = new Uint8Array(await response.arrayBuffer())
    if (pdf.length > MAX_PDF_BYTES) throw changed('the PDF of the order is too large')
    if (new TextDecoder('latin1').decode(pdf.subarray(0, 5)) !== '%PDF-') throw changed('the order did not come as a PDF')
    return { order: orders[0], pdf }
  }
}
