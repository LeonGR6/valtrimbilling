import { assertEquals } from '@std/assert'
import { pickApiKey } from './apiKeys.ts'

Deno.test('the new default key wins over the legacy key', () => {
  assertEquals(
    pickApiKey('{"default":"sb_secret_new","other":"sb_secret_x"}', 'eyJ.legacy'),
    'sb_secret_new',
  )
})

Deno.test('a named new key can be picked', () => {
  assertEquals(pickApiKey('{"default":"a","billing":"b"}', undefined, 'billing'), 'b')
})

Deno.test('without a usable new key the legacy key is used', () => {
  assertEquals(pickApiKey(undefined, 'eyJ.legacy'), 'eyJ.legacy')
  assertEquals(pickApiKey('', 'eyJ.legacy'), 'eyJ.legacy')
  assertEquals(pickApiKey('not json', 'eyJ.legacy'), 'eyJ.legacy')
  assertEquals(pickApiKey('{"other":"sb_secret_x"}', 'eyJ.legacy'), 'eyJ.legacy')
  assertEquals(pickApiKey('{"default":"  "}', 'eyJ.legacy'), 'eyJ.legacy')
  assertEquals(pickApiKey('["sb_secret_x"]', 'eyJ.legacy'), 'eyJ.legacy')
})

Deno.test('with no key at all nothing is returned', () => {
  assertEquals(pickApiKey(undefined, undefined), undefined)
  assertEquals(pickApiKey('{}', '  '), undefined)
})
