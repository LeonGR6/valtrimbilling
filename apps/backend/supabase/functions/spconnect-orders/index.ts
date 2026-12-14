// Receives the Orders and Change Orders Hyphen SPConnect posts (spec v13,
// sections 2-4) and the Goods Receipts it sends after our ASN (not in the
// spec; told apart by header.receiptId), and answers with the acknowledgement
// of section 4. Any other JSON object or array is stored as UNKNOWN so it is
// never lost.
//
// POST, JSON body, header `X-API-Key: <key>`.
//   200 { message: "Received" | "Already received", additionalInfo: {...} }
//   400 the body is not JSON, is not an object or array, or is nested too deep
//   401 missing or wrong API key
//   405 not a POST
//   413 body over 5 MB
//   500 the message could not be stored -- Hyphen should retry
//
// Trust boundary: Hyphen has no Valtrim session, so verify_jwt is off (see
// config.toml) and the API key is the only gate. Two keys can be set as function
// secrets, SPCONNECT_UAT_API_KEY and SPCONNECT_PROD_API_KEY; the key used decides
// the environment the message is stored under, so test traffic never mixes with
// real orders. Once the key matches, the function acts as the system (service
// role) and only stores the raw message: nothing else is touched.
//
// A new Order, Change Order, cancellation or unknown message also sends an
// email to SPCONNECT_NOTIFY_TO (comma separated) from SPCONNECT_NOTIFY_MAILBOX
// (or the Package mailbox), after the acknowledgement; see spconnectNotice.ts.
//
// Nothing from the body or the key is logged. Errors are logged by class only.

import { json } from '../_shared/cors.ts'
import {
  API_KEY_HEADER,
  environmentForKey,
  errorAcknowledgement,
  MAX_BODY_BYTES,
  parseSpconnectBody,
  receivedAcknowledgement,
  sha256Hex,
  SpconnectBodyError,
} from '../_shared/spconnectInbound.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { microsoftSecretsFromEnv, sendMailWithMicrosoft } from '../_shared/microsoftMail.ts'
import {
  buildSpconnectNotice,
  inboxUrlFrom,
  noticeRecipients,
  shouldNotify,
} from '../_shared/spconnectNotice.ts'
import type { SpconnectEnvironment, SpconnectMessage } from '../_shared/spconnectInbound.ts'

declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void } | undefined

const supabaseUrl = Deno.env.get('SUPABASE_URL')!
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

// How long a refused request may take to drain its body before we give up.
const DRAIN_MILLISECONDS = 5_000

// Reads the body to its end without keeping it, stopping after MAX_BODY_BYTES
// or DRAIN_MILLISECONDS. Cancelling the stream instead left POSTs of ~60 KB or
// more hanging until the client timed out on Supabase.
async function drain(req: Request) {
  const reader = req.body?.getReader()
  if (!reader) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), DRAIN_MILLISECONDS)
  })
  try {
    let total = 0
    while (true) {
      const chunk = await Promise.race([reader.read(), timeout])
      if (chunk === 'timeout') break
      if (chunk.done) return
      total += chunk.value.byteLength
      if (total > MAX_BODY_BYTES) break
    }
    await reader.cancel().catch(() => {})
  } catch {
    // The body was already closed: nothing to drop.
  } finally {
    clearTimeout(timer)
  }
}

// A request answered without using its body (401, 405, 413) drains it first.
async function refuse(req: Request, status: number, message: string, detail: string) {
  await drain(req)
  return json(errorAcknowledgement(message, detail), status)
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u

// The new-message email (see spconnectNotice.ts). It goes out after Hyphen has
// its answer, so a slow or failing Microsoft never delays or fails the receipt.
// Nothing is sent unless SPCONNECT_NOTIFY_TO lists someone.
function notify(message: SpconnectMessage, environment: SpconnectEnvironment, messageId: number) {
  const to = noticeRecipients(Deno.env.get('SPCONNECT_NOTIFY_TO'))
  const secrets = microsoftSecretsFromEnv()
  const mailbox = ['SPCONNECT_NOTIFY_MAILBOX', 'PACKAGE_SUBMISSION_MAILBOX']
    .map((name) => Deno.env.get(name)?.trim().toLowerCase() ?? '')
    .find((value) => EMAIL.test(value))
  if (!to.length || !secrets || !mailbox) return

  const notice = buildSpconnectNotice(message, {
    environment,
    messageId,
    inboxUrl: inboxUrlFrom(Deno.env.get('SPCONNECT_APP_URL') ?? Deno.env.get('FOLLOW_UP_PUBLIC_APP_URL')),
  })
  const work = sendMailWithMicrosoft({ ...secrets, mailbox, to, subject: notice.subject, html: notice.html })
    .catch((error) => console.error('spconnect-orders notice failed', (error as Error).name))
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(work)
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return refuse(req, 405, 'Method not allowed', 'Use POST.')
  }

  const environment = await environmentForKey(req.headers.get(API_KEY_HEADER), {
    UAT: Deno.env.get('SPCONNECT_UAT_API_KEY'),
    PROD: Deno.env.get('SPCONNECT_PROD_API_KEY'),
  })
  if (!environment) {
    return refuse(req, 401, 'Unauthorized', 'Missing or invalid X-API-Key header.')
  }

  const declaredLength = Number(req.headers.get('content-length') ?? '0')
  if (declaredLength > MAX_BODY_BYTES) {
    return refuse(req, 413, 'Payload too large', 'The body is over 5 MB.')
  }

  try {
    const bytes = new Uint8Array(await req.arrayBuffer())
    if (bytes.byteLength > MAX_BODY_BYTES) {
      return json(errorAcknowledgement('Payload too large', 'The body is over 5 MB.'), 413)
    }

    const message = parseSpconnectBody(new TextDecoder().decode(bytes))
    const bodySha256 = await sha256Hex(bytes)

    // The RPC lives in public so this works on a project that does not expose
    // the valtrim schema through the API.
    const database = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data, error } = await database.rpc('spconnect_record_message', {
      p_environment: environment,
      p_kind: message.kind,
      p_order_id: message.orderId,
      p_builder_order_number: message.builderOrderNumber,
      p_purpose: message.purpose,
      p_change_order_number: message.changeOrderNumber,
      p_change_order_sequence: message.changeOrderSequence,
      p_body_sha256: bodySha256,
      p_payload: message.payload,
    })
    if (error) throw new Error(`store failed (${error.code || 'no code'})`)

    const row = Array.isArray(data) ? data[0] : data
    if (!row) throw new Error('store returned no row')

    if (shouldNotify(message, Boolean(row.duplicate))) {
      try {
        notify(message, environment, Number(row.message_id))
      } catch (error) {
        console.error('spconnect-orders notice failed', (error as Error).name)
      }
    }

    return json(receivedAcknowledgement(message, {
      messageId: Number(row.message_id),
      duplicate: Boolean(row.duplicate),
      receivedAt: new Date(row.received_at).toISOString(),
    }))
  } catch (error) {
    if (error instanceof SpconnectBodyError) {
      return json(errorAcknowledgement('Bad request', error.message), 400)
    }
    console.error('spconnect-orders failed', (error as Error).message)
    return json(errorAcknowledgement('Internal error', 'The message was not stored. Please retry.'), 500)
  }
})
