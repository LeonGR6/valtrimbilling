// Which Supabase API key a function uses to reach the project.
//
// Supabase retires the legacy JWT keys (SUPABASE_ANON_KEY and
// SUPABASE_SERVICE_ROLE_KEY) at the end of 2026. The platform also injects the
// new keys as JSON objects keyed by name:
//
//   SUPABASE_PUBLISHABLE_KEYS = {"default":"sb_publishable_..."}
//   SUPABASE_SECRET_KEYS      = {"default":"sb_secret_..."}
//
// We read the `default` new key first and fall back to the legacy one, so the
// same code works before and after the legacy keys are turned off, and on a
// local stack that only has the legacy variables.

export const DEFAULT_KEY_NAME = 'default'

export function pickApiKey(
  newKeysJson: string | undefined,
  legacyKey: string | undefined,
  name = DEFAULT_KEY_NAME,
): string | undefined {
  const newKey = readNamedKey(newKeysJson, name)
  if (newKey) return newKey
  const legacy = legacyKey?.trim()
  return legacy ? legacy : undefined
}

function readNamedKey(json: string | undefined, name: string) {
  if (!json?.trim()) return undefined
  try {
    const keys = JSON.parse(json)
    const value = keys && typeof keys === 'object' ? keys[name] : undefined
    return typeof value === 'string' && value.trim() ? value.trim() : undefined
  } catch {
    return undefined
  }
}

function requireKey(key: string | undefined, kind: string) {
  if (!key) {
    throw new Error(`No Supabase ${kind} key in the function environment.`)
  }
  return key
}

/** Publishable key (was the anon key): low privilege, RLS applies. */
export function publishableKey() {
  return requireKey(
    pickApiKey(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS'), Deno.env.get('SUPABASE_ANON_KEY')),
    'publishable',
  )
}

/** Secret key (was the service role key): BYPASSES RLS. Backend only. */
export function secretKey() {
  return requireKey(
    pickApiKey(Deno.env.get('SUPABASE_SECRET_KEYS'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')),
    'secret',
  )
}
