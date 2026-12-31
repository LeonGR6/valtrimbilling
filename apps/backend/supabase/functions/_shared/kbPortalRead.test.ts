import { assertEquals, assertRejects } from '@std/assert'
import { type KbOrder, KbPortalError } from './kbPortal.ts'
import { type PortalReader, readPart, type ReadStore, RefusedOrders } from './kbPortalRead.ts'

const ACCOUNT = { division: '3022', vendorId: 'sample', password: 'sample' }

function setUp(options: {
  due: string[]
  orders?: (id: string) => { orders: KbOrder[]; pages: number }
  save?: (id: string) => void
  division?: string
}) {
  const log: string[] = []
  const portal: PortalReader = {
    signIn: () => Promise.resolve(void log.push('sign in')),
    openSearch: () => Promise.resolve({ division: { code: options.division ?? '3022' }, communities: [{ id: '1', name: 'Sample' }] }),
    orders: (id, types) => {
      log.push(`read ${id} ${types.length}`)
      return Promise.resolve().then(() => options.orders?.(id) ?? { orders: [], pages: 1 })
    },
  }
  const store: ReadStore = {
    saveCommunities: () => Promise.resolve(options.due.map((id) => ({ id, name: `Sample ${id}` }))),
    saveOrders: (id) => Promise.resolve().then(() => (options.save?.(id), void log.push(`save ${id}`))),
    failCommunity: (id, code) => Promise.resolve(void log.push(`fail ${id} ${code}`)),
    saveSample: ({ columns }) => Promise.resolve(void log.push(`sample ${columns.join(',')}`)),
  }
  return { log, portal, store }
}

Deno.test('signs in once and reads every type of order of each community that is due', async () => {
  const { log, portal, store } = setUp({ due: ['1', '2'] })
  assertEquals(await readPart(portal, store, ACCOUNT), { read: 2, pages: 2, due: 2 })
  assertEquals(log, ['sign in', 'read 1 3', 'save 1', 'read 2 3', 'save 2'])
})

Deno.test('stops when the time or the pages of the part are over, and leaves the rest', async () => {
  const slow = setUp({ due: ['1', '2', '3'] })
  let clock = 0
  assertEquals((await readPart(slow.portal, slow.store, ACCOUNT, () => (clock += 40_000))).read, 2)
  const long = setUp({ due: ['1', '2'], orders: () => ({ orders: [], pages: 90 }) })
  assertEquals((await readPart(long.portal, long.store, ACCOUNT)).read, 1)
})

Deno.test('one odd community does not stop the others, and is never saved half read', async () => {
  const { log, portal, store } = setUp({
    due: ['1', '2', '3'],
    orders: (id) => {
      if (id === '1') throw new KbPortalError('PORTAL_CHANGED', 'odd')
      return { orders: [], pages: 1 }
    },
    save: (id) => {
      if (id === '2') throw new RefusedOrders('too many gone')
    },
  })
  assertEquals((await readPart(portal, store, ACCOUNT)).read, 1)
  assertEquals(log.filter((line) => /save|fail/.test(line)), ['fail 1 PORTAL_CHANGED', 'fail 2 NOT_SAVED', 'save 3'])
})

Deno.test('a list with other columns is kept to propose how to read it', async () => {
  const { log, portal, store } = setUp({
    due: ['1'],
    orders: () => {
      throw new KbPortalError('PORTAL_CHANGED', 'odd', { columns: ['Order', 'Total'], rows: [['1', '$2.00']] })
    },
  })
  await readPart(portal, store, ACCOUNT)
  assertEquals(log.slice(-2), ['fail 1 PORTAL_CHANGED', 'sample Order,Total'])
})

Deno.test('three odd communities in a row mean the page changed', async () => {
  const { log, portal, store } = setUp({
    due: ['1', '2', '3', '4'],
    orders: () => {
      throw new KbPortalError('PORTAL_CHANGED', 'odd')
    },
  })
  assertEquals((await assertRejects(() => readPart(portal, store, ACCOUNT), KbPortalError)).code, 'PORTAL_CHANGED')
  assertEquals(log.includes('read 4 3'), false)
})

Deno.test('some odd communities after good ones do not stop the rest, unless the columns are others', async () => {
  const odd = (sample?: { columns: string[]; rows: string[][] }) => setUp({
    due: ['1', '2', '3', '4', '5'],
    orders: (id: string) => {
      if (id === '1' || id === '5') return { orders: [], pages: 1 }
      throw new KbPortalError('PORTAL_CHANGED', 'odd', sample)
    },
  })
  const some = odd()
  assertEquals((await readPart(some.portal, some.store, ACCOUNT)).read, 2)
  assertEquals(some.log.filter((line) => line.startsWith('fail')).length, 3)
  const page = odd({ columns: ['Order'], rows: [['1']] })
  assertEquals((await assertRejects(() => readPart(page.portal, page.store, ACCOUNT), KbPortalError)).code, 'PORTAL_CHANGED')
})

Deno.test('losing the session, or the sign-in of another division, ends the part at once', async () => {
  const lost = setUp({
    due: ['1', '2'],
    orders: () => {
      throw new KbPortalError('SESSION_LOST', 'lost')
    },
  })
  assertEquals((await assertRejects(() => readPart(lost.portal, lost.store, ACCOUNT), KbPortalError)).code, 'SESSION_LOST')
  assertEquals(lost.log, ['sign in', 'read 1 3'])
  const other = setUp({ due: ['1'], division: '3020' })
  assertEquals((await assertRejects(() => readPart(other.portal, other.store, ACCOUNT), KbPortalError)).code, 'WRONG_DIVISION')
  assertEquals(other.log, ['sign in'])
})
