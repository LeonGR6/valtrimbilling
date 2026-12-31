import test from 'node:test'
import assert from 'node:assert/strict'
import { loadScheduleRevision } from '../src/features/customer-service/services/customerServiceScheduleRevision.js'

// A fake client: each table answers its latest updated_at and its row count.
const fakeClient = (tables, calls = []) => ({
  from: (table) => {
    const chain = {
      select: (...args) => { calls.push([table, 'select', ...args]); return chain },
      order: (...args) => { calls.push([table, 'order', ...args]); return chain },
      limit: (...args) => { calls.push([table, 'limit', ...args]); return chain },
      then: (resolve) => resolve(tables[table]),
    }
    return chain
  },
})
const latest = (count, updatedAt) => ({ data: updatedAt ? [{ updated_at: updatedAt }] : [], count, error: null })

test('the schedule check reads only the latest change of the visits and the proposals (plan v2 step 1.9)', async () => {
  const calls = []
  const revision = await loadScheduleRevision(fakeClient({
    service_appointments: latest(41, '2026-12-03T17:05:12+00:00'),
    service_proposals: latest(18, '2026-12-03T16:40:00+00:00'),
  }, calls))
  assert.equal(revision, '41:2026-12-03T17:05:12+00:00|18:2026-12-03T16:40:00+00:00')
  // One row and a count per table, never the schedule itself.
  assert.deepEqual(calls.filter(([table]) => table === 'service_appointments').map(([, ...rest]) => rest), [
    ['select', 'updated_at', { count: 'exact' }],
    ['order', 'updated_at', { ascending: false }],
    ['limit', 1],
  ])
})

test('another coordinator\'s visit, a held day or a removed row changes the schedule check', async () => {
  const before = { service_appointments: latest(41, '2026-12-03T17:05:12+00:00'), service_proposals: latest(18, '2026-12-03T16:40:00+00:00') }
  const first = await loadScheduleRevision(fakeClient(before))
  assert.equal(await loadScheduleRevision(fakeClient(before)), first, 'Nothing changed: no reload')
  // A visit registered or moved.
  assert.notEqual(await loadScheduleRevision(fakeClient({ ...before,
    service_appointments: latest(42, '2026-12-03T17:20:00+00:00') })), first)
  // A proposal sent, answered or closed: its days are held or released.
  assert.notEqual(await loadScheduleRevision(fakeClient({ ...before,
    service_proposals: latest(18, '2026-12-03T17:21:00+00:00') })), first)
  // A row removed: the latest change stays, the count does not.
  assert.notEqual(await loadScheduleRevision(fakeClient({ ...before,
    service_proposals: latest(17, '2026-12-03T16:40:00+00:00') })), first)
  // No proposals yet.
  assert.equal(await loadScheduleRevision(fakeClient({ ...before, service_proposals: latest(0, null) })),
    '41:2026-12-03T17:05:12+00:00|0:')
})

test('a failed schedule check is reported, so the last schedule stays', async () => {
  const failure = { message: 'permission denied' }
  await assert.rejects(loadScheduleRevision(fakeClient({
    service_appointments: latest(41, '2026-12-03T17:05:12+00:00'),
    service_proposals: { data: null, count: null, error: failure },
  })), (error) => error === failure)
})
