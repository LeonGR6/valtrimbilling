// One part of a read of the KB Home portal: sign in once, save the list of communities, then read the ones the
// database asks for, one by one, until they are done or the time of this part is over. The rest is left for the
// next part (an Edge Function has little CPU time, so the whole portal is never read in one go).
//
// A community is saved only when all its pages were read. One that fails keeps its orders as they were.

import { type KbCommunity, type KbOrder, type KbOrderType, type KbPageSample, KbPortalError } from './kbPortal.ts'

export const ORDER_TYPES: readonly KbOrderType[] = ['Work Order', 'Field PO', 'Customer Service']

// Well under the 10 minutes after which the database takes a read for dead.
const PART_MS = 100_000
const PART_PAGES = 80
// In a row with none read before, or with other columns: then it is the page that changed, not some odd communities.
const FAILURES_IN_A_ROW = 3

export interface PortalReader {
  signIn(vendorId: string, password: string): Promise<void>
  openSearch(): Promise<{ division: { code: string }; communities: KbCommunity[] }>
  orders(communityId: string, types: readonly KbOrderType[]): Promise<{ orders: KbOrder[]; pages: number }>
}

export interface ReadStore {
  /** Saves the list and answers the communities this run has to read, in order. */
  saveCommunities(communities: KbCommunity[]): Promise<KbCommunity[]>
  saveOrders(communityId: string, orders: KbOrder[]): Promise<void>
  failCommunity(communityId: string, code: string, message: string): Promise<void>
  /** Keeps a list that came with other columns, to propose how to read it. */
  saveSample(sample: KbPageSample): Promise<void>
}

/** The database refused the orders of a community with a reason a person can read. */
export class RefusedOrders extends Error {}

// Failures of one community; any other one ends the part.
const ofOneCommunity = (error: unknown) =>
  error instanceof RefusedOrders ||
  (error instanceof KbPortalError && (error.code === 'PORTAL_CHANGED' || error.code === 'COMMUNITY_NOT_FOUND'))

export async function readPart(
  portal: PortalReader,
  store: ReadStore,
  account: { division: string; vendorId: string; password: string },
  now: () => number = Date.now,
) {
  const startedAt = now()
  await portal.signIn(account.vendorId, account.password)
  const search = await portal.openSearch()
  if (search.division.code !== account.division) {
    throw new KbPortalError('WRONG_DIVISION', `The saved sign-in opens division ${search.division.code}, not ${account.division}.`)
  }

  const due = await store.saveCommunities(search.communities)
  let pages = 0
  let inARow = 0
  let otherColumns = false
  let read = 0
  for (const community of due) {
    if (now() - startedAt >= PART_MS || pages >= PART_PAGES) break
    try {
      const result = await portal.orders(community.id, ORDER_TYPES)
      pages += result.pages
      await store.saveOrders(community.id, result.orders)
      read += 1
      inARow = 0
      otherColumns = false
    } catch (error) {
      if (!ofOneCommunity(error)) throw error
      const message = (error as Error).message
      await store.failCommunity(community.id, error instanceof KbPortalError ? error.code : 'NOT_SAVED', message)
      if (error instanceof KbPortalError && error.sample) await store.saveSample(error.sample)
      inARow += 1
      otherColumns ||= error instanceof KbPortalError && Boolean(error.sample)
      if (inARow >= FAILURES_IN_A_ROW && error instanceof KbPortalError && (read === 0 || otherColumns)) throw error
    }
  }
  return { read, pages, due: due.length }
}
