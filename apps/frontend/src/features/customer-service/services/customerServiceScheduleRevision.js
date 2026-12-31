// Plan v2 step 1.9 (3 Dec 2026): the shared schedule kept current. The check that runs every
// minute (and on returning to the tab) reloaded only the requests, so a coordinator could
// plan on an hour another coordinator had just taken and lose the work when the server
// refused it. This reads a small fingerprint of the visits and of the proposals, whose days
// are the held days, and the schedule reloads only when it changed.
const latestChange = (client, table) => client.from(table)
  .select('updated_at', { count: 'exact' })
  .order('updated_at', { ascending: false })
  .limit(1)

// e.g. "41:2026-12-03T17:05:12.4+00:00|18:2026-12-03T16:40:00+00:00". The count catches a
// removed row; the latest updated_at, a new or changed one.
export async function loadScheduleRevision(client) {
  const results = await Promise.all([latestChange(client, 'service_appointments'), latestChange(client, 'service_proposals')])
  const failed = results.find((result) => result.error)
  if (failed) throw failed.error
  return results.map(({ count, data }) => `${count ?? 0}:${data?.[0]?.updated_at ?? ''}`).join('|')
}
