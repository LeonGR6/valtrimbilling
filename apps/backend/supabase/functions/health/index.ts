// Deployment smoke test, and the reference for how the other functions are
// shaped: preflight first, one try/catch, JSON out either way, never a bare
// 500 with no message.
//
// Read only. It reports that the function deployed, that Postgres answers, and
// whether a JWT reached the function -- nothing more. The write path is proven
// by users-admin, which writes for a reason.
//
// verify_jwt is off for this one (see config.toml) so it answers without a
// signed-in user. That is only acceptable because it exposes no data: no row
// count, no email, and no database error text (those are logged, not returned).
// Any function that touches real records leaves verify_jwt at its default.

import { handlePreflight, json } from '../_shared/cors.ts'
import { serviceClient, userClient } from '../_shared/supabase.ts'

Deno.serve(async (req) => {
  const preflight = handlePreflight(req)
  if (preflight) return preflight

  try {
    // Whether a signed-in user's JWT reached the function; who it is stays out of the answer.
    const {
      data: { user },
    } = await userClient(req).auth.getUser()

    // A head query touches the table without returning any row or count, which keeps this endpoint from leaking
    // anything while still proving the connection.
    const { error } = await serviceClient()
      .from('app_users')
      .select('id', { head: true })
      .limit(1)

    if (error) throw error

    return json({
      ok: true,
      database: 'reachable',
      signedIn: Boolean(user),
    })
  } catch (error) {
    console.error('health check failed:', (error as Error)?.name ?? 'Error')
    return json({ ok: false, error: 'The database could not be reached.' }, 500)
  }
})
