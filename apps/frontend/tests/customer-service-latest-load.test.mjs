import test from 'node:test'
import assert from 'node:assert/strict'
import { createLatestLoad } from '../src/features/customer-service/utils/latestLoad.js'

const deferred = () => {
  const entry = {}
  entry.promise = new Promise((resolve, reject) => Object.assign(entry, { resolve, reject }))
  return entry
}

test('an older load that answers late never covers a newer one (22 Dec 2026)', async () => {
  const load = createLatestLoad()
  const shown = []
  const start = (answer) => load({
    read: () => answer.promise, onLoaded: (data) => shown.push(data), onError: (error) => shown.push(error.message),
  })
  const [older, newer] = [deferred(), deferred()]
  const first = start(older)
  const second = start(newer)
  let firstDone = false
  void first.then(() => { firstDone = true })
  older.resolve('before the visit')
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual([shown, firstDone], [[], false], 'whoever waits for the older one waits for the newest data')
  newer.resolve('with the visit')
  await Promise.all([first, second])
  assert.deepEqual(shown, ['with the visit'])
})

test('an older failure is not shown over a newer load, and the newest failure is', async () => {
  const load = createLatestLoad()
  const shown = []
  const start = (answer) => load({
    read: () => answer.promise, onLoaded: (data) => shown.push(data), onError: (error) => shown.push(error.message),
  })
  const [older, newer, last] = [deferred(), deferred(), deferred()]
  const loads = [start(older), start(newer)]
  newer.resolve('schedule')
  older.reject(new Error('Failed to fetch'))
  await Promise.all(loads)
  assert.deepEqual(shown, ['schedule'])
  const failing = start(last)
  last.reject(new Error('Failed to fetch'))
  await failing
  assert.deepEqual(shown, ['schedule', 'Failed to fetch'])
})
