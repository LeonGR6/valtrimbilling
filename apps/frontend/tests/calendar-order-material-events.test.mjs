import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isMissingOrderMaterialEvent,
  isOrderMaterialEvent,
  missingOrderMaterialEvents,
} from '../src/features/calendar/utils/orderMaterialEvents.js'

function event(id, start, props = {}) {
  return {
    id,
    start,
    extendedProps: { activityType: 'EXT', orderMaterial: true, variant: 'base', jobCode: '100', ...props },
  }
}

test('only the EXT events with Order material checked are kept, whatever their color', () => {
  assert.equal(isOrderMaterialEvent(event('a', '2026-12-01')), true)
  assert.equal(isOrderMaterialEvent(event('b', '2026-12-01', { variant: 'install-only' })), true)
  assert.equal(isOrderMaterialEvent(event('c', '2026-12-01', { orderMaterial: false })), false)
  assert.equal(isOrderMaterialEvent(event('d', '2026-12-01', { activityType: 'DM' })), false)
  assert.equal(isOrderMaterialEvent(event('e', '2026-12-01', { activityType: 'CHANGE_ORDER' })), false)
})

test('an EXT event without Order material is missing; checked or other types are not', () => {
  assert.equal(isMissingOrderMaterialEvent(event('a', '2026-12-01', { orderMaterial: false })), true)
  assert.equal(isMissingOrderMaterialEvent(event('b', '2026-12-01')), false)
  assert.equal(isMissingOrderMaterialEvent(event('c', '2026-12-01', { activityType: 'DM', orderMaterial: false })), false)
})

test('one list of the missing ones, the oldest first, past and future together, then by Job', () => {
  const missing = missingOrderMaterialEvents([
    event('late', '2027-01-10', { orderMaterial: false }),
    event('old', '2026-03-01', { orderMaterial: false }),
    event('same-b', '2026-11-25', { orderMaterial: false, jobCode: '1295' }),
    event('same-a', '2026-11-25', { orderMaterial: false, jobCode: '101' }),
    event('checked', '2026-01-01'),
    event('dm', '2026-01-02', { activityType: 'DM', orderMaterial: false }),
    event('no-date', '', { orderMaterial: false }),
  ])
  assert.deepEqual(missing.map((item) => item.id), ['old', 'same-a', 'same-b', 'late'])
})

test('no events gives an empty list', () => {
  assert.deepEqual(missingOrderMaterialEvents(undefined), [])
})
