import assert from 'node:assert/strict'
import test from 'node:test'

import { TOASTS_AT_ONCE, TOAST_MS, addToast, durationOf, splitToasts, staysOpen, toToast } from '../src/components/common/Toasts/toastQueue.js'

const many = (count, severity = 'success') => Array.from({ length: count }, (_, index) => ({ id: `${severity}${index}`, severity }))

test('a notice stays at least five seconds', () => assert.ok(TOAST_MS >= 5000))

test('with more notices than fit, the others wait and all of them are seen', () => {
  let left = many(12)
  const seen = []
  while (left.length > 0) {
    const { shown, waiting } = splitToasts(left)
    assert.equal(waiting, left.length - shown.length)
    assert.ok(shown.length <= TOASTS_AT_ONCE)
    seen.push(...shown.map((toast) => toast.id))
    left = left.filter((toast) => !shown.includes(toast))
  }
  assert.deepEqual(seen, many(12).map((toast) => toast.id))
})

test('errors stay on screen without taking the place of the others', () => {
  const { shown, waiting } = splitToasts([...many(6, 'error'), ...many(6)])
  assert.deepEqual([shown.length, waiting], [11, 1])
})

test('a page says a text, or a message with its tone; nothing to say is no notice', () => {
  assert.deepEqual(toToast('Saved.'), { severity: 'success', text: 'Saved.' })
  assert.deepEqual(toToast('It failed.', 'error'), { severity: 'error', text: 'It failed.' })
  assert.deepEqual(toToast({ severity: 'warning', message: 'Check it.' }), { severity: 'warning', text: 'Check it.' })
  for (const nothing of [null, undefined, '', { severity: 'success', message: '' }]) assert.equal(toToast(nothing), null)
})

test('a warning stays unless its page says otherwise, and one with a button gives more time', () => {
  assert.equal(staysOpen({ severity: 'warning' }), true)
  assert.equal(staysOpen({ severity: 'warning', persist: false }), false)
  assert.equal(staysOpen({ severity: 'success', persist: true }), true)
  assert.ok(durationOf({ severity: 'success', action: {} }) > durationOf({ severity: 'success' }))
})

test('the same error twice is one; the same success twice is two', () => {
  const error = { severity: 'error', text: 'No connection.' }
  assert.deepEqual(addToast([{ id: 1, ...error }], { id: 2, ...error }).map((toast) => toast.id), [2])
  const saved = { severity: 'success', text: 'Saved.' }
  assert.equal(addToast([{ id: 1, ...saved }], { id: 2, ...saved }).length, 2)
})
