import test from 'node:test'
import assert from 'node:assert/strict'
import { deactivationBlockText, toTechnicianCommitments } from '../src/features/customer-service/utils/technicianCommitments.js'

test('the message says what stops deactivating a technician, and nothing when nothing does (D1)', () => {
  assert.equal(deactivationBlockText('Jorge Test', 0), '')
  assert.equal(deactivationBlockText('Jorge Test', undefined), '')
  assert.equal(deactivationBlockText('Jorge Test', 1),
    "Jorge Test can't be deactivated yet: 1 upcoming visit is assigned to them. Move it to another technician in the Calendar first.")
  assert.equal(deactivationBlockText('Jorge Test', 4),
    "Jorge Test can't be deactivated yet: 4 upcoming visits are assigned to them. Move them to another technician in the Calendar first.")
})

test('visits and offered days read with their folio, day and time in California', () => {
  const { visits, offeredDays } = toTechnicianCommitments({
    visits: [{ id: 7, window_starts_at: '2026-12-23T16:00:00Z', request: { folio: 'CS-9001' } }],
    offeredDays: [{ option_id: 3, folio: 'CS-9002', window_starts_at: '2026-12-29T18:00:00Z' }],
  })
  assert.deepEqual(visits, [{ key: 'visit-7', text: 'CS-9001 · Wed, Dec 23, 8:00 AM' }])
  assert.deepEqual(offeredDays, [{ key: 'day-3', text: 'CS-9002 · Tue, Dec 29, 10:00 AM' }])
  assert.deepEqual(toTechnicianCommitments(), { visits: [], offeredDays: [] })
})
