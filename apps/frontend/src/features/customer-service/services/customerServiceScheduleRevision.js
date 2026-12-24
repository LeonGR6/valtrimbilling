// Plan v2 step 1.9 (3 Dec 2026): the shared schedule kept current. The check that runs every
// minute (and on returning to the tab) reloaded only the requests, so a coordinator could
// plan on an hour another coordinator had just taken and lose the work when the server
// refused it. This reads a small fingerprint of the visits and of the proposals, whose days
// are the held days, and the schedule reloads only when it changed. The active technicians
// count too (22 Dec 2026): another open tab kept offering one who was deactivated.
const latestChange = (client, table) => client.from(table)
  .select('updated_at', { count: 'exact' })
  .order('updated_at', { ascending: false })
  .limit(1)

// e.g. "41:2026-12-03T17:05:12.4+00:00|18:2026-12-03T16:40:00+00:00|4:Jorge,7:Hilario". The
// count catches a removed row; the latest updated_at, a new or changed one. The roster has no
// updated_at and is a short list, so it is compared whole.
export async function loadScheduleRevision(client) {
  const [visits, proposals, technicians] = await Promise.all([
    latestChange(client, 'service_appointments'),
    latestChange(client, 'service_proposals'),
    client.from('service_technician_roster').select('id, name').eq('is_active', true).order('id'),
  ])
  const failed = [visits, proposals, technicians].find((result) => result.error)
  if (failed) throw failed.error
  return [
    ...[visits, proposals].map(({ count, data }) => `${count ?? 0}:${data?.[0]?.updated_at ?? ''}`),
    technicians.data.map((person) => `${person.id}:${person.name}`).join(','),
  ].join('|')
}
