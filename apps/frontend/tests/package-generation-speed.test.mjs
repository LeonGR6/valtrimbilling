import assert from 'node:assert/strict'
import test from 'node:test'
import { describeDocumentFailure } from '../src/features/draw-invoice/services/packageGenerateRecord.js'
import { createLastBuild } from '../src/utils/lastBuild.js'
import { createStepTimer, NO_TIMER } from '../src/utils/stepTimer.js'

test('the same file is built once, also while it is still being built', async () => {
  const reuse = createLastBuild()
  let builds = 0
  const make = async () => {
    builds += 1
    return `file ${builds}`
  }

  const [first, second] = await Promise.all([reuse('a', make), reuse('a', make)])
  assert.deepEqual([first, second, await reuse('a', make)], ['file 1', 'file 1', 'file 1'])
  assert.equal(builds, 1)
})

test('something else to print builds the file again, and only the last one is kept', async () => {
  const reuse = createLastBuild()
  let builds = 0
  const make = async () => {
    builds += 1
    return builds
  }

  assert.deepEqual([await reuse('a', make), await reuse('b', make), await reuse('a', make)], [1, 2, 3])
})

test('a file that could not be built is tried again, and does not drop a newer one', async () => {
  const reuse = createLastBuild()
  await assert.rejects(reuse('a', async () => { throw new Error('offline') }), /offline/u)
  assert.equal(await reuse('a', async () => 'now it works'), 'now it works')

  let failLate
  const late = reuse('b', () => new Promise((_resolve, reject) => { failLate = reject }))
  const newer = reuse('c', async () => 'c')
  await newer
  failLate(new Error('late'))
  await assert.rejects(late, /late/u)
  assert.equal(await reuse('c', async () => 'built again'), 'c')
})

test('steps that overlap keep their own start, time and result', async () => {
  let clock = 500
  const timer = createStepTimer(() => clock)
  let endRelease
  const release = timer.time('release', () => new Promise((resolve) => { endRelease = resolve }))
  clock += 10
  const schedule = timer.time('schedule', async () => null)
  await schedule
  clock += 90
  endRelease('pdf')
  assert.equal(await release, 'pdf')
  await assert.rejects(timer.time('creating', async () => { throw new Error('taken') }), /taken/u)
  timer.include('server', [{ name: 'claim', start_ms: 5, ms: 40, ok: true }])
  timer.include('server', undefined)

  assert.deepEqual(timer.steps(), [
    { name: 'schedule', start_ms: 10, ms: 0, ok: false },
    { name: 'release', start_ms: 0, ms: 100, ok: true },
    { name: 'creating', start_ms: 100, ms: 0, ok: false },
    { name: 'server.claim', start_ms: 5, ms: 40, ok: true },
  ])
  assert.equal(timer.total(), 100)
  assert.equal(await NO_TIMER.time('anything', async () => 'same'), 'same')
})

test('a document that could not be generated is named, with the one that was saved', () => {
  assert.equal(
    describeDocumentFailure([{ name: 'Release', saved: false }]),
    'The Release could not be generated, so nothing was joined. See the message under Release.',
  )
  assert.equal(
    describeDocumentFailure([{ name: 'Release', saved: true }, { name: 'Payment Schedule', saved: false }]),
    'The Release was saved, but the Payment Schedule could not be generated, so nothing was joined. See the message under Payment Schedule.',
  )
  assert.equal(
    describeDocumentFailure([{ name: 'Release', saved: false }, { name: 'Payment Schedule', saved: false }]),
    'The Release and Payment Schedule could not be generated, so nothing was joined. See the message under Release and Payment Schedule.',
  )
})
