import { assertEquals } from '@std/assert'
import { cronSecretMatches } from './cronSecret.ts'

Deno.test('a scheduled call is accepted only with the configured secret', async () => {
  assertEquals(await cronSecretMatches('a-long-secret', 'a-long-secret'), true)
  assertEquals(await cronSecretMatches('a-long-secret\n', 'a-long-secret'), true)
  assertEquals(await cronSecretMatches('a-long-secret', 'a-long-secre'), false)
  assertEquals(await cronSecretMatches('a-long-secret', 'A-long-secret'), false)
})

Deno.test('without a configured or a sent secret no call is a scheduled one', async () => {
  assertEquals(await cronSecretMatches(undefined, undefined), false)
  assertEquals(await cronSecretMatches('', ''), false)
  assertEquals(await cronSecretMatches('  ', '  '), false)
  assertEquals(await cronSecretMatches(undefined, 'anything'), false)
  assertEquals(await cronSecretMatches('a-long-secret', null), false)
})
