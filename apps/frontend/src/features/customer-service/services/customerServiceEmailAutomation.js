export function emailAutomationDispatchErrors(status) {
  return (status?.dispatches ?? []).filter((entry) => entry.errorCode
    // Business outcomes belong to the per-email inbox, not connection health.
    && !(entry.kind === 'WORKER' && entry.errorCode === 'IMPORT_NEEDS_ATTENTION'))
}

// Microsoft expired the delta cursor. The mailbox cannot leave that state on its own:
// only a complete round clears the code, and every path into a round refuses to start
// while it is set. An ADMIN restarts it from the system status.
export function emailSyncCursorExpired(status) {
  return status?.connectionError === 'CURSOR_EXPIRED'
}

export async function resetEmailSyncCursor(client) {
  const { data, error } = await client.rpc('reset_customer_service_email_cursor')
  if (error) throw error
  return data
}

export function emailAutomationMessage(status, now = Date.now()) {
  if (!status) return { severity: 'info', text: 'Checking Outlook import status…' }
  if (!status.configured) return { severity: 'info', text: 'Automatic Outlook import is not configured.' }
  if (!status.enabled) return { severity: 'info', text: 'Automatic Outlook import is paused.' }
  const lastTick = Date.parse(status.lastTickAt)
  const stale = !Number.isFinite(lastTick) || now - lastTick > 3 * 60_000
  // Plan v2 step 1.7 (3 Dec 2026): Microsoft refused the key (expired, wrong or without
  // permission). Import and sending use the same key, so both stopped.
  if ([status.errorCode, status.connectionError, status.scan?.errorCode].includes('AUTH_FAILED')) {
    return {
      severity: 'warning',
      text: 'Microsoft 365 rejected Valtrim\'s key: emails are not being imported or sent. If the key expired, create a new one '
        + 'in Azure and update MS365_CLIENT_SECRET in Supabase.',
    }
  }
  if (emailSyncCursorExpired(status)) {
    return {
      severity: 'warning',
      text: 'Microsoft expired the sync cursor, so no new email is coming in. Restarting it reads the mailbox '
        + 'again; email already imported is not read twice.',
    }
  }
  const errors = status.errorCode || status.connectionError || status.scan?.errorCode ||
    emailAutomationDispatchErrors(status).length > 0
  if (errors || stale) return { severity: 'warning', text: 'The automatic Outlook connection could not be confirmed. Check the connection; emails that need review show at the top of Requests.' }
  return { severity: 'success', text: 'Outlook connected. Emails that need review show at the top of Requests, and imported ones in History.' }
}

// Poll only small operational metadata. Full requests are fetched on a changed
// revision; never download original emails/checkpoints once per minute.
export function createCustomerServiceEmailAutomationMonitor({
  readStatus, reloadRequests, onStatus, onError,
  visible = () => true, schedule = setTimeout, cancel = clearTimeout,
}) {
  let stopped = false
  let busy = false
  let timer = null
  let revision
  let initialListLoaded = false
  const refresh = async () => {
    if (stopped || busy || !visible()) return
    if (timer !== null) cancel(timer)
    timer = null
    busy = true
    try {
      // Read before the list so a request arriving during that load is detected
      // by the next poll. Keep the previous revision if the list failed.
      const status = await readStatus()
      if (stopped) return
      onStatus(status)
      onError(null)
      if (revision !== status.requestRevision) {
        const loaded = await reloadRequests()
        if (loaded !== undefined) { revision = status.requestRevision; initialListLoaded = true }
      }
    } catch {
      if (!stopped) {
        onError('Outlook status could not be checked. Another attempt will follow.')
        if (!initialListLoaded) initialListLoaded = (await reloadRequests()) !== undefined
      }
    } finally {
      busy = false
      if (!stopped) timer = schedule(refresh, 60_000)
    }
  }
  return {
    refresh,
    stop() { stopped = true; if (timer !== null) cancel(timer) },
  }
}
