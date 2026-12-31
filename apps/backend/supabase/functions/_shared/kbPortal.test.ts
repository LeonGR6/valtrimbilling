import { assertEquals, assertRejects, assertThrows } from '@std/assert'
import { assertAllowedRequest, KbPortal, KbPortalError, parseAmountCents, readOrdersPage } from './kbPortal.ts'

// A stand-in of the portal with invented orders. It answers like the real one: hidden state that changes on
// every page, a redirect after the sign-in and the search, ten columns of links, and a pager inside the grid.

const F = 'ctl00$KBTPOContent$'
const GRID = `${F}OrderDetailsGrid`
const HEADINGS = ['Select', 'Community', 'Lot', 'Tract', 'Address', 'Description', 'Amount', 'Type', 'Order #', 'Date Sent', 'Date Viewed', 'Cur Seq', 'Pay Seq', '&nbsp;']

const link = (row: number, name: string, text: string) =>
  `<a id="KBTPOContent_OrderDetailsGrid_${name}_${row}" href="javascript:__doPostBack('${GRID}$ctl0${row + 2}$${name}','')">${text}</a>`

const row = (index: number, order: string, amount = '$1,042.00', lot = '024') =>
  `<tr class="kbItemGridLines">
    <td align="center"><input type="checkbox" name="${GRID}$ctl0${index + 2}$SelectCheck"></td>
    <td><span>Sample &amp; Oaks</span></td><td>${link(index, 'LotLinkButton', lot)}</td><td><span>33725 </span></td>
    <td>${link(index, 'AddressLinkButton', '100 Sample Way')}</td><td>Trim Carpentry Labor Draw 2</td>
    <td>${link(index, 'AmountLinkButton', amount)}</td><td>Work Order</td><td><span>${order}</span></td>
    <td><span>07/21/26</span></td><td><span></span></td><td>990</td><td>500</td>
    <td>${link(index, 'RequestChangeButton', 'Request Change')}</td></tr>`

const pager = (page: number, pages: number) =>
  `<tr><td colspan="14"><table><tr>${
    Array.from({ length: pages }, (_, at) => at + 1 === page
      ? `<td><span>${page}</span></td>`
      : `<td><a href="javascript:__doPostBack(&#39;${GRID}&#39;,&#39;Page$${at + 1}&#39;)">${at + 1}</a></td>`).join('')
  }</tr></table></td></tr>`

const grid = (rows: string, headings = HEADINGS) =>
  `<table class="kbGrid" id="KBTPOContent_OrderDetailsGrid"><tr class="kbGridHeader">${headings.map((text) => `<th scope="col">${text}</th>`).join('')}</tr>${rows}</table>`

const page = (state: string, inside: string, division = 'Inland Empire - 3022') =>
  `<html><body><script>var a = '<input name="fake" value="1">'</script><form method="post">
    <input type="hidden" name="__EVENTTARGET" value=""><input type="hidden" name="__EVENTARGUMENT" value="">
    <input type="hidden" name="__VIEWSTATE" value="${state}">
    <span id="CompanyLabel_dropWrapper"><span id="CompanyLabel" onmouseover="this.style.color='black';">${division} </span></span>
    ${inside}</form></body></html>`

const searchForm = (state: string) => page(state, `
  <input type="checkbox" name="${F}chkWorkOrder"><input type="checkbox" name="${F}chkFieldPurchaseOrder" checked="checked">
  <input type="checkbox" name="${F}chkNotYetViewed" checked="checked">
  <select name="${F}ddlProjects"><option value="--SELECT--">--Select--</option><option selected="selected" value="7">Other - 001</option><option value="18">Sample &amp; Oaks - 177</option></select>
  <select name="${F}ddlLot"><option selected="selected">024</option></select><select name="${F}ddlTract"></select>
  <input type="text" name="${F}txtOrderNoFrom" value="1"><input type="text" name="${F}txtOrderNoTo" value="2">
  <input type="submit" name="${F}btnSearch" value="Search"><input type="submit" name="${F}btnClear" value="Clear">`)

function fakePortal({ results = [grid(row(0, '101') + row(1, '102') + pager(1, 2)), grid(row(0, '103', '($5.10)') + pager(2, 2))], pdf = '%PDF-1.4 sample' } = {}) {
  const sent: { method: string; path: string; form: URLSearchParams; cookie: string }[] = []
  let signedIn = false
  const html = (text: string, headers: Record<string, string> = {}) => new Response(text, { headers })
  const to = (location: string, cookie = '') => new Response(null, { status: 302, headers: { location, ...(cookie ? { 'set-cookie': cookie } : {}) } })
  const fetch = (url: string | URL | Request, init?: RequestInit) => {
    const target = new URL(String(url))
    const path = target.pathname + target.search
    const form = new URLSearchParams(String(init?.body ?? ''))
    const cookie = new Headers(init?.headers).get('cookie') ?? ''
    sent.push({ method: init?.method ?? 'GET', path, form, cookie })
    const answer = () => {
      if (path === '/Login.aspx') {
        const login = page('s-login', `<input name="${F}loginKBTPO$UserName" type="text"><input name="${F}loginKBTPO$Password" type="password"><input type="submit" name="${F}loginKBTPO$LoginButton" value="Logon">`)
        if (init?.method !== 'POST') return html(login, { 'set-cookie': 'visit=1; path=/' })
        signedIn = form.get(`${F}loginKBTPO$Password`) === 'right & ready'
        return signedIn ? to('/Default.aspx', 'auth=abc=; path=/; HttpOnly') : html(login)
      }
      if (!signedIn || !cookie.includes('auth=abc=')) return to('/Login.aspx?ReturnUrl=%2f')
      if (path === '/OrderSearch.aspx?ID=O') {
        if (form.has(`${F}btnSearch`)) return to('/OrderDetails.aspx?ID=O')
        return html(searchForm(init?.method === 'POST' ? 's-chosen' : 's-search'))
      }
      if (path === '/DocumentDialog.aspx') return html('<iframe id="contentFrame" src="PDFViewer.aspx"></iframe>')
      if (path === '/PDFViewer.aspx') return html(pdf)
      if (form.get('__EVENTTARGET') === `${F}btnViewSelected`) return html(page('s-viewer', '<iframe id="KBTPOContent_documentFrame" src="DocumentDialog.aspx"></iframe>'))
      const at = Number(form.get('__EVENTARGUMENT')?.replace('Page$', '') || 1)
      return html(page(`s-page-${at}`, results[at - 1]))
    }
    return Promise.resolve(answer())
  }
  return { sent, portal: new KbPortal({ fetch: fetch as typeof globalThis.fetch, pause: () => Promise.resolve() }) }
}

const codeOf = async (run: () => Promise<unknown>) => (await assertRejects(run, KbPortalError)).code

Deno.test('reads every page of a community and nothing else', async () => {
  const { portal, sent } = fakePortal()
  await portal.signIn('vendor', 'right & ready')
  const search = await portal.openSearch()
  assertEquals(search.division, { name: 'Inland Empire', code: '3022' })
  assertEquals(search.communities, [{ id: '7', name: 'Other - 001' }, { id: '18', name: 'Sample & Oaks - 177' }])

  const { orders, pages } = await portal.orders('18', ['Work Order'])
  assertEquals(pages, 2)
  assertEquals(orders.map(({ orderNumber, amountCents }) => [orderNumber, amountCents]), [['101', 104200], ['102', 104200], ['103', -510]])
  assertEquals(orders[0], {
    orderNumber: '101', community: 'Sample & Oaks', lot: '024', tract: '33725', address: '100 Sample Way',
    description: 'Trim Carpentry Labor Draw 2', amountCents: 104200, type: 'Work Order', dateSent: '2026-07-21',
    dateViewed: null, currentSequence: '990', paySequence: '500',
  })
  assertEquals(sent.map(({ method, path }) => `${method} ${path}`), [
    'GET /Login.aspx', 'POST /Login.aspx', 'GET /OrderSearch.aspx?ID=O', 'GET /OrderSearch.aspx?ID=O',
    'POST /OrderSearch.aspx?ID=O', 'POST /OrderSearch.aspx?ID=O', 'GET /OrderDetails.aspx?ID=O', 'POST /OrderDetails.aspx?ID=O',
  ])
})

Deno.test('the search starts clean of what the portal remembered', async () => {
  const { portal, sent } = fakePortal()
  await portal.signIn('vendor', 'right & ready')
  await portal.orders('18', ['Work Order'])
  const search = sent.find(({ form }) => form.has(`${F}btnSearch`))!.form
  assertEquals(search.get('__VIEWSTATE'), 's-chosen')
  assertEquals(search.get(`${F}chkWorkOrder`), 'on')
  assertEquals(search.has(`${F}chkFieldPurchaseOrder`), false)
  assertEquals(search.has(`${F}chkNotYetViewed`), false)
  assertEquals(search.get(`${F}ddlProjects`), '18')
  assertEquals(search.get(`${F}ddlLot`), '--SELECT--')
  assertEquals(search.get(`${F}txtOrderNoFrom`), '')
  assertEquals(search.has(`${F}btnClear`), false)
  assertEquals(search.has('fake'), false)
})

Deno.test('a refused password is tried once', async () => {
  const { portal, sent } = fakePortal()
  const error = await assertRejects(() => portal.signIn('vendor', 'wrong-one'), KbPortalError)
  assertEquals(error.code, 'LOGIN_FAILED')
  assertEquals(error.message.includes('wrong-one'), false)
  assertEquals(sent.filter(({ method }) => method === 'POST').length, 1)
})

Deno.test('without a session the read stops', async () => {
  assertEquals(await codeOf(() => fakePortal().portal.openSearch()), 'SESSION_LOST')
})

Deno.test('a page that is not as expected stops the read', async () => {
  const bad = [
    grid(row(0, '101'), HEADINGS.map((text) => text === 'Amount' ? 'Total' : text)),
    grid(row(0, '101', '$1.042,00')),
    grid(row(0, '101') + row(1, '101')),
    grid(row(0, '')),
    '<p>Something else</p>',
  ]
  for (const result of bad) {
    const { portal } = fakePortal({ results: [result] })
    await portal.signIn('vendor', 'right & ready')
    assertEquals(await codeOf(() => portal.orders('18', ['Work Order'])), 'PORTAL_CHANGED')
  }
})

Deno.test('an order of the whole community has no Lot, and one without its number is refused', () => {
  const [order] = readOrdersPage(grid(row(0, '101', '$5.00', '').replace('Trim Carpentry Labor Draw 2', ''))).orders
  assertEquals([order.lot, order.description, order.amountCents], ['', 'Work Order', 500])
  assertEquals(assertThrows(() => readOrdersPage(grid(row(0, ''))), KbPortalError).message, 'The KB Home page is not as expected: an order has no number.')
})

Deno.test('a community of another account is not searched', async () => {
  const { portal } = fakePortal()
  await portal.signIn('vendor', 'right & ready')
  assertEquals(await codeOf(() => portal.orders('99', ['Work Order'])), 'COMMUNITY_NOT_FOUND')
})

Deno.test('a search without orders is an empty list', () => {
  assertEquals(readOrdersPage('<div>No Orders found. Please refine your search criteria.</div>'), { orders: [], page: 1, hasNext: false })
})

Deno.test('amounts keep their cents and their sign', () => {
  assertEquals(['$4,323.20', '($1,264.40)', '$0.00', '-$5.00', '$115.00'].map(parseAmountCents), [432320, -126440, 0, -500, 11500])
  for (const text of ['', '$1,04.00', '$12', '($5.00', 'N/A']) assertThrows(() => parseAmountCents(text), KbPortalError)
})

const confirmation = `<input type="hidden" name="${F}txtPDFViewerConfirmation" value="false">`

Deno.test('the PDF of one order is asked for alone, and never confirmed to KB Home', async () => {
  const { portal, sent } = fakePortal({ results: [confirmation + grid(row(0, '101'))] })
  await portal.signIn('vendor', 'right & ready')
  const { order, pdf } = await portal.orderPdf('18', 'Work Order', '101')
  assertEquals([order.orderNumber, order.amountCents, new TextDecoder().decode(pdf)], ['101', 104200, '%PDF-1.4 sample'])
  assertEquals(sent.slice(2).map(({ method, path }) => `${method} ${path}`), [
    'GET /OrderSearch.aspx?ID=O', 'POST /OrderSearch.aspx?ID=O', 'POST /OrderSearch.aspx?ID=O', 'GET /OrderDetails.aspx?ID=O',
    'POST /OrderDetails.aspx?ID=O', 'GET /DocumentDialog.aspx', 'GET /PDFViewer.aspx',
  ])
  const search = sent.find(({ form }) => form.has(`${F}btnSearch`))!.form
  assertEquals([search.get(`${F}txtOrderNoFrom`), search.get(`${F}txtOrderNoTo`)], ['101', '101'])
  const view = sent.find(({ form }) => form.get('__EVENTTARGET') === `${F}btnViewSelected`)!.form
  assertEquals([view.get(`${GRID}$ctl02$SelectCheck`), view.get(`${F}txtPDFViewerConfirmation`)], ['on', 'false'])
})

Deno.test('an order that is not alone in the search, or a file that is no PDF, is not taken', async () => {
  const cases: [Parameters<typeof fakePortal>[0], string][] = [
    [{ results: ['<div>No Orders found.</div>'] }, 'ORDER_NOT_FOUND'],
    [{ results: [grid(row(0, '102'))] }, 'PORTAL_CHANGED'],
    [{ results: [grid(row(0, '101') + row(1, '102'))] }, 'PORTAL_CHANGED'],
    [{ results: [grid(row(0, '101'))], pdf: '<html>Try later</html>' }, 'PORTAL_CHANGED'],
  ]
  for (const [options, code] of cases) {
    const { portal, sent } = fakePortal(options)
    await portal.signIn('vendor', 'right & ready')
    assertEquals(await codeOf(() => portal.orderPdf('18', 'Work Order', '101')), code)
    assertEquals(sent.some(({ path }) => path === '/PDFViewer.aspx'), Boolean(options!.pdf))
  }
})

Deno.test('Request Change, confirming an order and every other action are refused', () => {
  const results = 'https://www.kbtradepartners.com/OrderDetails.aspx?ID=O'
  const search = 'https://www.kbtradepartners.com/OrderSearch.aspx?ID=O'
  const press = (target: string, argument = '', more: Record<string, string> = {}) =>
    new URLSearchParams({ __EVENTTARGET: target, __EVENTARGUMENT: argument, ...more })

  assertAllowedRequest('POST', results, press(GRID, 'Page$2'))
  assertAllowedRequest('POST', search, press(`${F}ddlProjects`))
  const box = { [`${GRID}$ctl02$SelectCheck`]: 'on' }
  assertAllowedRequest('POST', results, press(`${F}btnViewSelected`, '', box))
  assertAllowedRequest('POST', results, press(`${F}btnViewSelected`, '', { ...box, [`${F}txtPDFViewerConfirmation`]: 'false' }))

  const refused: [string, string, URLSearchParams?][] = [
    ['POST', results, press(`${GRID}$ctl02$RequestChangeButton`)],
    ['POST', results, press(`${GRID}$ctl02$LotLinkButton`)],
    ['POST', results, press(`${GRID}$ctl02$AmountLinkButton`)],
    ['POST', results, press(`${GRID}$ctl02$AddressLinkButton`)],
    ['POST', results, press(GRID, 'Select$1')],
    ['POST', results, press(GRID, 'Page$2', { [`${GRID}$ctl02$SelectCheck`]: 'on' })],
    ['POST', results, press(GRID, 'Page$2', { [`${GRID}$ctl02$RequestChangeButton`]: 'x' })],
    ['POST', results, press('', '', { [`${F}btnViewSelected`]: 'View Selected' })],
    ['POST', results, press(`${F}btnViewSelected`)],
    ['POST', results, press(`${F}btnViewSelected`, '', { ...box, [`${GRID}$ctl03$SelectCheck`]: 'on' })],
    ['POST', results, press(`${F}btnViewSelected`, '', { ...box, [`${GRID}$ctl02$RequestChangeButton`]: 'x' })],
    ['POST', results, press(`${F}btnViewSelected`, '', { ...box, [`${F}txtPDFViewerConfirmation`]: 'true' })],
    ['POST', results, press('', '', { [`${F}txtPDFViewerConfirmation`]: 'true' })],
    ['POST', results, press(`${F}btnCloseDocument`)],
    ['POST', results, press('', '', { [`${F}btnCloseDocument`]: 'Close Document' })],
    ['POST', results, press(`${F}btnSelectAll`)],
    ['POST', search, press(`${F}btnViewSelected`, '', box)],
    ['GET', 'https://www.kbtradepartners.com/OrderPymtDeductions.aspx?ID=O'],
    ['POST', results, press('')],
    ['POST', search, press('', '', { [`${F}btnClear`]: 'Clear' })],
    ['POST', search, press('ctl00$LoginStatusKBTPO$ctl00')],
    ['GET', 'https://www.kbtradepartners.com/PaymentRequest.aspx'],
    ['GET', 'http://www.kbtradepartners.com/Login.aspx'],
    ['GET', 'https://example.com/Login.aspx'],
    ['DELETE', results],
  ]
  for (const [method, url, form] of refused) {
    assertEquals(assertThrows(() => assertAllowedRequest(method, url, form), KbPortalError).code, 'NOT_ALLOWED')
  }
})

Deno.test('a list with other columns is refused with a sample, and read once its columns are approved', () => {
  const headings = ['Order No.', 'Subdivision', 'Homesite', 'Details', 'Total', 'Kind', 'Issued', 'Pay', 'Address']
  const cells = ['101', 'Sample Oaks', '024', 'Trim Carpentry Labor Draw 2', '$1,042.00', 'Work Order', '07/21/26', '500', '100 Sample Way']
  const source = grid(`<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`, headings)
  const error = assertThrows(() => readOrdersPage(source), KbPortalError)
  assertEquals([error.code, error.sample], ['PORTAL_CHANGED', { columns: headings, rows: [cells] }])

  const fields = { orderNumber: 0, community: 1, lot: 2, description: 3, amount: 4, type: 5, dateSent: 6, paySequence: 7, address: 8 }
  assertEquals(readOrdersPage(source, [{ columns: headings, fields }]).orders, [{
    orderNumber: '101', community: 'Sample Oaks', lot: '024', tract: '', address: '100 Sample Way', description: 'Trim Carpentry Labor Draw 2',
    amountCents: 104200, type: 'Work Order', dateSent: '2026-07-21', dateViewed: null, currentSequence: '', paySequence: '500',
  }])
  // Headings approved in another order do not open this list.
  assertThrows(() => readOrdersPage(source, [{ columns: [...headings].reverse(), fields }]), KbPortalError)
})
