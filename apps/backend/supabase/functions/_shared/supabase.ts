// Two ways to reach Postgres from a function, and picking the wrong one is how
// permission models get quietly bypassed:
//
//   userClient(req)   forwards the caller's JWT. RLS applies, so the query sees
//                     exactly what that user is allowed to see. This is the
//                     default and covers almost everything.
//
//   serviceClient()   uses the secret key (the old service role key) and BYPASSES RLS COMPLETELY.
//                     It is not "the admin user" -- it is no user at all, and
//                     no policy will stop it. Only reach for it when the system
//                     itself is the actor: scheduled jobs, integration tokens,
//                     writes the caller must not be able to make directly.
//
// If a function uses serviceClient() to do something on a user's behalf, that
// function is now the only thing standing between that user and every row in
// the table. Check permissions yourself before you write.
//
// The URL and the keys are injected by the platform. Nothing to configure.
// apiKeys.ts prefers the new publishable/secret keys and falls back to the
// legacy anon/service_role keys while those still exist.

import { createClient } from 'jsr:@supabase/supabase-js@2'
import { publishableKey, secretKey } from './apiKeys.ts'

const supabaseUrl = Deno.env.get('SUPABASE_URL')!

export function userClient(req: Request) {
  return createClient(supabaseUrl, publishableKey(), {
    db: { schema: 'valtrim' },
    global: {
      headers: { Authorization: req.headers.get('Authorization') ?? '' },
    },
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

export function serviceClient(fetcher?: typeof fetch) {
  return createClient(supabaseUrl, secretKey(), {
    db: { schema: 'valtrim' },
    auth: { persistSession: false, autoRefreshToken: false },
    ...(fetcher ? { global: { fetch: fetcher } } : {}),
  })
}
