import { assertEquals, assertRejects } from '@std/assert'
import { createStepTimer } from './stepTimer.ts'

Deno.test('each step says when it started, how long it took and whether it worked', async () => {
  let clock = 1000
  const timer = createStepTimer(() => clock)

  const value = await timer.time('first', () => {
    clock += 30
    return Promise.resolve('done')
  })
  await assertRejects(() =>
    timer.time('second', () => {
      clock += 12.4
      return Promise.reject(new Error('no'))
    }), Error, 'no')

  assertEquals(value, 'done')
  assertEquals(timer.steps(), [
    { name: 'first', start_ms: 0, ms: 30, ok: true },
    { name: 'second', start_ms: 30, ms: 12, ok: false },
  ])
})
